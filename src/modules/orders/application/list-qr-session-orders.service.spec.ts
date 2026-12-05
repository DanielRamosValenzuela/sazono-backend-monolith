import { NotFoundException } from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  Prisma,
  TableSessionStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListQrSessionOrdersService } from './list-qr-session-orders.service';

describe('ListQrSessionOrdersService', () => {
  const sessionFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const prisma = {
    tableSession: { findFirst: sessionFindFirstMock },
    table: { findFirst: tableFindFirstMock },
  } as unknown as PrismaService;

  let service: ListQrSessionOrdersService;

  const order = (id: string, status: OrderStatus) => ({
    id,
    status,
    createdAt: new Date('2026-07-07T12:00:00.000Z'),
    orderItems: [
      {
        id: `${id}-item`,
        nameSnapshot: 'Pisco Sour',
        priceSnapshot: new Prisma.Decimal(5900),
        quantity: 2,
        status: OrderItemStatus.PENDING,
        modifiers: [],
      },
    ],
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListQrSessionOrdersService(prisma);
  });

  it('throws NotFoundException for an unknown, virtual or disabled table', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue(null);

    await expect(service.execute('bad-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns an empty list when the table has no active session', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    await expect(service.execute('qr-token')).resolves.toEqual([]);
  });

  it('returns every order of an open session mapped for the diner', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      orders: [
        order('order-1', OrderStatus.AWAITING_PAYMENT),
        order('order-2', OrderStatus.DELIVERED),
      ],
    });

    const result = await service.execute('qr-token');

    expect(result.map((entry) => entry.orderId)).toEqual([
      'order-1',
      'order-2',
    ]);
    expect(result[0].orderTotalAmount).toBe('11800');
  });

  it('hides the history of a paid session once everything was delivered or cancelled', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      orders: [
        order('order-1', OrderStatus.DELIVERED),
        order('order-2', OrderStatus.CANCELLED),
      ],
    });

    await expect(service.execute('qr-token')).resolves.toEqual([]);
  });

  it('keeps the orders of a paid session while one is still in the kitchen', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      orders: [
        order('order-1', OrderStatus.DELIVERED),
        order('order-2', OrderStatus.IN_PREPARATION),
      ],
    });

    const result = await service.execute('qr-token');

    expect(result).toHaveLength(2);
  });

  it('returns the same empty list to any scanner of a paid and fully delivered table', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.PAYMENT_COMPLETED,
      orders: [
        order('order-1', OrderStatus.DELIVERED),
        order('order-2', OrderStatus.CANCELLED),
      ],
    });

    const firstScanner = await service.execute('qr-token');
    const newScanner = await service.execute('qr-token');

    expect(firstScanner).toEqual([]);
    expect(newScanner).toEqual([]);
  });

  it('selects and maps only diner-safe fields, never notes, stations or internal ids', async () => {
    sessionFindFirstMock.mockResolvedValue({
      status: TableSessionStatus.OPEN,
      orders: [
        {
          ...order('order-1', OrderStatus.IN_PREPARATION),
          notes: 'sin cebolla, alergia a nueces',
          billId: 'bill-1',
          tableSessionId: 'session-1',
          branchId: 'branch-1',
          stationTickets: [{ stationTicketId: 'ticket-1' }],
          orderItems: [
            {
              id: 'item-1',
              nameSnapshot: 'Pisco Sour',
              priceSnapshot: new Prisma.Decimal(5900),
              quantity: 1,
              status: OrderItemStatus.PENDING,
              notes: 'nota privada',
              preparationStation: { name: 'Barra' },
              menuItemId: 'menu-item-1',
              modifiers: [
                {
                  nameSnapshot: 'Doble',
                  pathSnapshot: [],
                  priceDeltaSnapshot: new Prisma.Decimal(500),
                  modifierOptionId: 'option-1',
                },
              ],
            },
          ],
        },
      ],
    });

    const [result] = await service.execute('qr-token');
    const select = (
      sessionFindFirstMock.mock.calls[0][0] as {
        select: { orders: { select: Record<string, unknown> } };
      }
    ).select.orders.select;

    expect(Object.keys(select).sort()).toEqual([
      'createdAt',
      'id',
      'orderItems',
      'status',
    ]);
    expect(Object.keys(result).sort()).toEqual([
      'createdAt',
      'items',
      'orderId',
      'orderTotalAmount',
      'status',
    ]);
    expect(Object.keys(result.items[0]).sort()).toEqual([
      'modifiers',
      'name',
      'orderItemId',
      'quantity',
      'status',
      'totalPrice',
      'unitPrice',
    ]);
    expect(Object.keys(result.items[0].modifiers[0]).sort()).toEqual([
      'name',
      'path',
      'priceDelta',
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /alergia|nota privada|Barra|bill-1|session-1|ticket-1|menu-item-1|option-1/,
    );
  });
});
