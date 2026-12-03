import { Role } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { STATION_TICKET_READY_EVENT } from '../../kitchen/domain/station-ticket-events';
import { StationTicketReadyListener } from './station-ticket-ready.listener';
import type { PushNotificationService } from './push-notification.service';

describe('StationTicketReadyListener', () => {
  const sendToStaffUsersMock = jest.fn();
  const notifyBranchRolesMock = jest.fn();
  const settingsFindUniqueMock = jest.fn();
  const listener = new StationTicketReadyListener(
    {
      sendToStaffUsers: sendToStaffUsersMock,
      notifyBranchRoles: notifyBranchRolesMock,
    } as unknown as PushNotificationService,
    {
      branchSettings: { findUnique: settingsFindUniqueMock },
    } as unknown as PrismaService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    settingsFindUniqueMock.mockResolvedValue({ tableAssignmentEnabled: true });
  });

  it('notifies the creator and the opener of a table order, with the table code', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'staff-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      openedByStaffUserId: 'staff-2',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(['staff-1', 'staff-2'], {
      title: 'Pedido listo',
      body: 'M01: tu pedido está listo para servir.',
      data: { orderId: 'order-1', type: STATION_TICKET_READY_EVENT },
    });
    expect(notifyBranchRolesMock).not.toHaveBeenCalled();
  });

  it('notifies a single user once when creator, opener and assignee are the same', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'staff-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      openedByStaffUserId: 'staff-1',
      assignedStaffUserId: 'staff-1',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['staff-1'],
      expect.anything(),
    );
    expect(settingsFindUniqueMock).not.toHaveBeenCalled();
  });

  it('adds the assigned waiter when table assignment is enabled', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'cashier-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      openedByStaffUserId: 'cashier-1',
      assignedStaffUserId: 'waiter-1',
    });

    expect(settingsFindUniqueMock).toHaveBeenCalledWith({
      where: { branchId: 'branch-1' },
      select: { tableAssignmentEnabled: true },
    });
    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['cashier-1', 'waiter-1'],
      expect.anything(),
    );
  });

  it('ignores a stale assignee when table assignment is disabled', async () => {
    settingsFindUniqueMock.mockResolvedValue({ tableAssignmentEnabled: false });

    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'cashier-1',
      branchId: 'branch-1',
      isCounter: false,
      openedByStaffUserId: null,
      assignedStaffUserId: 'waiter-1',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['cashier-1'],
      expect.anything(),
    );
  });

  it('notifies the opener of a QR order that has no creator', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: null,
      branchId: 'branch-1',
      label: 'M02',
      isCounter: false,
      openedByStaffUserId: 'staff-2',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['staff-2'],
      expect.objectContaining({
        body: 'M02: tu pedido está listo para servir.',
      }),
    );
    expect(notifyBranchRolesMock).not.toHaveBeenCalled();
  });

  it('falls back to every waiter of the branch for a QR order nobody owns', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: null,
      branchId: 'branch-1',
      label: 'M02',
      isCounter: false,
      openedByStaffUserId: null,
      assignedStaffUserId: null,
    });

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.WAITER],
      expect.objectContaining({ title: 'Pedido listo' }),
    );
    expect(sendToStaffUsersMock).not.toHaveBeenCalled();
  });

  it('notifies the opener plus branch waiters and cashiers for counter orders', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'staff-1',
      branchId: 'branch-1',
      label: '#12 Ana',
      isCounter: true,
      openedByStaffUserId: 'staff-2',
    });

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.WAITER, Role.CASHIER],
      {
        title: 'Pedido listo',
        body: '#12 Ana: tu pedido está listo para servir.',
        data: { orderId: 'order-1', type: STATION_TICKET_READY_EVENT },
      },
      ['staff-2'],
    );
    expect(sendToStaffUsersMock).not.toHaveBeenCalled();
  });

  it('names the station when only part of the order is ready', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'staff-1',
      branchId: 'branch-1',
      label: 'M01',
      isCounter: false,
      stationName: 'Barra',
      partial: true,
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['staff-1'],
      expect.objectContaining({ body: 'M01: Barra listo para servir.' }),
    );
  });

  it('keeps a generic body when the event carries no label', async () => {
    await listener.handle({
      orderId: 'order-1',
      createdByStaffUserId: 'staff-1',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['staff-1'],
      expect.objectContaining({ body: 'Tu pedido está listo para servir.' }),
    );
  });

  it('does nothing when there is nobody to notify and no branch to fall back to', async () => {
    await listener.handle({ orderId: 'order-1', createdByStaffUserId: null });

    expect(sendToStaffUsersMock).not.toHaveBeenCalled();
    expect(notifyBranchRolesMock).not.toHaveBeenCalled();
  });

  it('never throws when the push fails', async () => {
    sendToStaffUsersMock.mockRejectedValue(new Error('fcm down'));

    await expect(
      listener.handle({ orderId: 'order-1', createdByStaffUserId: 'staff-1' }),
    ).resolves.toBeUndefined();
  });
});
