import { Role, StaffUserStatus } from '@prisma/client';
import type { FirebaseAdminService } from '../../../common/firebase/firebase-admin.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { PushNotificationService } from './push-notification.service';

describe('PushNotificationService', () => {
  const staffDeviceTokenFindManyMock = jest.fn();
  const staffDeviceTokenDeleteManyMock = jest.fn();
  const staffUserBranchRoleFindManyMock = jest.fn();
  const prisma = {
    staffDeviceToken: {
      findMany: staffDeviceTokenFindManyMock,
      deleteMany: staffDeviceTokenDeleteManyMock,
    },
    staffUserBranchRole: {
      findMany: staffUserBranchRoleFindManyMock,
    },
  } as unknown as PrismaService;

  const sendEachForMulticastMock = jest.fn();

  let service: PushNotificationService;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('does nothing when Firebase Admin is not configured', async () => {
    const firebaseAdminService = {
      isEnabled: false,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    await service.sendToStaffUsers(['staff-1'], {
      title: 'Nuevo pedido',
      body: 'Hay un nuevo pedido en el salón.',
    });

    expect(staffDeviceTokenFindManyMock).not.toHaveBeenCalled();
    expect(sendEachForMulticastMock).not.toHaveBeenCalled();
  });

  it('does nothing when there are no staff user ids to notify', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    await service.sendToStaffUsers([], {
      title: 'Nuevo pedido',
      body: 'Hay un nuevo pedido en el salón.',
    });

    expect(staffDeviceTokenFindManyMock).not.toHaveBeenCalled();
  });

  it('sends a multicast push and cleans up invalid tokens', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffDeviceTokenFindManyMock.mockResolvedValue([
      { id: 'token-1', fcmToken: 'fcm-1', soundEnabled: true },
      { id: 'token-2', fcmToken: 'fcm-2', soundEnabled: true },
    ]);
    sendEachForMulticastMock.mockResolvedValue({
      responses: [
        { success: true, messageId: 'msg-1' },
        {
          success: false,
          error: { code: 'messaging/registration-token-not-registered' },
        },
      ],
      successCount: 1,
      failureCount: 1,
    });

    await service.sendToStaffUsers(['staff-1'], {
      title: 'Pedido listo',
      body: 'Tu pedido está listo para servir.',
    });

    expect(sendEachForMulticastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['fcm-1', 'fcm-2'],
      }),
    );
    expect(staffDeviceTokenDeleteManyMock).toHaveBeenCalledWith({
      where: { id: { in: ['token-2'] } },
    });
  });

  it('splits sound and silent tokens and cleans invalid ones from both', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffDeviceTokenFindManyMock.mockResolvedValue([
      { id: 'token-1', fcmToken: 'fcm-1', soundEnabled: true },
      { id: 'token-2', fcmToken: 'fcm-2', soundEnabled: false },
      { id: 'token-3', fcmToken: 'fcm-3', soundEnabled: false },
    ]);
    sendEachForMulticastMock
      .mockResolvedValueOnce({ responses: [{ success: true }] })
      .mockResolvedValueOnce({
        responses: [
          { success: true },
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
        ],
      });

    await service.sendToStaffUsers(['staff-1'], {
      title: 'Nuevo pedido',
      body: 'Hay un nuevo pedido.',
    });

    expect(sendEachForMulticastMock).toHaveBeenCalledTimes(2);
    expect(sendEachForMulticastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['fcm-1'],
        android: {
          notification: { sound: 'default', channelId: 'sazono_alerts' },
        },
      }),
    );
    const silentCall = sendEachForMulticastMock.mock.calls[1][0];
    expect(silentCall.tokens).toEqual(['fcm-2', 'fcm-3']);
    expect(silentCall.android).toEqual({
      notification: { channelId: 'sazono_silent' },
    });
    expect(silentCall.apns).toBeUndefined();
    expect(staffDeviceTokenDeleteManyMock).toHaveBeenCalledWith({
      where: { id: { in: ['token-3'] } },
    });
  });

  it('sends in chunks of at most 500 tokens', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffDeviceTokenFindManyMock.mockResolvedValue(
      Array.from({ length: 1200 }, (_, index) => ({
        id: `token-${index}`,
        fcmToken: `fcm-${index}`,
        soundEnabled: true,
      })),
    );
    sendEachForMulticastMock.mockImplementation(
      ({ tokens }: { tokens: string[] }) =>
        Promise.resolve({
          responses: tokens.map(() => ({ success: true })),
        }),
    );

    await service.sendToStaffUsers(['staff-1'], {
      title: 'Nueva orden',
      body: 'Hay una nueva orden.',
    });

    const sizes = sendEachForMulticastMock.mock.calls.map(
      ([message]: [{ tokens: string[] }]) => message.tokens.length,
    );

    expect(sizes).toEqual([500, 500, 200]);
  });

  it('keeps cleaning invalid tokens when one chunk fails', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffDeviceTokenFindManyMock.mockResolvedValue(
      Array.from({ length: 501 }, (_, index) => ({
        id: `token-${index}`,
        fcmToken: `fcm-${index}`,
        soundEnabled: true,
      })),
    );
    sendEachForMulticastMock
      .mockRejectedValueOnce(new Error('fcm down'))
      .mockResolvedValueOnce({
        responses: [
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
        ],
      });

    await expect(
      service.sendToStaffUsers(['staff-1'], {
        title: 'Nueva orden',
        body: 'Hay una nueva orden.',
      }),
    ).resolves.toBeUndefined();

    expect(sendEachForMulticastMock).toHaveBeenCalledTimes(2);
    expect(staffDeviceTokenDeleteManyMock).toHaveBeenCalledWith({
      where: { id: { in: ['token-500'] } },
    });
  });

  it('chunks data-only pushes to branch roles too', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-1' },
    ]);
    staffDeviceTokenFindManyMock.mockResolvedValue(
      Array.from({ length: 501 }, (_, index) => ({
        id: `token-${index}`,
        fcmToken: `fcm-${index}`,
      })),
    );
    sendEachForMulticastMock.mockImplementation(
      ({ tokens }: { tokens: string[] }) =>
        Promise.resolve({ responses: tokens.map(() => ({ success: true })) }),
    );

    await service.sendDataToBranchRoles('branch-1', [Role.ADMIN], {
      type: 'PRINT_WAKE',
    });

    expect(sendEachForMulticastMock).toHaveBeenCalledTimes(2);
    expect(sendEachForMulticastMock.mock.calls[0][0].data).toEqual({
      type: 'PRINT_WAKE',
    });
  });

  it('resolves branch roles before notifying', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);

    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-kitchen-1' },
      { staffUserId: 'staff-bar-1' },
    ]);
    staffDeviceTokenFindManyMock.mockResolvedValue([]);

    await service.notifyBranchRoles('branch-1', [Role.KITCHEN, Role.BAR], {
      title: 'Nuevo pedido',
      body: 'Hay un nuevo pedido en el salón.',
    });

    expect(staffUserBranchRoleFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ branchId: 'branch-1' }),
      }),
    );
    expect(staffDeviceTokenFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          staffUserId: { in: ['staff-kitchen-1', 'staff-bar-1'] },
          staffUser: { status: StaffUserStatus.ACTIVE },
        },
      }),
    );
  });

  it('removes the excluded staff users from roles and extras even when they hold the role', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);
    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-sender' },
      { staffUserId: 'staff-other' },
    ]);
    staffDeviceTokenFindManyMock.mockResolvedValue([]);

    await service.notifyBranchRoles(
      'branch-1',
      [Role.WAITER],
      { title: 'Aviso', body: 'Agotado: salmón' },
      ['staff-extra', 'staff-sender'],
      ['staff-sender'],
    );

    expect(staffDeviceTokenFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffUserId: { in: ['staff-other', 'staff-extra'] },
        }),
      }),
    );
  });

  it('skips the device lookup when every recipient is excluded', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);
    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-sender' },
    ]);

    await service.notifyBranchRoles(
      'branch-1',
      [Role.KITCHEN],
      { title: 'Aviso', body: 'Urgente mesa 5' },
      [],
      ['staff-sender'],
    );

    expect(staffDeviceTokenFindManyMock).not.toHaveBeenCalled();
    expect(sendEachForMulticastMock).not.toHaveBeenCalled();
  });

  it('keeps addressing everybody when no exclusion is given', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);
    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-a' },
      { staffUserId: 'staff-b' },
    ]);
    staffDeviceTokenFindManyMock.mockResolvedValue([]);

    await service.notifyBranchRoles(
      'branch-1',
      [Role.WAITER],
      { title: 'Nueva orden', body: 'Hay una nueva orden.' },
      ['staff-c'],
    );

    expect(staffDeviceTokenFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffUserId: { in: ['staff-a', 'staff-b', 'staff-c'] },
        }),
      }),
    );
  });

  it('only addresses ACTIVE staff when resolving roles and device tokens', async () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    service = new PushNotificationService(prisma, firebaseAdminService);
    staffUserBranchRoleFindManyMock.mockResolvedValue([
      { staffUserId: 'staff-kitchen-1' },
    ]);
    staffDeviceTokenFindManyMock.mockResolvedValue([]);

    await service.notifyBranchRoles('branch-1', [Role.KITCHEN], {
      title: 'Nueva orden',
      body: 'Hay una nueva orden.',
    });
    await service.sendDataToBranchRoles('branch-1', [Role.KITCHEN], {
      type: 'refresh',
    });

    for (const call of staffUserBranchRoleFindManyMock.mock.calls) {
      expect(call[0].where.staffUser).toEqual({
        status: StaffUserStatus.ACTIVE,
      });
    }
    expect(staffUserBranchRoleFindManyMock).toHaveBeenCalledTimes(2);
    for (const call of staffDeviceTokenFindManyMock.mock.calls) {
      expect(call[0].where.staffUser).toEqual({
        status: StaffUserStatus.ACTIVE,
      });
    }
    expect(staffDeviceTokenFindManyMock).toHaveBeenCalledTimes(2);
    expect(sendEachForMulticastMock).not.toHaveBeenCalled();
  });

  describe('per-device locale', () => {
    const firebaseAdminService = {
      isEnabled: true,
      messaging: { sendEachForMulticast: sendEachForMulticastMock },
    } as unknown as FirebaseAdminService;
    const render = (locale: 'es' | 'en') => ({
      title: locale === 'en' ? 'Order ready' : 'Pedido listo',
      body: locale === 'en' ? 'Ready.' : 'Listo.',
      data: { type: 'x' },
    });

    beforeEach(() => {
      service = new PushNotificationService(prisma, firebaseAdminService);
      sendEachForMulticastMock.mockImplementation(
        ({ tokens }: { tokens: string[] }) =>
          Promise.resolve({ responses: tokens.map(() => ({ success: true })) }),
      );
    });

    it('sends one multicast per sound and locale group with each text', async () => {
      staffDeviceTokenFindManyMock.mockResolvedValue([
        { id: 't1', fcmToken: 'f1', soundEnabled: true, locale: 'es' },
        { id: 't2', fcmToken: 'f2', soundEnabled: true, locale: 'en' },
        { id: 't3', fcmToken: 'f3', soundEnabled: false, locale: 'es' },
        { id: 't4', fcmToken: 'f4', soundEnabled: false, locale: 'en' },
        { id: 't5', fcmToken: 'f5', soundEnabled: true, locale: 'en' },
      ]);

      await service.sendToStaffUsers(['staff-1'], render);

      expect(sendEachForMulticastMock).toHaveBeenCalledTimes(4);
      const byTokens = new Map(
        sendEachForMulticastMock.mock.calls.map(
          ([message]: [
            {
              tokens: string[];
              notification: { title: string };
              android: unknown;
              data: unknown;
            },
          ]) => [message.tokens.join(','), message],
        ),
      );
      expect(byTokens.get('f1')?.notification).toEqual({
        title: 'Pedido listo',
        body: 'Listo.',
      });
      expect(byTokens.get('f2,f5')?.notification).toEqual({
        title: 'Order ready',
        body: 'Ready.',
      });
      expect(byTokens.get('f3')?.notification.title).toBe('Pedido listo');
      expect(byTokens.get('f4')?.notification.title).toBe('Order ready');
      expect(byTokens.get('f2,f5')?.android).toEqual({
        notification: { sound: 'default', channelId: 'sazono_alerts' },
      });
      expect(byTokens.get('f4')?.android).toEqual({
        notification: { channelId: 'sazono_silent' },
      });
      expect(byTokens.get('f4')?.data).toEqual({ type: 'x' });
    });

    it('sends a static payload unchanged to every locale', async () => {
      staffDeviceTokenFindManyMock.mockResolvedValue([
        { id: 't1', fcmToken: 'f1', soundEnabled: true, locale: 'es' },
        { id: 't2', fcmToken: 'f2', soundEnabled: true, locale: 'en' },
      ]);

      await service.sendToStaffUsers(['staff-1'], {
        title: 'Aviso',
        body: 'Texto fijo',
      });

      expect(sendEachForMulticastMock).toHaveBeenCalledTimes(2);
      for (const [message] of sendEachForMulticastMock.mock.calls) {
        expect(message.notification).toEqual({
          title: 'Aviso',
          body: 'Texto fijo',
        });
      }
    });

    it('treats a missing or unknown locale as Spanish', async () => {
      staffDeviceTokenFindManyMock.mockResolvedValue([
        { id: 't1', fcmToken: 'f1', soundEnabled: true, locale: 'fr' },
        { id: 't2', fcmToken: 'f2', soundEnabled: true, locale: null },
        { id: 't3', fcmToken: 'f3', soundEnabled: true },
      ]);

      await service.sendToStaffUsers(['staff-1'], render);

      expect(sendEachForMulticastMock).toHaveBeenCalledTimes(1);
      expect(sendEachForMulticastMock.mock.calls[0][0].tokens).toEqual([
        'f1',
        'f2',
        'f3',
      ]);
      expect(sendEachForMulticastMock.mock.calls[0][0].notification.title).toBe(
        'Pedido listo',
      );
    });

    it('cleans invalid tokens across every locale group', async () => {
      staffDeviceTokenFindManyMock.mockResolvedValue([
        { id: 't1', fcmToken: 'f1', soundEnabled: true, locale: 'es' },
        { id: 't2', fcmToken: 'f2', soundEnabled: true, locale: 'en' },
      ]);
      sendEachForMulticastMock.mockImplementation(
        ({ tokens }: { tokens: string[] }) =>
          Promise.resolve({
            responses: tokens.map(() => ({
              success: false,
              error: { code: 'messaging/registration-token-not-registered' },
            })),
          }),
      );

      await service.sendToStaffUsers(['staff-1'], render);

      expect(staffDeviceTokenDeleteManyMock).toHaveBeenCalledTimes(1);
      const ids = staffDeviceTokenDeleteManyMock.mock.calls[0][0].where.id.in;
      expect([...ids].sort()).toEqual(['t1', 't2']);
    });

    it('selects the locale column and passes a function through notifyBranchRoles', async () => {
      staffUserBranchRoleFindManyMock.mockResolvedValue([
        { staffUserId: 'staff-1' },
      ]);
      staffDeviceTokenFindManyMock.mockResolvedValue([
        { id: 't2', fcmToken: 'f2', soundEnabled: true, locale: 'en' },
      ]);

      await service.notifyBranchRoles('branch-1', [Role.WAITER], render);

      expect(staffDeviceTokenFindManyMock.mock.calls[0][0].select.locale).toBe(
        true,
      );
      expect(sendEachForMulticastMock.mock.calls[0][0].notification.title).toBe(
        'Order ready',
      );
    });
  });
});
