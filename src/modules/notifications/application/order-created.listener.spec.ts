import { PreparationStationType, Role } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ORDER_CREATED_EVENT } from '../../orders/domain/order-events';
import { OrderCreatedListener } from './order-created.listener';
import type { PushNotificationService } from './push-notification.service';

type RenderedPush = {
  title: string;
  body: string;
  data?: Record<string, string>;
};

const renderedCall = (
  mock: jest.Mock,
  payloadIndex: number,
  locale: 'es' | 'en' = 'es',
): RenderedPush =>
  (mock.mock.calls[0][payloadIndex] as (l: 'es' | 'en') => RenderedPush)(
    locale,
  );

describe('OrderCreatedListener', () => {
  const notifyBranchRolesMock = jest.fn();
  const orderFindUniqueMock = jest.fn();
  const listener = new OrderCreatedListener(
    {
      notifyBranchRoles: notifyBranchRolesMock,
    } as unknown as PushNotificationService,
    { order: { findUnique: orderFindUniqueMock } } as unknown as PrismaService,
  );
  const event = { orderId: 'order-1', branchId: 'branch-1' };
  const tableSession = {
    isCounter: false,
    ticketNumber: null,
    customerLabel: null,
    table: { code: 'M03' },
  };
  const ticket = (
    name: string,
    stationType: PreparationStationType,
    quantities: number[],
  ) => ({
    preparationStation: { name, stationType },
    stationTicketItems: quantities.map((quantity) => ({ quantity })),
  });

  beforeEach(() => jest.clearAllMocks());

  it('notifies only kitchen staff for a kitchen-only order and names table, items and station', async () => {
    orderFindUniqueMock.mockResolvedValue({
      tableSession,
      stationTickets: [
        ticket('Cocina', PreparationStationType.KITCHEN, [1, 1]),
      ],
    });

    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.KITCHEN],
      expect.any(Function),
    );
    expect(renderedCall(notifyBranchRolesMock, 2)).toEqual({
      title: 'Nueva orden',
      body: 'M03: 2 ítems para Cocina.',
      data: { orderId: 'order-1', type: ORDER_CREATED_EVENT },
    });
    expect(renderedCall(notifyBranchRolesMock, 2, 'en')).toEqual({
      title: 'New order',
      body: 'M03: 2 items for Cocina.',
      data: { orderId: 'order-1', type: ORDER_CREATED_EVENT },
    });
  });

  it('notifies only bar staff for a bar-only order', async () => {
    orderFindUniqueMock.mockResolvedValue({
      tableSession,
      stationTickets: [ticket('Barra', PreparationStationType.BAR, [1])],
    });

    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.BAR],
      expect.any(Function),
    );
    expect(renderedCall(notifyBranchRolesMock, 2).body).toBe(
      'M03: 1 ítem para Barra.',
    );
    expect(renderedCall(notifyBranchRolesMock, 2, 'en').body).toBe(
      'M03: 1 item for Barra.',
    );
  });

  it('notifies both roles for a mixed order and labels counter orders with ticket and customer', async () => {
    orderFindUniqueMock.mockResolvedValue({
      tableSession: {
        isCounter: true,
        ticketNumber: 12,
        customerLabel: 'Ana',
        table: { code: 'MOSTRADOR' },
      },
      stationTickets: [
        ticket('Cocina', PreparationStationType.KITCHEN, [2]),
        ticket('Barra', PreparationStationType.BAR, [1]),
      ],
    });

    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.KITCHEN, Role.BAR],
      expect.any(Function),
    );
    expect(renderedCall(notifyBranchRolesMock, 2).body).toBe(
      '#12 Ana: 3 ítems para Cocina, Barra.',
    );
  });

  it('keeps both roles for stations that are not clearly kitchen or bar', async () => {
    orderFindUniqueMock.mockResolvedValue({
      tableSession,
      stationTickets: [ticket('Postres', PreparationStationType.DESSERT, [1])],
    });

    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.KITCHEN, Role.BAR],
      expect.anything(),
    );
  });

  it('falls back to the generic broadcast when the order context cannot be read', async () => {
    orderFindUniqueMock.mockRejectedValue(new Error('db down'));

    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.KITCHEN, Role.BAR],
      expect.any(Function),
    );
    expect(renderedCall(notifyBranchRolesMock, 2).body).toBe(
      'Hay una nueva orden en el salón.',
    );
    expect(renderedCall(notifyBranchRolesMock, 2, 'en')).toMatchObject({
      title: 'New order',
      body: 'There is a new order in the dining room.',
    });
  });

  it('never throws when the push fails', async () => {
    orderFindUniqueMock.mockResolvedValue(null);
    notifyBranchRolesMock.mockRejectedValue(new Error('fcm down'));

    await expect(listener.handle(event)).resolves.toBeUndefined();
  });
});
