import { Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { StaffAlertCreatedEvent } from '../domain/staff-alert-events';
import type { PushNotificationService } from './push-notification.service';
import { StaffAlertPushListener } from './staff-alert-push.listener';

describe('StaffAlertPushListener', () => {
  const notifyBranchRolesMock = jest.fn();
  let listener: StaffAlertPushListener;

  const event: StaffAlertCreatedEvent = {
    alertId: 'alert-1',
    branchId: 'branch-1',
    targetRoles: [Role.WAITER, Role.CASHIER],
    senderStaffUserId: 'staff-9',
    senderName: 'Luis Soto',
    senderRole: Role.KITCHEN,
    message: 'Agotado: salmón',
  };

  beforeEach(() => {
    jest.resetAllMocks();
    notifyBranchRolesMock.mockResolvedValue(undefined);
    listener = new StaffAlertPushListener({
      notifyBranchRoles: notifyBranchRolesMock,
    } as unknown as PushNotificationService);
  });

  it('pushes the alert to the target roles with a Spanish title and the message as body', async () => {
    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledTimes(1);
    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.WAITER, Role.CASHIER],
      {
        title: 'Aviso de Luis Soto (Cocina)',
        body: 'Agotado: salmón',
        data: {
          type: 'staff-alert.created',
          alertId: 'alert-1',
          branchId: 'branch-1',
        },
      },
      [],
      ['staff-9'],
    );
  });

  it.each([
    [Role.ADMIN, 'Administrador'],
    [Role.SUPERVISOR, 'Supervisor'],
    [Role.CASHIER, 'Cajero'],
    [Role.WAITER, 'Mesero'],
    [Role.KITCHEN, 'Cocina'],
    [Role.BAR, 'Barra'],
  ])('labels the sender role %s as %s', async (senderRole, label) => {
    await listener.handle({ ...event, senderRole });

    expect(notifyBranchRolesMock.mock.calls[0][2].title).toBe(
      `Aviso de Luis Soto (${label})`,
    );
  });

  it('does not propagate a push failure', async () => {
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    notifyBranchRolesMock.mockRejectedValue(new Error('fcm down'));

    await expect(listener.handle(event)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);

    error.mockRestore();
  });
});
