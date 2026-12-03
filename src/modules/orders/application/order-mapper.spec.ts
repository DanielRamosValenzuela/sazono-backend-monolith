import { OrderItemStatus, OrderStatus, Prisma } from '@prisma/client';
import { mapQrOrder } from './order-mapper';

describe('mapQrOrder', () => {
  const row = {
    id: 'order-1',
    status: OrderStatus.AWAITING_PAYMENT,
    createdAt: new Date('2026-07-07T12:00:00.000Z'),
    orderItems: [
      {
        id: 'item-1',
        nameSnapshot: 'Papas',
        priceSnapshot: new Prisma.Decimal(3000),
        quantity: 2,
        status: OrderItemStatus.PENDING,
        modifiers: [
          {
            nameSnapshot: 'Duquesa',
            pathSnapshot: ['Papas', 'Duquesa'],
            priceDeltaSnapshot: new Prisma.Decimal(1500),
          },
          {
            nameSnapshot: 'Sin sal',
            pathSnapshot: [],
            priceDeltaSnapshot: new Prisma.Decimal(0),
          },
        ],
      },
    ],
  };

  it('keeps totals, item names and modifiers', () => {
    const result = mapQrOrder(row);

    expect(result).toEqual({
      orderId: 'order-1',
      status: OrderStatus.AWAITING_PAYMENT,
      createdAt: '2026-07-07T12:00:00.000Z',
      orderTotalAmount: '6000',
      items: [
        {
          orderItemId: 'item-1',
          name: 'Papas',
          unitPrice: '3000',
          quantity: 2,
          totalPrice: '6000',
          status: OrderItemStatus.PENDING,
          modifiers: [
            { path: ['Papas', 'Duquesa'], name: 'Duquesa', priceDelta: '1500' },
            { path: ['Sin sal'], name: 'Sin sal', priceDelta: '0' },
          ],
        },
      ],
    });
  });

  it('does not expose staff-only or internal fields', () => {
    const serialized = JSON.stringify(
      mapQrOrder({
        ...row,
        notes: 'alergia al mani',
        tableSessionId: 'session-1',
        billId: 'bill-1',
        branchId: 'branch-1',
        stationTickets: [],
      } as typeof row),
    );

    for (const forbidden of [
      'notes',
      'alergia',
      'tableSessionId',
      'billId',
      'branchId',
      'preparationStation',
      'stationTickets',
      'paymentPolicy',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});
