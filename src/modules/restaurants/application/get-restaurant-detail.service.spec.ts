import { Logger, NotFoundException } from '@nestjs/common';
import { Role, StaffUserStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { LoginAttemptsService } from '../../auth/application/login-attempts.service';
import { GetRestaurantDetailService } from './get-restaurant-detail.service';

describe('GetRestaurantDetailService', () => {
  const findUniqueMock = jest.fn();
  const refreshGroupByMock = jest.fn();
  const resetTokenGroupByMock = jest.fn();
  const outboxFindManyMock = jest.fn();
  const deviceFindManyMock = jest.fn();
  const prisma = {
    restaurant: { findUnique: findUniqueMock },
    authRefreshToken: { groupBy: refreshGroupByMock },
    passwordResetToken: { groupBy: resetTokenGroupByMock },
    emailOutbox: { findMany: outboxFindManyMock },
    staffDeviceToken: { findMany: deviceFindManyMock },
  } as unknown as PrismaService;

  const getUsersByIdsMock = jest.fn();
  const authProvider = {
    getUsersByIds: getUsersByIdsMock,
  } as unknown as AuthProvider;

  const peekMock = jest.fn();
  const loginAttempts = { peek: peekMock } as unknown as LoginAttemptsService;

  const NOW = new Date('2026-12-09T15:00:00.000Z');
  const PLATFORM_ADMIN_ID = 'platform-admin-1';

  const restaurantRow = (
    staffUsers: unknown[],
    branches: Array<{ id: string; status: string }> = [
      { id: 'branch-1', status: 'ACTIVE' },
    ],
  ) => ({
    id: 'restaurant-1',
    name: 'Belifest',
    legalName: null,
    taxId: null,
    contactPhone: '+56912345678',
    businessActivity: null,
    legalAddress: null,
    legalCommune: null,
    legalCity: null,
    economicActivityCode: null,
    slug: 'belifest',
    branchQuota: 2,
    platformFeeBps: 100,
    status: 'ACTIVE',
    currency: 'CLP',
    timezone: 'America/Santiago',
    defaultLanguage: 'es',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    branches: branches.map((branch) => ({
      ...branch,
      name: `Sucursal ${branch.id}`,
      address: null,
    })),
    staffUsers,
  });

  const staffRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'staff-1',
    authUserId: 'auth-1',
    firstName: 'Ana',
    lastName: 'Diaz',
    status: StaffUserStatus.ACTIVE,
    pinHash: null,
    pinLockedUntil: null,
    approvalPinLockedUntil: null,
    branchRoles: [],
    ...overrides,
  });

  const adminOf = (...branchIds: string[]) =>
    branchIds.map((branchId) => ({
      branchId,
      role: Role.ADMIN,
      branch: { id: branchId, name: `Sucursal ${branchId}` },
    }));

  let service: GetRestaurantDetailService;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: NOW });
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    service = new GetRestaurantDetailService(
      prisma,
      authProvider,
      loginAttempts,
    );
    getUsersByIdsMock.mockResolvedValue([]);
    refreshGroupByMock.mockResolvedValue([]);
    resetTokenGroupByMock.mockResolvedValue([]);
    outboxFindManyMock.mockResolvedValue([]);
    deviceFindManyMock.mockResolvedValue([]);
    peekMock.mockResolvedValue(0);
  });

  afterEach(() => {
    jest.useRealTimers();
    logSpy.mockRestore();
  });

  it('throws NotFoundException when the restaurant does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute('restaurant-x', PLATFORM_ADMIN_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(getUsersByIdsMock).not.toHaveBeenCalled();
    expect(refreshGroupByMock).not.toHaveBeenCalled();
    expect(outboxFindManyMock).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('returns the contact phone, or null when the restaurant has none', async () => {
    findUniqueMock.mockResolvedValue(restaurantRow([]));

    expect(
      (await service.execute('restaurant-1', PLATFORM_ADMIN_ID)).contactPhone,
    ).toBe('+56912345678');

    findUniqueMock.mockResolvedValue({
      ...restaurantRow([]),
      contactPhone: null,
    });

    expect(
      (await service.execute('restaurant-1', PLATFORM_ADMIN_ID)).contactPhone,
    ).toBeNull();
  });

  it('resolves every staff email with a single batched lookup', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'restaurant-1',
      name: 'Belifest',
      legalName: null,
      taxId: null,
      businessActivity: null,
      legalAddress: null,
      legalCommune: null,
      legalCity: null,
      economicActivityCode: null,
      slug: 'belifest',
      branchQuota: 1,
      status: 'ACTIVE',
      currency: 'CLP',
      timezone: 'America/Santiago',
      defaultLanguage: 'es',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      branches: [],
      staffUsers: [
        {
          id: 'staff-1',
          authUserId: 'auth-1',
          firstName: 'Ana',
          lastName: 'Diaz',
          status: StaffUserStatus.ACTIVE,
          branchRoles: [
            {
              branchId: 'branch-1',
              role: Role.ADMIN,
              branch: { id: 'branch-1', name: 'Providencia' },
            },
          ],
        },
        {
          id: 'staff-2',
          authUserId: 'auth-2',
          firstName: 'Bruno',
          lastName: 'Perez',
          status: StaffUserStatus.ACTIVE,
          branchRoles: [],
        },
      ],
    });
    getUsersByIdsMock.mockResolvedValue([
      { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
    ]);

    const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

    expect(getUsersByIdsMock).toHaveBeenCalledTimes(1);
    expect(getUsersByIdsMock).toHaveBeenCalledWith(['auth-1', 'auth-2']);
    expect(result.staff.map((staff) => staff.email)).toEqual([
      'ana@sazonodemo.cl',
      null,
    ]);
  });

  it('returns the platform fee and the number of existing branches, inactive ones included', async () => {
    findUniqueMock.mockResolvedValue({
      id: 'restaurant-1',
      name: 'Belifest',
      slug: 'belifest',
      branchQuota: 3,
      platformFeeBps: 150,
      status: 'ACTIVE',
      currency: 'CLP',
      timezone: 'America/Santiago',
      defaultLanguage: 'es',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      branches: [
        {
          id: 'branch-1',
          name: 'Providencia',
          address: null,
          status: 'ACTIVE',
        },
        { id: 'branch-2', name: 'Vitacura', address: null, status: 'INACTIVE' },
      ],
      staffUsers: [],
    });
    getUsersByIdsMock.mockResolvedValue([]);

    const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

    expect(result.platformFeeBps).toBe(150);
    expect(result.branchCount).toBe(2);
    expect(result.branchQuota).toBe(3);
  });

  describe('access diagnostics', () => {
    it('marks the person who administers every active branch as the restaurant owner', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow(
          [
            staffRow({
              id: 'staff-owner',
              branchRoles: adminOf('branch-1', 'branch-2'),
            }),
            staffRow({
              id: 'staff-partial',
              authUserId: 'auth-2',
              branchRoles: adminOf('branch-1'),
            }),
            staffRow({
              id: 'staff-waiter',
              authUserId: 'auth-3',
              branchRoles: [
                {
                  branchId: 'branch-1',
                  role: Role.WAITER,
                  branch: { id: 'branch-1', name: 'Sucursal branch-1' },
                },
              ],
            }),
            staffRow({ id: 'staff-empty', authUserId: 'auth-4' }),
          ],
          [
            { id: 'branch-1', status: 'ACTIVE' },
            { id: 'branch-2', status: 'ACTIVE' },
          ],
        ),
      );

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(
        result.staff.map((staff) => [
          staff.staffUserId,
          staff.isRestaurantOwner,
        ]),
      ).toEqual([
        ['staff-owner', true],
        ['staff-partial', false],
        ['staff-waiter', false],
        ['staff-empty', false],
      ]);
    });

    it('does not need an inactive branch to be administered to be the owner', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow(
          [
            staffRow({ id: 'staff-owner', branchRoles: adminOf('branch-1') }),
            staffRow({
              id: 'staff-old',
              authUserId: 'auth-2',
              branchRoles: adminOf('branch-2'),
            }),
          ],
          [
            { id: 'branch-1', status: 'ACTIVE' },
            { id: 'branch-2', status: 'INACTIVE' },
          ],
        ),
      );

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(result.staff.map((staff) => staff.isRestaurantOwner)).toEqual([
        true,
        false,
      ]);
    });

    it('reports whether the person has a PIN and only locks that are still in the future', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({
            id: 'staff-locked',
            pinHash: 'hash',
            pinLockedUntil: new Date('2026-12-09T15:10:00.000Z'),
            approvalPinLockedUntil: new Date('2026-12-09T15:20:00.000Z'),
          }),
          staffRow({
            id: 'staff-expired',
            authUserId: 'auth-2',
            pinHash: 'hash',
            pinLockedUntil: new Date('2026-12-09T14:59:59.000Z'),
            approvalPinLockedUntil: new Date('2026-12-09T15:00:00.000Z'),
          }),
          staffRow({ id: 'staff-nopin', authUserId: 'auth-3' }),
        ]),
      );

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(
        result.staff.map((staff) => [
          staff.hasPin,
          staff.pinLockedUntil,
          staff.approvalPinLockedUntil,
        ]),
      ).toEqual([
        [true, '2026-12-09T15:10:00.000Z', '2026-12-09T15:20:00.000Z'],
        [true, null, null],
        [false, null, null],
      ]);
      expect(JSON.stringify(result)).not.toContain('hash');
    });

    it('reads the email login lock without reserving anything and only for people with an email', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({ id: 'staff-locked' }),
          staffRow({ id: 'staff-ok', authUserId: 'auth-2' }),
          staffRow({ id: 'staff-noemail', authUserId: 'auth-3' }),
        ]),
      );
      getUsersByIdsMock.mockResolvedValue([
        { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
        { authUserId: 'auth-2', email: 'bruno@sazonodemo.cl' },
      ]);
      peekMock.mockImplementation((email: string) =>
        Promise.resolve(email === 'ana@sazonodemo.cl' ? 840 : 0),
      );

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(peekMock).toHaveBeenCalledTimes(2);
      expect(peekMock).toHaveBeenCalledWith('ana@sazonodemo.cl');
      expect(peekMock).toHaveBeenCalledWith('bruno@sazonodemo.cl');
      expect(
        result.staff.map((staff) => staff.emailLoginLockedSeconds),
      ).toEqual([840, 0, 0]);
    });

    it('takes the last access of each person from one grouped read of the staff sessions', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({ id: 'staff-1' }),
          staffRow({ id: 'staff-2', authUserId: 'auth-2' }),
        ]),
      );
      refreshGroupByMock.mockResolvedValue([
        {
          profileId: 'staff-2',
          _max: { issuedAt: new Date('2026-12-08T10:00:00.000Z') },
        },
      ]);

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(refreshGroupByMock).toHaveBeenCalledTimes(1);
      expect(refreshGroupByMock).toHaveBeenCalledWith({
        by: ['profileId'],
        where: {
          profileType: 'staff',
          profileId: { in: ['staff-1', 'staff-2'] },
        },
        _max: { issuedAt: true },
      });
      expect(result.staff.map((staff) => staff.lastActiveAt)).toEqual([
        null,
        '2026-12-08T10:00:00.000Z',
      ]);
    });

    it('reads the latest password reset email of the last 24 hours with an explicit select that never includes the payload, the provider error or the token', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({ id: 'staff-1' }),
          staffRow({ id: 'staff-2', authUserId: 'auth-2' }),
        ]),
      );
      getUsersByIdsMock.mockResolvedValue([
        { authUserId: 'auth-1', email: 'Ana@sazonodemo.cl' },
        { authUserId: 'auth-2', email: 'bruno@sazonodemo.cl' },
      ]);
      outboxFindManyMock.mockResolvedValue([
        {
          toAddress: 'ana@sazonodemo.cl',
          status: 'FAILED',
          attempts: 3,
          createdAt: new Date('2026-12-09T14:30:00.000Z'),
          sentAt: null,
        },
        {
          toAddress: 'ana@sazonodemo.cl',
          status: 'SENT',
          attempts: 1,
          createdAt: new Date('2026-12-09T09:00:00.000Z'),
          sentAt: new Date('2026-12-09T09:00:05.000Z'),
        },
      ]);

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(outboxFindManyMock).toHaveBeenCalledTimes(1);
      expect(outboxFindManyMock).toHaveBeenCalledWith({
        where: {
          template: 'PASSWORD_RESET',
          toAddress: { in: ['Ana@sazonodemo.cl', 'bruno@sazonodemo.cl'] },
          createdAt: { gte: new Date('2026-12-08T15:00:00.000Z') },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          toAddress: true,
          status: true,
          attempts: true,
          createdAt: true,
          sentAt: true,
        },
      });
      expect(result.staff.map((staff) => staff.lastResetEmail)).toEqual([
        {
          status: 'FAILED',
          attempts: 3,
          createdAt: '2026-12-09T14:30:00.000Z',
          sentAt: null,
        },
        null,
      ]);
      expect(JSON.stringify(result)).not.toMatch(/payload|lastError|resetUrl/);
    });

    it('does not query the outbox when nobody has an email', async () => {
      findUniqueMock.mockResolvedValue(restaurantRow([staffRow()]));

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(outboxFindManyMock).not.toHaveBeenCalled();
      expect(result.staff[0].lastResetEmail).toBeNull();
    });

    it('counts the reset requests of the last hour per person with a grouped count that cannot read the token hash', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({ id: 'staff-1' }),
          staffRow({ id: 'staff-2', authUserId: 'auth-2' }),
        ]),
      );
      resetTokenGroupByMock.mockResolvedValue([
        { authUserId: 'auth-2', _count: { _all: 3 } },
      ]);

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(resetTokenGroupByMock).toHaveBeenCalledWith({
        by: ['authUserId'],
        where: {
          authUserId: { in: ['auth-1', 'auth-2'] },
          createdAt: { gte: new Date('2026-12-09T14:00:00.000Z') },
        },
        _count: { _all: true },
      });
      expect(result.staff.map((staff) => staff.resetRequestsLastHour)).toEqual([
        0, 3,
      ]);
    });

    it('lists the push devices of each person newest first without the push token', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([
          staffRow({ id: 'staff-1' }),
          staffRow({ id: 'staff-2', authUserId: 'auth-2' }),
        ]),
      );
      deviceFindManyMock.mockResolvedValue([
        {
          staffUserId: 'staff-1',
          platform: 'android',
          soundEnabled: true,
          lastSeenAt: new Date('2026-12-09T14:00:00.000Z'),
        },
        {
          staffUserId: 'staff-1',
          platform: 'ios',
          soundEnabled: false,
          lastSeenAt: new Date('2026-12-01T14:00:00.000Z'),
        },
      ]);

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(deviceFindManyMock).toHaveBeenCalledTimes(1);
      expect(deviceFindManyMock).toHaveBeenCalledWith({
        where: { staffUserId: { in: ['staff-1', 'staff-2'] } },
        orderBy: { lastSeenAt: 'desc' },
        select: {
          staffUserId: true,
          platform: true,
          soundEnabled: true,
          lastSeenAt: true,
        },
      });
      expect(result.staff.map((staff) => staff.pushDevices)).toEqual([
        [
          {
            platform: 'android',
            soundEnabled: true,
            lastSeenAt: '2026-12-09T14:00:00.000Z',
          },
          {
            platform: 'ios',
            soundEnabled: false,
            lastSeenAt: '2026-12-01T14:00:00.000Z',
          },
        ],
        [],
      ]);
      expect(JSON.stringify(result)).not.toContain('fcmToken');
    });

    it('skips the per-person reads for a restaurant without staff', async () => {
      findUniqueMock.mockResolvedValue(restaurantRow([]));

      const result = await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(result.staff).toEqual([]);
      expect(outboxFindManyMock).not.toHaveBeenCalled();
      expect(peekMock).not.toHaveBeenCalled();
    });
  });

  describe('access trail', () => {
    it('leaves one structured info line with the platform admin, the restaurant and the route and nothing personal', async () => {
      findUniqueMock.mockResolvedValue(
        restaurantRow([staffRow({ pinHash: 'secret-hash' })]),
      );
      getUsersByIdsMock.mockResolvedValue([
        { authUserId: 'auth-1', email: 'ana@sazonodemo.cl' },
      ]);

      await service.execute('restaurant-1', PLATFORM_ADMIN_ID);

      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith({
        event: 'platform.restaurant.read',
        platformAdminId: PLATFORM_ADMIN_ID,
        restaurantId: 'restaurant-1',
        route: 'GET /restaurants/:restaurantId',
      });

      const line = JSON.stringify(logSpy.mock.calls);

      expect(line).not.toContain('ana@sazonodemo.cl');
      expect(line).not.toContain('Ana');
      expect(line).not.toContain('secret-hash');
      expect(line).not.toContain('56912345678');
      expect(line).not.toContain('contactPhone');
    });
  });
});
