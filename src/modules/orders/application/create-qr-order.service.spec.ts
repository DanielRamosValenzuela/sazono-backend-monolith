import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  BranchStatus,
  OrderItemStatus,
  OrderStatus,
  Prisma,
  RestaurantStatus,
  TableSessionOpenedBySource,
  TableStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { CreateQrOrderDto } from '../presentation/http/dto/orders.dto';
import {
  CreateQrOrderService,
  MAX_UNPAID_QR_ORDERS_PER_SESSION,
} from './create-qr-order.service';
import type { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';

jest.mock('../../billing/application/allocate-bill-number', () => ({
  allocateBillNumber: jest.fn().mockResolvedValue(7),
}));

describe('CreateQrOrderService', () => {
  const tableFindUniqueMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const orderFindFirstMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    table: {
      findUnique: tableFindUniqueMock,
    },
    order: {
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
      findFirst: orderFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const resolveMock = jest.fn();
  const orderableMenuItemResolverService = {
    resolve: resolveMock,
  } as unknown as OrderableMenuItemResolverService;

  const sessionFindFirstMock = jest.fn<Promise<unknown>, [unknown]>();
  const sessionCountMock = jest.fn<Promise<unknown>, [unknown]>();
  const sessionCreateMock = jest.fn<Promise<unknown>, [unknown]>();
  const billCreateMock = jest.fn<Promise<unknown>, [unknown]>();
  const tableUpdateMock = jest.fn<Promise<unknown>, [unknown]>();
  const orderCreateMock = jest.fn<Promise<unknown>, [unknown]>();
  const orderCountMock = jest.fn<Promise<unknown>, [unknown]>();
  const orderItemCreateManyMock = jest.fn<Promise<unknown>, [unknown]>();
  const queryRawMock = jest.fn<Promise<unknown>, [unknown]>();

  const tx = {
    tableSession: {
      findFirst: sessionFindFirstMock,
      count: sessionCountMock,
      create: sessionCreateMock,
    },
    bill: { create: billCreateMock },
    table: { update: tableUpdateMock },
    order: { create: orderCreateMock, count: orderCountMock },
    orderItem: { createMany: orderItemCreateManyMock },
    $queryRaw: queryRawMock,
  };

  const availableTable = (settings: unknown = { qrOrderingEnabled: true }) => ({
    id: 'table-1',
    branchId: 'branch-1',
    status: TableStatus.AVAILABLE,
    isVirtual: false,
    branch: {
      status: BranchStatus.ACTIVE,
      restaurant: { status: RestaurantStatus.ACTIVE },
      settings,
    },
  });

  const uniqueViolation = () =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
    });

  const placeOrder = (service: CreateQrOrderService) =>
    service.execute('qr-token-1', {
      items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
    });

  let service: CreateQrOrderService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new CreateQrOrderService(
      prisma,
      orderableMenuItemResolverService,
    );
    tableFindUniqueMock.mockResolvedValue(availableTable());
    resolveMock.mockResolvedValue([
      {
        menuItemId: 'menu-item-1',
        name: 'Pisco Sour',
        price: new Prisma.Decimal(5900),
        menuCategoryId: 'category-bar',
        categoryPath: ['Bar', 'Cocteles'],
        preparationStationId: 'station-bar',
        quantity: 1,
        notes: null,
        modifiers: [],
      },
    ]);
    sessionFindFirstMock.mockResolvedValue(null);
    sessionCreateMock.mockResolvedValue({ id: 'session-1' });
    billCreateMock.mockResolvedValue({ id: 'bill-1' });
    tableUpdateMock.mockResolvedValue({});
    orderCreateMock.mockResolvedValue({ id: 'order-1' });
    orderCountMock.mockResolvedValue(0);
    orderItemCreateManyMock.mockResolvedValue({ count: 1 });
    queryRawMock.mockResolvedValue([]);
    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );
    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.AWAITING_PAYMENT,
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [
        {
          id: 'order-item-1',
          nameSnapshot: 'Pisco Sour',
          priceSnapshot: new Prisma.Decimal(5900),
          quantity: 1,
          status: OrderItemStatus.PENDING,
          modifiers: [],
        },
      ],
    });
  });

  it('opens a session when the table has none and leaves the order awaiting payment', async () => {
    const result = await placeOrder(service);

    expect(result.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(result.orderTotalAmount).toBe('5900');

    const sessionCreateArgs = sessionCreateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(sessionCreateArgs.data).toMatchObject({
      openedBySource: TableSessionOpenedBySource.QR,
    });
    const orderItemCreateArgs = orderItemCreateManyMock.mock.calls[0][0] as {
      data: Array<Record<string, unknown>>;
    };
    expect(orderItemCreateArgs.data[0]).toMatchObject({
      menuItemId: 'menu-item-1',
      menuCategoryId: 'category-bar',
      categoryPathSnapshot: ['Bar', 'Cocteles'],
      nameSnapshot: 'Pisco Sour',
    });
  });

  it('adds the order to the existing session after locking its bill', async () => {
    sessionFindFirstMock.mockResolvedValue({
      id: 'session-9',
      bill: { id: 'bill-9' },
    });
    sessionCountMock.mockResolvedValue(1);

    await placeOrder(service);

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(sessionCreateMock).not.toHaveBeenCalled();
    expect(billCreateMock).not.toHaveBeenCalled();
    expect(orderCreateMock.mock.calls[0][0]).toMatchObject({
      data: { tableSessionId: 'session-9', billId: 'bill-9' },
    });
  });

  describe('cap of unpaid orders per table session', () => {
    const existingSession = { id: 'session-9', bill: { id: 'bill-9' } };

    beforeEach(() => {
      sessionFindFirstMock.mockResolvedValue(existingSession);
      sessionCountMock.mockResolvedValue(1);
    });

    it('counts only the unpaid QR orders of that session', async () => {
      await placeOrder(service);

      expect(orderCountMock).toHaveBeenCalledWith({
        where: {
          tableSessionId: 'session-9',
          source: 'QR',
          status: {
            in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
          },
        },
      });
    });

    it('still lets a diner order while the table is below the cap', async () => {
      orderCountMock.mockResolvedValue(MAX_UNPAID_QR_ORDERS_PER_SESSION - 1);

      const result = await placeOrder(service);

      expect(result.orderId).toBe('order-1');
      expect(orderCreateMock).toHaveBeenCalledTimes(1);
    });

    it('refuses the next order with a stable code and a Spanish message once the cap is reached', async () => {
      orderCountMock.mockResolvedValue(MAX_UNPAID_QR_ORDERS_PER_SESSION);

      await expect(placeOrder(service)).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'QR_PENDING_ORDERS_LIMIT',
          message: expect.stringContaining('sin pagar') as unknown,
          maxPendingOrders: MAX_UNPAID_QR_ORDERS_PER_SESSION,
        },
      });
      expect(orderCreateMock).not.toHaveBeenCalled();
      expect(orderItemCreateManyMock).not.toHaveBeenCalled();
    });

    it('counts after locking the bill so two simultaneous orders cannot both take the last slot', async () => {
      orderCountMock.mockResolvedValue(MAX_UNPAID_QR_ORDERS_PER_SESSION - 1);

      await placeOrder(service);

      expect(queryRawMock.mock.invocationCallOrder[0]).toBeLessThan(
        orderCountMock.mock.invocationCallOrder[0],
      );
    });

    it('does not retry nor swallow the cap error', async () => {
      orderCountMock.mockResolvedValue(MAX_UNPAID_QR_ORDERS_PER_SESSION);

      await expect(placeOrder(service)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(transactionMock).toHaveBeenCalledTimes(1);
    });

    it('does not count anything when the table has no session yet', async () => {
      sessionFindFirstMock.mockResolvedValue(null);

      await placeOrder(service);

      expect(orderCountMock).not.toHaveBeenCalled();
    });
  });

  it('retries once when a concurrent first order won the unique session index', async () => {
    transactionMock
      .mockRejectedValueOnce(uniqueViolation())
      .mockImplementation((callback: (client: unknown) => Promise<unknown>) =>
        callback(tx),
      );

    const result = await placeOrder(service);

    expect(result.orderId).toBe('order-1');
    expect(transactionMock).toHaveBeenCalledTimes(2);
  });

  it('retries when the session was closed between the lookup and the bill lock', async () => {
    sessionFindFirstMock
      .mockResolvedValueOnce({ id: 'session-9', bill: { id: 'bill-9' } })
      .mockResolvedValueOnce(null);
    sessionCountMock.mockResolvedValue(0);

    await placeOrder(service);

    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(sessionCreateMock).toHaveBeenCalledTimes(1);
  });

  it('only keeps the session while it is still on the table of the QR', async () => {
    sessionFindFirstMock.mockResolvedValue({
      id: 'session-9',
      bill: { id: 'bill-9' },
    });
    sessionCountMock.mockResolvedValue(1);

    await placeOrder(service);

    expect(sessionCountMock).toHaveBeenCalledWith({
      where: {
        id: 'session-9',
        tableId: 'table-1',
        status: { in: ['OPEN', 'PAYMENT_COMPLETED'] },
      },
    });
  });

  it('opens a fresh session on the QR table when the found one moved to another table during the lock wait', async () => {
    sessionFindFirstMock
      .mockResolvedValueOnce({ id: 'session-9', bill: { id: 'bill-9' } })
      .mockResolvedValueOnce(null);
    sessionCountMock.mockImplementation((args) =>
      Promise.resolve(
        (args as { where: { tableId?: string } }).where.tableId ? 0 : 1,
      ),
    );

    await placeOrder(service);

    expect(transactionMock).toHaveBeenCalledTimes(2);
    expect(sessionCreateMock).toHaveBeenCalledTimes(1);
    expect(sessionCreateMock.mock.calls[0][0]).toMatchObject({
      data: { tableId: 'table-1', openedBySource: 'QR' },
    });
    expect(orderCreateMock.mock.calls[0][0]).toMatchObject({
      data: { tableSessionId: 'session-1', billId: 'bill-1' },
    });
  });

  it('does not retry errors that are not unique violations', async () => {
    const failure = new Error('boom');
    transactionMock.mockRejectedValue(failure);

    await expect(placeOrder(service)).rejects.toBe(failure);
    expect(transactionMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after three consecutive unique violations', async () => {
    const failure = uniqueViolation();
    transactionMock.mockRejectedValue(failure);

    await expect(placeOrder(service)).rejects.toBe(failure);
    expect(transactionMock).toHaveBeenCalledTimes(3);
  });

  it('rejects QR orders when the branch disabled QR ordering without resolving items', async () => {
    tableFindUniqueMock.mockResolvedValue(
      availableTable({ qrOrderingEnabled: false }),
    );

    const error = await placeOrder(service).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual({
      code: 'QR_ORDERING_CLOSED',
      reason: 'MANUAL',
      message: 'La sucursal no tiene habilitados los pedidos por QR.',
    });
    expect(resolveMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(orderFindFirstMock).not.toHaveBeenCalled();
  });

  describe('opening hours', () => {
    const WEEKDAYS = [1, 2, 3, 4, 5].map((day) => ({
      day,
      open: '08:00',
      close: '20:00',
    }));
    const KEY = 'qr-order-key-hours';
    const dto: CreateQrOrderDto = {
      items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
    };
    const withHours = (
      openingHours: unknown,
      qrOrderingEnabled = true,
      timezone: string | undefined = 'America/Santiago',
    ) => ({
      ...availableTable({ qrOrderingEnabled, openingHours }),
      branch: {
        ...availableTable().branch,
        restaurant: { status: RestaurantStatus.ACTIVE, timezone },
        settings: { qrOrderingEnabled, openingHours },
      },
    });
    const setNow = (iso: string) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(iso));
    };
    const storedOrder = () => ({
      id: 'order-9',
      status: OrderStatus.AWAITING_PAYMENT,
      createdAt: new Date('2026-12-07T12:00:00.000Z'),
      notes: null,
      tableSession: { tableId: 'table-1' },
      orderItems: [
        {
          id: 'order-item-9',
          menuItemId: 'menu-item-1',
          nameSnapshot: 'Pisco Sour',
          priceSnapshot: new Prisma.Decimal(5900),
          quantity: 1,
          notes: null,
          status: OrderItemStatus.PENDING,
          modifiers: [],
        },
      ],
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('creates the order inside the opening hours', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));

      await expect(placeOrder(service)).resolves.toMatchObject({
        orderId: 'order-1',
      });
    });

    it('creates the order when there is no schedule', async () => {
      setNow('2026-12-07T03:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(null));

      await expect(placeOrder(service)).resolves.toMatchObject({
        orderId: 'order-1',
      });
    });

    it('rejects outside the opening hours with the reason and the next opening, without resolving items or opening a transaction', async () => {
      setNow('2026-12-11T21:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));

      const error = await placeOrder(service).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getStatus()).toBe(400);
      expect((error as BadRequestException).getResponse()).toEqual({
        code: 'QR_ORDERING_CLOSED',
        reason: 'OUTSIDE_HOURS',
        nextOpenAt: '2026-12-14T11:00:00.000Z',
        message:
          'Ahora estamos fuera de horario y no recibimos pedidos por QR.',
      });
      expect(resolveMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
      expect(orderFindFirstMock).not.toHaveBeenCalled();
    });

    it('lets the manual switch win over an open schedule', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS, false));

      await expect(placeOrder(service)).rejects.toMatchObject({
        response: { code: 'QR_ORDERING_CLOSED', reason: 'MANUAL' },
      });
    });

    it('looks the key up exactly once when closed and the key is new', async () => {
      setNow('2026-12-11T21:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));
      orderFindFirstMock.mockResolvedValue(null);

      await expect(
        service.execute('qr-token-1', dto, KEY),
      ).rejects.toMatchObject({
        response: { code: 'QR_ORDERING_CLOSED', reason: 'OUTSIDE_HOURS' },
      });
      expect(orderFindFirstMock).toHaveBeenCalledTimes(1);
      expect(resolveMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('replays the original order for the same key after the schedule closed', async () => {
      setNow('2026-12-11T21:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));
      orderFindFirstMock.mockResolvedValue(storedOrder());

      const result = await service.execute('qr-token-1', dto, KEY);

      expect(result.orderId).toBe('order-9');
      expect(resolveMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('replays the original order for the same key after a manual close', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS, false));
      orderFindFirstMock.mockResolvedValue(storedOrder());

      const result = await service.execute('qr-token-1', dto, KEY);

      expect(result.orderId).toBe('order-9');
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('answers 409 IDEMPOTENCY_KEY_REUSED for a closed branch when the key belongs to another payload', async () => {
      setNow('2026-12-11T21:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));
      orderFindFirstMock.mockResolvedValue(storedOrder());

      const error = await service
        .execute(
          'qr-token-1',
          { items: [{ menuItemId: 'menu-item-1', quantity: 3 }] },
          KEY,
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    });

    it('does not read the order table on the open path without a key', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));

      await placeOrder(service);

      expect(orderFindFirstMock).not.toHaveBeenCalled();
    });

    it('propagates ITEM_OUT_OF_SCHEDULE from the resolver when the branch is open', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));
      resolveMock.mockRejectedValue(
        new BadRequestException({ code: 'ITEM_OUT_OF_SCHEDULE' }),
      );

      await expect(placeOrder(service)).rejects.toMatchObject({
        response: { code: 'ITEM_OUT_OF_SCHEDULE' },
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('prefers the replay over ITEM_OUT_OF_SCHEDULE for an open branch', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(withHours(WEEKDAYS));
      resolveMock.mockRejectedValue(
        new BadRequestException({ code: 'ITEM_OUT_OF_SCHEDULE' }),
      );
      orderFindFirstMock.mockResolvedValue(storedOrder());

      const result = await service.execute('qr-token-1', dto, KEY);

      expect(result.orderId).toBe('order-9');
    });

    it('falls back to America/Santiago for an invalid or missing timezone', async () => {
      setNow('2026-12-11T21:00:00-03:00');

      for (const timezone of ['Mars/Olympus', undefined]) {
        tableFindUniqueMock.mockResolvedValue(
          withHours(WEEKDAYS, true, timezone),
        );

        await expect(placeOrder(service)).rejects.toMatchObject({
          response: { reason: 'OUTSIDE_HOURS' },
        });
      }
    });

    it('evaluates the schedule in the timezone of the restaurant', async () => {
      setNow('2026-12-07T10:00:00-03:00');
      tableFindUniqueMock.mockResolvedValue(
        withHours(WEEKDAYS, true, 'Asia/Tokyo'),
      );

      await expect(placeOrder(service)).rejects.toMatchObject({
        response: { reason: 'OUTSIDE_HOURS' },
      });
    });

    it('reads the restaurant timezone in the table lookup', async () => {
      tableFindUniqueMock.mockResolvedValue(withHours(null));

      await placeOrder(service);

      expect(tableFindUniqueMock.mock.calls[0][0]).toMatchObject({
        include: {
          branch: {
            include: {
              settings: true,
              restaurant: { select: { status: true, timezone: true } },
            },
          },
        },
      });
    });
  });

  it('treats a branch without a settings row as QR ordering enabled, like the menu endpoint', async () => {
    tableFindUniqueMock.mockResolvedValue(availableTable(null));

    await expect(placeOrder(service)).resolves.toMatchObject({
      orderId: 'order-1',
    });
  });

  it('rejects QR orders for unknown or disabled tables', async () => {
    tableFindUniqueMock.mockResolvedValue(null);

    await expect(placeOrder(service)).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['an inactive branch', BranchStatus.INACTIVE, RestaurantStatus.ACTIVE],
    ['an inactive restaurant', BranchStatus.ACTIVE, RestaurantStatus.INACTIVE],
  ])(
    'rejects QR orders for %s without resolving items',
    async (_label, branchStatus, restaurantStatus) => {
      tableFindUniqueMock.mockResolvedValue({
        id: 'table-1',
        branchId: 'branch-1',
        status: TableStatus.AVAILABLE,
        isVirtual: false,
        branch: {
          status: branchStatus,
          restaurant: { status: restaurantStatus },
          settings: { qrOrderingEnabled: true },
        },
      });

      await expect(placeOrder(service)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(resolveMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    },
  );

  describe('Idempotency-Key', () => {
    const KEY = 'qr-order-key-1';
    const requested = {
      notes: 'Sin hielo.',
      items: [
        {
          menuItemId: 'menu-item-1',
          quantity: 2,
          modifierOptionIds: ['b', 'a'],
        },
      ],
    };

    const storedOrder = (overrides: Record<string, unknown> = {}) => ({
      id: 'order-1',
      status: OrderStatus.AWAITING_PAYMENT,
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      notes: 'Sin hielo.',
      tableSession: { tableId: 'table-1' },
      orderItems: [
        {
          id: 'order-item-1',
          menuItemId: 'menu-item-1',
          nameSnapshot: 'Pisco Sour',
          priceSnapshot: new Prisma.Decimal(5900),
          quantity: 2,
          notes: null,
          status: OrderItemStatus.PENDING,
          modifiers: [
            {
              modifierOptionId: 'a',
              nameSnapshot: 'A',
              pathSnapshot: ['A'],
              priceDeltaSnapshot: new Prisma.Decimal(0),
            },
            {
              modifierOptionId: 'b',
              nameSnapshot: 'B',
              pathSnapshot: ['B'],
              priceDeltaSnapshot: new Prisma.Decimal(0),
            },
          ],
        },
      ],
      ...overrides,
    });

    const place = (dto: CreateQrOrderDto = requested, key = KEY) =>
      service.execute('qr-token-1', dto, key);

    it('does not look up orders without a key', async () => {
      await placeOrder(service);

      expect(orderFindFirstMock).not.toHaveBeenCalled();
      expect(orderCreateMock.mock.calls[0][0]).not.toHaveProperty(
        'data.idempotencyKey',
      );
    });

    it('stores the key on the created order', async () => {
      orderFindFirstMock.mockResolvedValue(null);

      await place();

      expect(orderFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { branchId: 'branch-1', idempotencyKey: KEY },
        }),
      );
      expect(orderCreateMock.mock.calls[0][0]).toMatchObject({
        data: { idempotencyKey: KEY },
      });
    });

    it('returns the existing order for the same key and payload without creating another', async () => {
      orderFindFirstMock.mockResolvedValue(storedOrder());
      resolveMock.mockRejectedValue(new BadRequestException('menu changed'));

      const result = await place();

      expect(result.orderId).toBe('order-1');
      expect(result.status).toBe(OrderStatus.AWAITING_PAYMENT);
      expect(transactionMock).not.toHaveBeenCalled();
      expect(orderCreateMock).not.toHaveBeenCalled();
    });

    it('answers 409 IDEMPOTENCY_KEY_REUSED for the same key with another payload', async () => {
      orderFindFirstMock.mockResolvedValue(storedOrder());

      const error = await place({
        items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('answers 409 when the key was used on another table', async () => {
      orderFindFirstMock.mockResolvedValue(
        storedOrder({ tableSession: { tableId: 'table-2' } }),
      );

      const error = await place().catch((caught: unknown) => caught);

      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    });

    it('still surfaces item validation errors when the key is new', async () => {
      orderFindFirstMock.mockResolvedValue(null);
      resolveMock.mockRejectedValue(new BadRequestException('no disponible'));

      await expect(place()).rejects.toBeInstanceOf(BadRequestException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('returns the winner instead of retrying when the key index rejects the insert', async () => {
      orderFindFirstMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(storedOrder());
      transactionMock.mockRejectedValue(uniqueViolation());
      orderFindUniqueOrThrowMock.mockImplementation(
        (args: { where: { id: string } }) =>
          Promise.resolve(storedOrder({ id: args.where.id })),
      );

      const result = await place();

      expect(result.orderId).toBe('order-1');
      expect(transactionMock).toHaveBeenCalledTimes(1);
    });

    it('creates exactly one order when two requests with the same key run concurrently', async () => {
      let winner: ReturnType<typeof storedOrder> | null = null;
      let inserted = 0;
      orderFindFirstMock.mockImplementation(() => Promise.resolve(winner));
      orderCreateMock.mockImplementation(() => {
        if (winner) {
          return Promise.reject(uniqueViolation());
        }

        winner = storedOrder();
        inserted += 1;

        return Promise.resolve({ id: 'order-1' });
      });
      orderFindUniqueOrThrowMock.mockImplementation(() =>
        Promise.resolve(storedOrder()),
      );

      const results = await Promise.all([place(), place()]);

      expect(results.map((result) => result.orderId)).toEqual([
        'order-1',
        'order-1',
      ]);
      expect(inserted).toBe(1);
      expect(orderCreateMock).toHaveBeenCalledTimes(2);
    });

    it('rethrows when the unique violation is not caused by the key', async () => {
      orderFindFirstMock.mockResolvedValue(null);
      const failure = uniqueViolation();
      transactionMock.mockRejectedValue(failure);

      await expect(place()).rejects.toBe(failure);
      expect(transactionMock).toHaveBeenCalledTimes(3);
    });
  });
});
