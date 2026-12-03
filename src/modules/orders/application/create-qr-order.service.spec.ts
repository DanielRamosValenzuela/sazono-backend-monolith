import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  BranchStatus,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  RestaurantStatus,
  TableSessionOpenedBySource,
  TableStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CreateQrOrderService } from './create-qr-order.service';
import type { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';

jest.mock('../../billing/application/allocate-bill-number', () => ({
  allocateBillNumber: jest.fn().mockResolvedValue(7),
}));

describe('CreateQrOrderService', () => {
  const tableFindUniqueMock = jest.fn();
  const orderFindUniqueOrThrowMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    table: {
      findUnique: tableFindUniqueMock,
    },
    order: {
      findUniqueOrThrow: orderFindUniqueOrThrowMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const resolveMock = jest.fn();
  const orderableMenuItemResolverService = {
    resolve: resolveMock,
  } as unknown as OrderableMenuItemResolverService;

  let service: CreateQrOrderService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreateQrOrderService(
      prisma,
      orderableMenuItemResolverService,
    );
  });

  it('opens a session when the table has none and leaves the order awaiting payment', async () => {
    tableFindUniqueMock.mockResolvedValue({
      id: 'table-1',
      branchId: 'branch-1',
      status: TableStatus.AVAILABLE,
      branch: {
        status: BranchStatus.ACTIVE,
        restaurant: { status: RestaurantStatus.ACTIVE },
        settings: {
          qrOrderingEnabled: true,
        },
      },
    });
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

    const sessionFindFirstMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue(null);
    const sessionCreateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ id: 'session-1' });
    const billCreateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ id: 'bill-1' });
    const tableUpdateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({});
    const orderCreateMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ id: 'order-1' });
    const orderItemCreateManyMock = jest
      .fn<Promise<unknown>, [unknown]>()
      .mockResolvedValue({ count: 1 });
    const orderItemModifierCreateManyMock = jest.fn<
      Promise<unknown>,
      [unknown]
    >();
    const billItemCreateManyMock = jest.fn<Promise<unknown>, [unknown]>();
    const stationTicketCreateMock = jest.fn<Promise<unknown>, [unknown]>();

    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          tableSession: {
            findFirst: sessionFindFirstMock,
            create: sessionCreateMock,
          },
          bill: { create: billCreateMock },
          table: { update: tableUpdateMock },
          order: { create: orderCreateMock },
          orderItem: { createMany: orderItemCreateManyMock },
          orderItemModifier: { createMany: orderItemModifierCreateManyMock },
          billItem: { createMany: billItemCreateManyMock },
          stationTicket: { create: stationTicketCreateMock },
        }),
    );

    orderFindUniqueOrThrowMock.mockResolvedValue({
      id: 'order-1',
      tableSessionId: 'session-1',
      billId: 'bill-1',
      branchId: 'branch-1',
      source: 'QR',
      paymentPolicy: PaymentPolicy.PREPAID,
      status: OrderStatus.AWAITING_PAYMENT,
      notes: null,
      submittedAt: new Date('2026-07-07T12:00:00.000Z'),
      createdAt: new Date('2026-07-07T12:00:00.000Z'),
      orderItems: [],
      stationTickets: [],
    });

    const result = await service.execute('qr-token-1', {
      items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
    });

    expect(result.status).toBe(OrderStatus.AWAITING_PAYMENT);
    expect(result.paymentPolicy).toBe(PaymentPolicy.PREPAID);

    const sessionCreateArgs = sessionCreateMock.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(sessionCreateArgs.data).toMatchObject({
      openedBySource: TableSessionOpenedBySource.QR,
    });
    expect(orderItemCreateManyMock).toHaveBeenCalledTimes(1);
    const orderItemCreateArgs = orderItemCreateManyMock.mock.calls[0][0] as {
      data: Array<Record<string, unknown>>;
    };
    expect(orderItemCreateArgs.data).toHaveLength(1);
    expect(orderItemCreateArgs.data[0]).toMatchObject({
      menuItemId: 'menu-item-1',
      menuCategoryId: 'category-bar',
      categoryPathSnapshot: ['Bar', 'Cocteles'],
      nameSnapshot: 'Pisco Sour',
    });
    expect(orderItemModifierCreateManyMock).not.toHaveBeenCalled();
    expect(billItemCreateManyMock).not.toHaveBeenCalled();
    expect(stationTicketCreateMock).not.toHaveBeenCalled();
  });

  it('rejects QR orders when the branch disabled QR ordering', async () => {
    tableFindUniqueMock.mockResolvedValue({
      id: 'table-1',
      branchId: 'branch-1',
      status: TableStatus.AVAILABLE,
      branch: {
        status: BranchStatus.ACTIVE,
        restaurant: { status: RestaurantStatus.ACTIVE },
        settings: {
          qrOrderingEnabled: false,
        },
      },
    });

    await expect(
      service.execute('qr-token-1', {
        items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects QR orders for unknown or disabled tables', async () => {
    tableFindUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute('qr-token-x', {
        items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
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

      await expect(
        service.execute('qr-token-1', {
          items: [{ menuItemId: 'menu-item-1', quantity: 1 }],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(resolveMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    },
  );
});
