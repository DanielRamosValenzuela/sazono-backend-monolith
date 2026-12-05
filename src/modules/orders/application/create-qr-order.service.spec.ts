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
import { CreateQrOrderService } from './create-qr-order.service';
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
    order: { create: orderCreateMock },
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

  it('rejects QR orders when the branch disabled QR ordering', async () => {
    tableFindUniqueMock.mockResolvedValue(
      availableTable({ qrOrderingEnabled: false }),
    );

    await expect(placeOrder(service)).rejects.toBeInstanceOf(
      BadRequestException,
    );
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
