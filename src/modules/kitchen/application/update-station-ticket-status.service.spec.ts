import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BillStatus,
  OrderItemStatus,
  OrderStatus,
  PaymentPolicy,
  StationTicketStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  STATION_TICKET_READY_EVENT,
  STATION_TICKET_STATUS_CHANGED_EVENT,
} from '../domain/station-ticket-events';
import { UpdateStationTicketStatusService } from './update-station-ticket-status.service';

const mockLockBillContext = jest.fn();
const mockVoidOrderItemsFromBill = jest.fn();
const mockVoidStationTicketPrint = jest.fn();
const mockLoadTicketPrintStates = jest.fn();

jest.mock('../../billing/application/lock-bill-context', () => ({
  ...jest.requireActual('../../billing/application/lock-bill-context'),
  lockBillContext: (...args: unknown[]): unknown =>
    mockLockBillContext(...args),
}));
jest.mock('../../orders/application/void-order-items-from-bill', () => ({
  voidOrderItemsFromBill: (...args: unknown[]): unknown =>
    mockVoidOrderItemsFromBill(...args),
}));
jest.mock('../../printing/application/void-station-ticket-print', () => ({
  voidStationTicketPrint: (...args: unknown[]): unknown =>
    mockVoidStationTicketPrint(...args),
}));
jest.mock('./ticket-print-status', () => ({
  loadTicketPrintStates: (...args: unknown[]): unknown =>
    mockLoadTicketPrintStates(...args),
}));

describe('UpdateStationTicketStatusService', () => {
  const ticketFindUniqueMock = jest.fn();
  const ticketFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const branchSettingsFindUniqueMock = jest.fn();
  const prisma = {
    stationTicket: {
      findUnique: ticketFindUniqueMock,
      findUniqueOrThrow: ticketFindUniqueOrThrowMock,
    },
    branchSettings: { findUnique: branchSettingsFindUniqueMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const emitMock = jest.fn();
  const statusChangedMock = jest.fn();
  const eventEmitter = {
    emit: (name: string, payload: unknown) =>
      name === STATION_TICKET_STATUS_CHANGED_EVENT
        ? statusChangedMock(payload)
        : emitMock(name, payload),
  } as unknown as EventEmitter2;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const auditRecordMock = jest.fn();
  const auditService = {
    record: auditRecordMock,
  } as unknown as AuditService;

  let service: UpdateStationTicketStatusService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockLoadTicketPrintStates.mockResolvedValue(new Map());
    branchSettingsFindUniqueMock.mockResolvedValue({
      partialDeliveryEnabled: true,
    });
    service = new UpdateStationTicketStatusService(
      prisma,
      branchAccessService,
      eventEmitter,
      auditService,
    );
  });

  const item = (
    id: string,
    status: OrderItemStatus = OrderItemStatus.IN_PREPARATION,
  ) => ({
    id: `sti-${id}`,
    orderItemId: `order-item-${id}`,
    quantity: 1,
    status,
    orderItem: { nameSnapshot: `Item ${id}`, notes: null, modifiers: [] },
  });

  const buildTicket = (
    overrides: {
      status?: StationTicketStatus;
      orderStatus?: OrderStatus;
      paymentPolicy?: PaymentPolicy;
      items?: ReturnType<typeof item>[];
      tableSession?: Record<string, unknown>;
    } = {},
  ) => ({
    id: 'ticket-1',
    orderId: 'order-1',
    branchId: 'branch-1',
    preparationStationId: 'station-1',
    status: overrides.status ?? StationTicketStatus.IN_PROGRESS,
    displayNumber: null,
    sentAt: null,
    startedAt: new Date('2026-07-07T12:00:00.000Z'),
    completedAt: null,
    preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
    order: {
      id: 'order-1',
      billId: 'bill-1',
      status: overrides.orderStatus ?? OrderStatus.IN_PREPARATION,
      paymentPolicy: overrides.paymentPolicy ?? PaymentPolicy.POSTPAID,
      source: 'WAITER',
      notes: null,
      createdByStaffUserId: 'staff-waiter-1',
      tableSession: {
        isCounter: false,
        ticketNumber: null,
        customerLabel: null,
        openedByStaffUserId: 'staff-opener-1',
        assignedStaffUserId: 'staff-assigned-1',
        table: { code: 'M01' },
        ...overrides.tableSession,
      },
    },
    stationTicketItems: overrides.items ?? [item('1')],
  });

  const arrange = (options: {
    ticket?: ReturnType<typeof buildTicket>;
    roles?: string[];
    orderTicketStatuses?: StationTicketStatus[];
    lockedOrderStatus?: OrderStatus;
    undeliveredItems?: number;
    updateManyCount?: number;
    currentTicketStatus?: StationTicketStatus;
  }) => {
    const ticket = options.ticket ?? buildTicket();

    ticketFindUniqueMock.mockResolvedValue(ticket);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: options.roles ?? ['KITCHEN'],
    });

    const tx = {
      order: {
        update: jest.fn().mockResolvedValue({
          status: options.lockedOrderStatus ?? ticket.order.status,
        }),
      },
      stationTicket: {
        updateMany: jest
          .fn()
          .mockResolvedValue({ count: options.updateManyCount ?? 1 }),
        findUnique: jest
          .fn()
          .mockResolvedValue({ status: options.currentTicketStatus }),
        findMany: jest.fn().mockResolvedValue(
          (options.orderTicketStatuses ?? [ticket.status]).map((status) => ({
            status,
          })),
        ),
      },
      stationTicketItem: { updateMany: jest.fn().mockResolvedValue({}) },
      orderItem: {
        updateMany: jest.fn().mockResolvedValue({}),
        count: jest.fn().mockResolvedValue(options.undeliveredItems ?? 1),
      },
    };

    transactionMock.mockImplementation(
      (callback: (client: unknown) => Promise<unknown>) => callback(tx),
    );

    return tx;
  };

  const orderStatusUpdates = (tx: ReturnType<typeof arrange>) =>
    tx.order.update.mock.calls
      .map((call) => (call[0] as { data: { status?: OrderStatus } }).data)
      .filter((data) => data.status !== undefined);

  it('marks a ticket ready, syncs items and rolls the order up to partially ready', async () => {
    const tx = arrange({
      orderTicketStatuses: [
        StationTicketStatus.READY,
        StationTicketStatus.IN_PROGRESS,
      ],
    });

    const result = await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(result.status).toBe(StationTicketStatus.READY);
    expect(result.items[0].status).toBe(OrderItemStatus.READY);
    expect(result.completedAt).not.toBeNull();
    expect(tx.stationTicketItem.updateMany).toHaveBeenCalledWith({
      where: { stationTicketId: 'ticket-1' },
      data: { status: OrderItemStatus.READY },
    });
    expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['order-item-1'] } },
      data: { status: OrderItemStatus.READY },
    });
    expect(orderStatusUpdates(tx)).toEqual([
      { status: OrderStatus.PARTIALLY_READY },
    ]);
    expect(ticketFindUniqueOrThrowMock).not.toHaveBeenCalled();
  });

  it('answers from the rows it just wrote without re-reading the ticket', async () => {
    arrange({ orderTicketStatuses: [StationTicketStatus.IN_PROGRESS] });

    const result = await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.IN_PROGRESS,
    });

    expect(result.stationTicketId).toBe('ticket-1');
    expect(ticketFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(ticketFindUniqueMock.mock.calls[0][0]).toMatchObject({
      relationLoadStrategy: 'join',
      where: { id: 'ticket-1' },
    });
    expect(ticketFindUniqueOrThrowMock).not.toHaveBeenCalled();
  });

  it('includes allergens and allergyAlert in the status change response', async () => {
    const base = buildTicket();
    const ticket = {
      ...base,
      order: { ...base.order, notes: 'alergia al maní' },
      stationTicketItems: base.stationTicketItems.map((row) => ({
        ...row,
        orderItem: {
          ...row.orderItem,
          menuItem: { dietaryTags: ['EGG', 'VEGAN', 'GLUTEN'] },
        },
      })),
    } as unknown as typeof base;

    arrange({
      ticket,
      orderTicketStatuses: [StationTicketStatus.READY],
    });

    const result = await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(result.allergyAlert).toBe(true);
    expect(result.items[0].allergens).toEqual(['GLUTEN', 'EGG']);
  });

  it('includes allergens and allergyAlert when the status was already applied', async () => {
    const base = buildTicket({ status: StationTicketStatus.READY });

    arrange({
      ticket: {
        ...base,
        stationTicketItems: base.stationTicketItems.map((row) => ({
          ...row,
          orderItem: { ...row.orderItem, notes: 'tengo celiaquía' },
        })),
      } as unknown as typeof base,
    });

    const result = await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(result.allergyAlert).toBe(true);
    expect(result.items[0].allergens).toEqual([]);
  });

  it('emits the whole-order ready event once the order rolls up to READY', async () => {
    arrange({
      lockedOrderStatus: OrderStatus.PARTIALLY_READY,
      orderTicketStatuses: [
        StationTicketStatus.READY,
        StationTicketStatus.READY,
      ],
    });

    await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock).toHaveBeenCalledWith(STATION_TICKET_READY_EVENT, {
      orderId: 'order-1',
      createdByStaffUserId: 'staff-waiter-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      openedByStaffUserId: 'staff-opener-1',
      assignedStaffUserId: 'staff-assigned-1',
    });
    expect(branchSettingsFindUniqueMock).not.toHaveBeenCalled();
  });

  it('emits a per-station ready event when partial delivery is on and other stations are pending', async () => {
    arrange({
      orderTicketStatuses: [
        StationTicketStatus.READY,
        StationTicketStatus.IN_PROGRESS,
      ],
    });

    await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(branchSettingsFindUniqueMock).toHaveBeenCalledWith({
      where: { branchId: 'branch-1' },
      select: { partialDeliveryEnabled: true },
    });
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock).toHaveBeenCalledWith(STATION_TICKET_READY_EVENT, {
      orderId: 'order-1',
      createdByStaffUserId: 'staff-waiter-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      openedByStaffUserId: 'staff-opener-1',
      assignedStaffUserId: 'staff-assigned-1',
      stationName: 'Cocina',
      partial: true,
    });
  });

  it('keeps the all-or-nothing notification when partial delivery is off', async () => {
    branchSettingsFindUniqueMock.mockResolvedValue({
      partialDeliveryEnabled: false,
    });
    arrange({
      orderTicketStatuses: [
        StationTicketStatus.READY,
        StationTicketStatus.IN_PROGRESS,
      ],
    });

    await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(emitMock).not.toHaveBeenCalled();
  });

  it('does not notify when a ticket only starts preparation', async () => {
    arrange({
      ticket: buildTicket({ status: StationTicketStatus.PENDING }),
      orderTicketStatuses: [StationTicketStatus.IN_PROGRESS],
    });

    await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.IN_PROGRESS,
    });

    expect(emitMock).not.toHaveBeenCalled();
    expect(branchSettingsFindUniqueMock).not.toHaveBeenCalled();
  });

  it('labels counter orders with the ticket number and customer label', async () => {
    arrange({
      ticket: buildTicket({
        tableSession: {
          isCounter: true,
          ticketNumber: 12,
          customerLabel: 'Ana',
          table: { code: 'MOSTRADOR' },
        },
      }),
      orderTicketStatuses: [StationTicketStatus.READY],
    });

    await service.execute(authUser, 'ticket-1', {
      status: StationTicketStatus.READY,
    });

    expect(emitMock).toHaveBeenCalledWith(
      STATION_TICKET_READY_EVENT,
      expect.objectContaining({ label: '#12 Ana', isCounter: true }),
    );
  });

  describe('station-ticket.status-changed event', () => {
    it('emits once with the new and previous status after an applied change', async () => {
      arrange({
        ticket: buildTicket({ status: StationTicketStatus.PENDING }),
        orderTicketStatuses: [StationTicketStatus.IN_PROGRESS],
      });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.IN_PROGRESS,
      });

      expect(statusChangedMock).toHaveBeenCalledTimes(1);
      expect(statusChangedMock).toHaveBeenCalledWith({
        branchId: 'branch-1',
        stationTicketId: 'ticket-1',
        orderId: 'order-1',
        status: StationTicketStatus.IN_PROGRESS,
        previousStatus: StationTicketStatus.PENDING,
      });
    });

    it('emits after the transaction commits', async () => {
      arrange({ orderTicketStatuses: [StationTicketStatus.READY] });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.READY,
      });

      expect(transactionMock.mock.invocationCallOrder[0]).toBeLessThan(
        statusChangedMock.mock.invocationCallOrder[0],
      );
    });

    it('emits for returns and cancellations too', async () => {
      arrange({
        ticket: buildTicket({ status: StationTicketStatus.READY }),
        orderTicketStatuses: [StationTicketStatus.IN_PROGRESS],
      });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.IN_PROGRESS,
      });

      expect(statusChangedMock).toHaveBeenCalledWith(
        expect.objectContaining({
          status: StationTicketStatus.IN_PROGRESS,
          previousStatus: StationTicketStatus.READY,
        }),
      );
    });

    it('does not emit for a repeated status', async () => {
      arrange({ ticket: buildTicket({ status: StationTicketStatus.READY }) });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.READY,
      });

      expect(statusChangedMock).not.toHaveBeenCalled();
    });

    it('does not emit when a concurrent duplicate already applied the change', async () => {
      arrange({
        updateManyCount: 0,
        currentTicketStatus: StationTicketStatus.PENDING,
      });
      ticketFindUniqueOrThrowMock.mockResolvedValue(
        buildTicket({ status: StationTicketStatus.PENDING }),
      );

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.PENDING,
      });

      expect(statusChangedMock).not.toHaveBeenCalled();
    });

    it('does not emit when the transition is rejected', async () => {
      arrange({ ticket: buildTicket({ status: StationTicketStatus.READY }) });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.PENDING,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(statusChangedMock).not.toHaveBeenCalled();
    });
  });

  describe('idempotency and invalid transitions', () => {
    it('returns the current ticket for a repeated status without writing or notifying', async () => {
      arrange({ ticket: buildTicket({ status: StationTicketStatus.READY }) });

      const result = await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.READY,
      });

      expect(result.status).toBe(StationTicketStatus.READY);
      expect(transactionMock).not.toHaveBeenCalled();
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('still rejects a kitchen cancel with 403 even when the ticket is already cancelled', async () => {
      arrange({
        ticket: buildTicket({ status: StationTicketStatus.CANCELLED }),
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.CANCELLED,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('rejects invalid transitions with Spanish labels instead of enum names', async () => {
      arrange({ ticket: buildTicket({ status: StationTicketStatus.READY }) });

      const error = await service
        .execute(authUser, 'ticket-1', { status: StationTicketStatus.PENDING })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toBe(
        'No se puede pasar un ticket de Listo a Pendiente.',
      );
    });

    it('rejects with 409 when the ticket changed to a different status concurrently', async () => {
      const tx = arrange({
        updateManyCount: 0,
        currentTicketStatus: StationTicketStatus.READY,
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.PENDING,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
    });

    it('treats a concurrent duplicate transition as an idempotent no-op', async () => {
      const tx = arrange({
        updateManyCount: 0,
        currentTicketStatus: StationTicketStatus.PENDING,
      });
      ticketFindUniqueOrThrowMock.mockResolvedValue(
        buildTicket({ status: StationTicketStatus.PENDING }),
      );

      const result = await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.PENDING,
      });

      expect(result.status).toBe(StationTicketStatus.PENDING);
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(tx.orderItem.updateMany).not.toHaveBeenCalled();
      expect(orderStatusUpdates(tx)).toEqual([]);
      expect(emitMock).not.toHaveBeenCalled();
    });
  });

  describe('returns', () => {
    it('returns an in-progress ticket to pending for kitchen staff', async () => {
      const tx = arrange({
        orderTicketStatuses: [StationTicketStatus.PENDING],
      });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.PENDING,
      });

      expect(tx.stationTicket.updateMany).toHaveBeenCalledWith({
        where: { id: 'ticket-1', status: StationTicketStatus.IN_PROGRESS },
        data: {
          status: StationTicketStatus.PENDING,
          startedAt: null,
          completedAt: null,
        },
      });
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: OrderItemStatus.PENDING } }),
      );
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'STATION_TICKET_RETURNED',
          actorStaffUserId: 'staff-1',
          before: { status: StationTicketStatus.IN_PROGRESS },
          after: { status: StationTicketStatus.PENDING },
        }),
      );
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('returns a ready ticket to preparation and rolls the order back', async () => {
      const tx = arrange({
        ticket: buildTicket({
          status: StationTicketStatus.READY,
          orderStatus: OrderStatus.READY,
          items: [item('1', OrderItemStatus.READY)],
        }),
        roles: ['BAR'],
        orderTicketStatuses: [
          StationTicketStatus.IN_PROGRESS,
          StationTicketStatus.READY,
        ],
      });

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.IN_PROGRESS,
      });

      expect(tx.stationTicket.updateMany).toHaveBeenCalledWith({
        where: { id: 'ticket-1', status: StationTicketStatus.READY },
        data: {
          status: StationTicketStatus.IN_PROGRESS,
          startedAt: new Date('2026-07-07T12:00:00.000Z'),
          completedAt: null,
        },
      });
      expect(orderStatusUpdates(tx)).toEqual([
        { status: OrderStatus.PARTIALLY_READY },
      ]);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('rejects returning a ticket once the order was delivered', async () => {
      arrange({
        ticket: buildTicket({
          status: StationTicketStatus.READY,
          orderStatus: OrderStatus.DELIVERED,
        }),
        roles: ['ADMIN'],
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.IN_PROGRESS,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects returning a ticket whose items were already handed over', async () => {
      arrange({
        ticket: buildTicket({
          status: StationTicketStatus.READY,
          orderStatus: OrderStatus.PARTIALLY_READY,
          items: [item('1', OrderItemStatus.DELIVERED)],
        }),
      });

      const error = await service
        .execute(authUser, 'ticket-1', {
          status: StationTicketStatus.IN_PROGRESS,
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toBe(
        'Ese ticket ya fue entregado; no se puede devolver.',
      );
      expect(transactionMock).not.toHaveBeenCalled();
    });
  });

  describe('cancelling a ticket', () => {
    const cancelling = (
      overrides: Parameters<typeof buildTicket>[0] = {},
      options: Parameters<typeof arrange>[0] = {},
    ) =>
      arrange({
        ticket: buildTicket({
          status: StationTicketStatus.PENDING,
          orderStatus: OrderStatus.ROUTED,
          ...overrides,
        }),
        roles: ['SUPERVISOR'],
        ...options,
      });

    const billContext = {
      id: 'bill-1',
      status: BillStatus.OPEN,
      activeChargeStatus: null,
      hasActiveDiscounts: false,
      hasActiveSplit: false,
    };

    beforeEach(() => {
      mockLockBillContext.mockResolvedValue(billContext);
      mockVoidOrderItemsFromBill.mockResolvedValue({
        before: { totalAmount: '6100', remainingAmount: '6100' },
        after: { totalAmount: '3000', remainingAmount: '3000' },
      });
    });

    it('voids the ticket items from the bill, locking the bill before the order row', async () => {
      const tx = cancelling(
        {},
        {
          orderTicketStatuses: [
            StationTicketStatus.CANCELLED,
            StationTicketStatus.PENDING,
          ],
        },
      );

      const result = await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.CANCELLED,
      });

      expect(result.status).toBe(StationTicketStatus.CANCELLED);
      expect(result.refundRequired).toBe(false);
      expect(mockLockBillContext).toHaveBeenCalledWith(tx, 'bill-1');
      expect(mockVoidOrderItemsFromBill).toHaveBeenCalledWith(
        tx,
        'bill-1',
        ['order-item-1'],
        { bill: billContext },
      );
      expect(mockLockBillContext.mock.invocationCallOrder[0]).toBeLessThan(
        tx.order.update.mock.invocationCallOrder[0],
      );
      expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['order-item-1'] } },
        data: { status: OrderItemStatus.CANCELLED },
      });
      expect(orderStatusUpdates(tx)).toEqual([]);
      expect(auditRecordMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'STATION_TICKET_CANCELLED',
          actorRole: 'SUPERVISOR',
          before: {
            status: StationTicketStatus.PENDING,
            billTotalAmount: '6100',
            billRemainingAmount: '6100',
          },
          after: {
            status: StationTicketStatus.CANCELLED,
            billTotalAmount: '3000',
            billRemainingAmount: '3000',
          },
        }),
      );
    });

    it('refuses to cancel while a terminal charge is active on the bill, before touching the ticket', async () => {
      const tx = cancelling({});
      mockLockBillContext.mockResolvedValue({
        ...billContext,
        activeChargeStatus: 'SENT',
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.CANCELLED,
        }),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });

      expect(mockLockBillContext).toHaveBeenCalledWith(tx, 'bill-1');
      expect(tx.order.update).not.toHaveBeenCalled();
      expect(mockVoidOrderItemsFromBill).not.toHaveBeenCalled();
    });

    it('cancels the order when its last ticket is cancelled', async () => {
      const tx = cancelling(
        {},
        { orderTicketStatuses: [StationTicketStatus.CANCELLED] },
      );

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.CANCELLED,
      });

      expect(orderStatusUpdates(tx)).toEqual([
        { status: OrderStatus.CANCELLED },
      ]);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('leaves a prepaid bill untouched, still cancels the ticket and asks for a refund from Caja', async () => {
      const tx = cancelling(
        { paymentPolicy: PaymentPolicy.PREPAID },
        { orderTicketStatuses: [StationTicketStatus.CANCELLED] },
      );

      const result = await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.CANCELLED,
      });

      expect(result.paymentPolicy).toBe(PaymentPolicy.PREPAID);
      expect(result.refundRequired).toBe(true);
      expect(mockLockBillContext).not.toHaveBeenCalled();
      expect(mockVoidOrderItemsFromBill).not.toHaveBeenCalled();
      expect(orderStatusUpdates(tx)).toEqual([
        { status: OrderStatus.CANCELLED },
      ]);
      expect(auditRecordMock).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'STATION_TICKET_CANCELLED',
          after: {
            status: StationTicketStatus.CANCELLED,
            refundRequired: true,
          },
        }),
      );
    });

    it('propagates REFUND_REQUIRED from the bill reconciliation and notifies nobody', async () => {
      cancelling({}, { orderTicketStatuses: [StationTicketStatus.CANCELLED] });
      mockVoidOrderItemsFromBill.mockRejectedValue(
        new ConflictException({ code: 'REFUND_REQUIRED', billId: 'bill-1' }),
      );

      const error = await service
        .execute(authUser, 'ticket-1', {
          status: StationTicketStatus.CANCELLED,
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect(
        ((error as ConflictException).getResponse() as { code: string }).code,
      ).toBe('REFUND_REQUIRED');
      expect(auditRecordMock).not.toHaveBeenCalled();
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('signals the order as ready when the cancelled ticket was the only one pending', async () => {
      const tx = cancelling(
        {},
        {
          lockedOrderStatus: OrderStatus.PARTIALLY_READY,
          orderTicketStatuses: [
            StationTicketStatus.READY,
            StationTicketStatus.CANCELLED,
          ],
          undeliveredItems: 1,
        },
      );

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.CANCELLED,
      });

      expect(orderStatusUpdates(tx)).toEqual([{ status: OrderStatus.READY }]);
      expect(emitMock).toHaveBeenCalledTimes(1);
      expect(emitMock).toHaveBeenCalledWith(
        STATION_TICKET_READY_EVENT,
        expect.objectContaining({ orderId: 'order-1', label: 'M01' }),
      );
    });

    it('delivers the order instead when everything left was already handed over', async () => {
      const tx = cancelling(
        {},
        {
          lockedOrderStatus: OrderStatus.PARTIALLY_READY,
          orderTicketStatuses: [
            StationTicketStatus.READY,
            StationTicketStatus.CANCELLED,
          ],
          undeliveredItems: 0,
        },
      );

      await service.execute(authUser, 'ticket-1', {
        status: StationTicketStatus.CANCELLED,
      });

      expect(orderStatusUpdates(tx)).toEqual([
        { status: OrderStatus.DELIVERED },
      ]);
      expect(emitMock).not.toHaveBeenCalled();
    });

    it('only allows supervisors or admins to cancel a ticket', async () => {
      arrange({
        ticket: buildTicket({ status: StationTicketStatus.PENDING }),
        roles: ['KITCHEN'],
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.CANCELLED,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('does not allow cancelling a ready ticket', async () => {
      arrange({
        ticket: buildTicket({
          status: StationTicketStatus.READY,
          orderStatus: OrderStatus.READY,
        }),
        roles: ['ADMIN'],
      });

      await expect(
        service.execute(authUser, 'ticket-1', {
          status: StationTicketStatus.CANCELLED,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
