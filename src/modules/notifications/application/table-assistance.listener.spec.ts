import { Role } from '@prisma/client';
import { TABLE_ASSISTANCE_REQUESTED_EVENT } from '../../floor/domain/table-assistance';
import type { PushNotificationService } from './push-notification.service';
import { TableAssistanceListener } from './table-assistance.listener';

describe('TableAssistanceListener', () => {
  const sendToStaffUsersMock = jest.fn();
  const notifyBranchRolesMock = jest.fn();
  const listener = new TableAssistanceListener({
    sendToStaffUsers: sendToStaffUsersMock,
    notifyBranchRoles: notifyBranchRolesMock,
  } as unknown as PushNotificationService);

  const base = {
    branchId: 'branch-1',
    tableId: 'table-1',
    tableName: 'Mesa 4',
    tableSessionId: 'session-1',
  };

  beforeEach(() => jest.clearAllMocks());

  it('notifies only the assigned waiter when the table has one', async () => {
    await listener.handle({
      ...base,
      type: 'WAITER',
      assignedStaffUserId: 'staff-1',
    });

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(['staff-1'], {
      title: 'Llaman al mesero',
      body: 'Mesa 4: el comensal necesita al mesero.',
      data: {
        type: TABLE_ASSISTANCE_REQUESTED_EVENT,
        tableId: 'table-1',
        assistance: 'WAITER',
      },
    });
    expect(notifyBranchRolesMock).not.toHaveBeenCalled();
  });

  it('notifies branch waiters and cashiers when nobody is assigned', async () => {
    await listener.handle({
      ...base,
      type: 'BILL',
      assignedStaffUserId: null,
    });

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.WAITER, Role.CASHIER],
      expect.objectContaining({
        title: 'Piden la cuenta',
        body: 'Mesa 4: el comensal pide la cuenta.',
      }),
    );
    expect(sendToStaffUsersMock).not.toHaveBeenCalled();
  });
});
