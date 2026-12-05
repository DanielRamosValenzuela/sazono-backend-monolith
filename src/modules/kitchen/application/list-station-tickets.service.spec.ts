import type { ConfigService } from '@nestjs/config';
import {
  OrderStatus,
  PaymentPolicy,
  StationTicketStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { validateEnvironment } from '../../../common/config/validate-environment';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { ListStationTicketsService } from './list-station-tickets.service';

describe('ListStationTicketsService', () => {
  const NOW = new Date('2026-01-01T12:00:00.000Z');
  const findManyMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const printJobFindManyMock = jest.fn();
  const printerStationFindManyMock = jest.fn();
  const prisma = {
    stationTicket: { findMany: findManyMock },
    printJob: { findMany: printJobFindManyMock },
    printerStation: { findMany: printerStationFindManyMock },
  } as unknown as PrismaService;
  const branchAccess = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  function build(env: Record<string, number> = {}) {
    const config = {
      get: (key: string, fallback: number) => env[key] ?? fallback,
    } as unknown as ConfigService;
    return new ListStationTicketsService(prisma, branchAccess, config);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(NOW);
    findManyMock.mockResolvedValue([]);
    printJobFindManyMock.mockResolvedValue([]);
    printerStationFindManyMock.mockResolvedValue([]);
  });

  afterEach(() => jest.useRealTimers());

  it('limita READY a 10 minutos con borde inclusivo en exactamente 10', async () => {
    await build().execute(authUser, { branchId: 'b1' });

    const where = findManyMock.mock.calls[0][0].where;
    const readyClause = where.OR[0];
    const cutoff: Date = readyClause.completedAt.gte;

    expect(readyClause.status).toBe(StationTicketStatus.READY);
    expect(NOW.getTime() - cutoff.getTime()).toBe(10 * 60_000);
    const exactly = new Date(NOW.getTime() - 10 * 60_000);
    const justOver = new Date(NOW.getTime() - 10 * 60_000 - 1);
    const justUnder = new Date(NOW.getTime() - 10 * 60_000 + 1);
    expect(exactly >= cutoff).toBe(true);
    expect(justUnder >= cutoff).toBe(true);
    expect(justOver >= cutoff).toBe(false);
  });

  it('oculta tickets activos mas viejos que 12 horas por defecto', async () => {
    await build().execute(authUser, { branchId: 'b1' });

    const staleClause = findManyMock.mock.calls[0][0].where.OR[1];

    expect(staleClause.status).toEqual({ not: StationTicketStatus.READY });
    expect(NOW.getTime() - staleClause.createdAt.gte.getTime()).toBe(
      12 * 3_600_000,
    );
  });

  it('usa los valores configurados', async () => {
    await build({
      KITCHEN_READY_VISIBLE_MINUTES: 3,
      KITCHEN_STALE_TICKET_HOURS: 2,
    }).execute(authUser, { branchId: 'b1' });

    const [ready, stale] = findManyMock.mock.calls[0][0].where.OR;

    expect(NOW.getTime() - ready.completedAt.gte.getTime()).toBe(3 * 60_000);
    expect(NOW.getTime() - stale.createdAt.gte.getTime()).toBe(2 * 3_600_000);
  });

  it('filtra por estacion y excluye ordenes entregadas o canceladas', async () => {
    await build().execute(authUser, {
      branchId: 'b1',
      preparationStationId: 'st1',
    });

    const where = findManyMock.mock.calls[0][0].where;

    expect(where.branchId).toBe('b1');
    expect(where.preparationStationId).toBe('st1');
    expect(where.order.status.notIn).toEqual([
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
    ]);
    expect(findManyMock).toHaveBeenCalledTimes(1);
  });

  it('carga todo con una sola consulta con join y un select acotado', async () => {
    await build().execute(authUser, { branchId: 'b1' });

    const args = findManyMock.mock.calls[0][0];

    expect(args.relationLoadStrategy).toBe('join');
    expect(args.include).toBeUndefined();
    expect(args.select.order.select.tableSession.select.table).toEqual({
      select: { code: true },
    });
    expect(args.select.printJobs.where).toEqual({
      kind: 'COMANDA',
      status: { not: 'CANCELLED' },
    });
    expect(findManyMock).toHaveBeenCalledTimes(1);
    expect(printJobFindManyMock).not.toHaveBeenCalled();
    expect(printerStationFindManyMock).toHaveBeenCalledTimes(1);
    expect(printerStationFindManyMock.mock.calls[0][0].where).toEqual({
      preparationStation: { branchId: 'b1' },
      printer: { active: true, status: 'OFFLINE' },
    });
  });

  it('expone alergenos por plato y allergyAlert por ticket', async () => {
    const base = {
      id: 't1',
      orderId: 'o1',
      branchId: 'b1',
      preparationStationId: 'st1',
      status: StationTicketStatus.PENDING,
      displayNumber: '#01-001',
      sentAt: null,
      startedAt: null,
      completedAt: null,
      preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
      printJobs: [],
    };
    const order = (notes: string | null) => ({
      id: 'o1',
      billId: 'bill-1',
      status: OrderStatus.ROUTED,
      paymentPolicy: PaymentPolicy.POSTPAID,
      source: 'WAITER',
      notes,
      createdByStaffUserId: null,
      tableSession: {
        isCounter: false,
        ticketNumber: null,
        customerLabel: null,
        openedByStaffUserId: null,
        table: { code: 'M01' },
      },
    });
    const item = (
      id: string,
      notes: string | null,
      menuItem: { dietaryTags: string[] } | null | undefined,
    ) => ({
      id,
      orderItemId: `oi-${id}`,
      quantity: 1,
      status: 'PENDING',
      orderItem: { nameSnapshot: id, notes, modifiers: [], menuItem },
    });

    findManyMock.mockResolvedValue([
      {
        ...base,
        id: 't1',
        order: order('alergia al maní'),
        stationTicketItems: [
          item('a', null, { dietaryTags: ['LACTOSE', 'VEGAN', 'GLUTEN'] }),
          item('b', null, null),
          item('c', null, undefined),
        ],
      },
      {
        ...base,
        id: 't2',
        order: order('normal'),
        stationTicketItems: [item('d', 'tengo celiaquía', null)],
      },
      {
        ...base,
        id: 't3',
        order: order('Galería, sin cebolla'),
        stationTicketItems: [item('e', null, { dietaryTags: ['SPICY'] })],
      },
    ]);

    const [t1, t2, t3] = await build().execute(authUser, { branchId: 'b1' });

    expect(t1.allergyAlert).toBe(true);
    expect(t1.items.map((i) => i.allergens)).toEqual([
      ['GLUTEN', 'LACTOSE'],
      [],
      [],
    ]);
    expect(t2.allergyAlert).toBe(true);
    expect(t3.allergyAlert).toBe(false);
    expect(t3.items[0].allergens).toEqual([]);
    expect(
      findManyMock.mock.calls[0][0].select.stationTicketItems.select.orderItem
        .select.menuItem,
    ).toEqual({ select: { dietaryTags: true } });
    expect(findManyMock).toHaveBeenCalledTimes(1);
  });

  it('no devuelve tickets cancelados salvo que se pida ese estado', async () => {
    await build().execute(authUser, { branchId: 'b1' });
    await build().execute(authUser, {
      branchId: 'b1',
      status: StationTicketStatus.CANCELLED,
    });
    await build().execute(authUser, {
      branchId: 'b1',
      status: StationTicketStatus.PENDING,
    });

    expect(findManyMock.mock.calls[0][0].where.status).toEqual({
      not: StationTicketStatus.CANCELLED,
    });
    expect(findManyMock.mock.calls[1][0].where.status).toBe(
      StationTicketStatus.CANCELLED,
    );
    expect(findManyMock.mock.calls[2][0].where.status).toBe(
      StationTicketStatus.PENDING,
    );
  });

  it('arma el estado de impresion con los trabajos anidados y la impresora offline', async () => {
    findManyMock.mockResolvedValue([
      {
        id: 't1',
        orderId: 'o1',
        branchId: 'b1',
        preparationStationId: 'st1',
        status: StationTicketStatus.PENDING,
        displayNumber: '#01-001',
        sentAt: null,
        startedAt: null,
        completedAt: null,
        preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
        order: {
          id: 'o1',
          billId: 'bill-1',
          status: OrderStatus.ROUTED,
          paymentPolicy: PaymentPolicy.PREPAID,
          source: 'QR',
          notes: null,
          createdByStaffUserId: null,
          tableSession: {
            isCounter: false,
            ticketNumber: null,
            customerLabel: null,
            openedByStaffUserId: null,
            table: { code: 'M01' },
          },
        },
        stationTicketItems: [],
        printJobs: [
          { id: 'j2', printerId: 'p1', status: 'FAILED' },
          { id: 'j1', printerId: 'p1', status: 'PRINTED' },
        ],
      },
    ]);
    printerStationFindManyMock.mockResolvedValue([
      { preparationStationId: 'st1' },
    ]);

    const [ticket] = await build().execute(authUser, { branchId: 'b1' });

    expect(ticket.print).toEqual({
      status: 'FAILED',
      lastJobId: 'j2',
      printerOffline: true,
    });
    expect(ticket.paymentPolicy).toBe(PaymentPolicy.PREPAID);
    expect(ticket.refundRequired).toBe(false);
  });

  it('valida roles de acceso', async () => {
    await build().execute(authUser, { branchId: 'b1' });

    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'b1',
      expect.arrayContaining(['KITCHEN', 'BAR']),
    );
  });
});

describe('validateEnvironment kitchen vars', () => {
  const base = {
    JWT_ACCESS_TOKEN_SECRET: 'a',
    JWT_REFRESH_TOKEN_SECRET: 'b',
  };

  it('aplica defaults', () => {
    const env = validateEnvironment(base);
    expect(env.KITCHEN_READY_VISIBLE_MINUTES).toBe(10);
    expect(env.KITCHEN_STALE_TICKET_HOURS).toBe(12);
  });

  it('acepta valores validos', () => {
    const env = validateEnvironment({
      ...base,
      KITCHEN_READY_VISIBLE_MINUTES: '1440',
      KITCHEN_STALE_TICKET_HOURS: '1',
    });
    expect(env.KITCHEN_READY_VISIBLE_MINUTES).toBe(1440);
    expect(env.KITCHEN_STALE_TICKET_HOURS).toBe(1);
  });

  it.each([
    ['KITCHEN_READY_VISIBLE_MINUTES', '0'],
    ['KITCHEN_READY_VISIBLE_MINUTES', '1441'],
    ['KITCHEN_READY_VISIBLE_MINUTES', '2.5'],
    ['KITCHEN_STALE_TICKET_HOURS', '721'],
    ['KITCHEN_STALE_TICKET_HOURS', '-1'],
  ])('rechaza %s=%s', (key, value) => {
    expect(() => validateEnvironment({ ...base, [key]: value })).toThrow();
  });
});
