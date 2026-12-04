import { Role } from '@prisma/client';
import { TABLE_ASSISTANCE_REQUESTED_EVENT } from '../../floor/domain/table-assistance';
import type { PushNotificationService } from './push-notification.service';
import { TableAssistanceListener } from './table-assistance.listener';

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

    expect(sendToStaffUsersMock).toHaveBeenCalledWith(
      ['staff-1'],
      expect.any(Function),
    );
    const data = {
      type: TABLE_ASSISTANCE_REQUESTED_EVENT,
      tableId: 'table-1',
      assistance: 'WAITER',
    };
    expect(renderedCall(sendToStaffUsersMock, 1)).toEqual({
      title: 'Llaman al mesero',
      body: 'Mesa 4: el comensal necesita al mesero.',
      data,
    });
    expect(renderedCall(sendToStaffUsersMock, 1, 'en')).toEqual({
      title: 'Waiter called',
      body: 'Mesa 4: the guest needs a waiter.',
      data,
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
      expect.any(Function),
    );
    expect(renderedCall(notifyBranchRolesMock, 2)).toMatchObject({
      title: 'Piden la cuenta',
      body: 'Mesa 4: el comensal pide la cuenta.',
    });
    expect(renderedCall(notifyBranchRolesMock, 2, 'en')).toMatchObject({
      title: 'Bill requested',
      body: 'Mesa 4: the guest is asking for the bill.',
    });
    expect(sendToStaffUsersMock).not.toHaveBeenCalled();
  });
});
