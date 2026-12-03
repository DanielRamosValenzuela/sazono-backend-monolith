import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { ReportsPrismaRepository } from '../infrastructure/reports.prisma.repository';
import { ReportScopeService } from './report-scope.service';

describe('ReportScopeService', () => {
  let currentRoles: Role[] = [];
  const branchAccessService = {
    ensureAccess: jest.fn(
      (_authUser: unknown, _branchId: string, allowed: Role[]) => {
        if (!currentRoles.some((role) => allowed.includes(role))) {
          return Promise.reject(new ForbiddenException());
        }

        return Promise.resolve({
          staffUserId: 'staff-1',
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          roles: currentRoles,
        });
      },
    ),
  } as unknown as BranchAccessService;
  const findBranchClockMock = jest.fn();
  const service = new ReportScopeService(branchAccessService, {
    findBranchClock: findBranchClockMock,
  } as unknown as ReportsPrismaRepository);
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const html = { forCsv: false };

  function mockRoles(...roles: Role[]) {
    currentRoles = roles;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    findBranchClockMock.mockResolvedValue({
      timeZone: 'America/Santiago',
      businessDayStartHour: 0,
    });
    mockRoles(Role.ADMIN);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([Role.WAITER, Role.KITCHEN, Role.BAR])(
    'rejects the %s role with 403',
    async (role) => {
      mockRoles(role);

      await expect(
        service.resolve(
          authUser,
          'branch-1',
          { from: '2026-11-01', to: '2026-11-02' },
          html,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it.each([Role.ADMIN, Role.SUPERVISOR])(
    'lets %s read any cashier and the requested range',
    async (role) => {
      mockRoles(role);

      const scope = await service.resolve(
        authUser,
        'branch-1',
        {
          from: '2026-11-01',
          to: '2026-11-03',
          cashierId: 'cashier-9',
          method: 'CASH,SIN_CLASIFICAR',
        },
        html,
      );

      expect(scope).toMatchObject({
        from: '2026-11-01',
        to: '2026-11-03',
        cashierId: 'cashier-9',
        methods: ['CASH', 'SIN_CLASIFICAR'],
        cashierScoped: false,
      });
    },
  );

  it('forces a CASHIER to their own id and to today, ignoring the query', async () => {
    mockRoles(Role.CASHIER);
    jest.useFakeTimers().setSystemTime(new Date('2026-07-16T03:30:00.000Z'));

    const scope = await service.resolve(
      authUser,
      'branch-1',
      { from: '2020-01-01', to: '2026-12-31', cashierId: 'someone-else' },
      html,
    );

    expect(scope).toMatchObject({
      from: '2026-07-15',
      to: '2026-07-15',
      cashierId: 'staff-1',
      cashierScoped: true,
    });
    expect(scope.start.toISOString()).toBe('2026-07-15T04:00:00.000Z');
    expect(scope.end.toISOString()).toBe('2026-07-16T04:00:00.000Z');
  });

  it('defaults to today in the branch timezone only when asked and no range is given', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-07-16T03:30:00.000Z'));

    const scope = await service.resolve(
      authUser,
      'branch-1',
      {},
      { forCsv: false, defaultToToday: true },
    );

    expect(scope).toMatchObject({ from: '2026-07-15', to: '2026-07-15' });
    expect(scope.start.toISOString()).toBe('2026-07-15T04:00:00.000Z');
    await expect(
      service.resolve(authUser, 'branch-1', {}, html),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.resolve(
        authUser,
        'branch-1',
        { from: '2026-07-15' },
        { forCsv: false, defaultToToday: true },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('treats a user with CASHIER and ADMIN roles as full access', async () => {
    mockRoles(Role.CASHIER, Role.ADMIN);

    const scope = await service.resolve(
      authUser,
      'branch-1',
      { from: '2026-11-01', to: '2026-11-01' },
      html,
    );

    expect(scope.cashierScoped).toBe(false);
    expect(scope.cashierId).toBeNull();
  });

  it('builds a half-open range in the restaurant timezone so 23:30 Santiago of the last day is included', async () => {
    const scope = await service.resolve(
      authUser,
      'branch-1',
      { from: '2026-07-14', to: '2026-07-15' },
      html,
    );
    const lateSale = new Date('2026-07-16T03:30:00.000Z');
    const nextDayFirstSale = new Date('2026-07-16T04:00:00.000Z');

    expect(scope.start.toISOString()).toBe('2026-07-14T04:00:00.000Z');
    expect(scope.end.toISOString()).toBe('2026-07-16T04:00:00.000Z');
    expect(lateSale >= scope.start && lateSale < scope.end).toBe(true);
    expect(nextDayFirstSale < scope.end).toBe(false);
  });

  it('uses the summer offset (UTC-3) for dates in daylight saving time', async () => {
    const scope = await service.resolve(
      authUser,
      'branch-1',
      { from: '2026-01-10', to: '2026-01-10' },
      html,
    );

    expect(scope.start.toISOString()).toBe('2026-01-10T03:00:00.000Z');
    expect(scope.end.toISOString()).toBe('2026-01-11T03:00:00.000Z');
  });

  describe('business day', () => {
    beforeEach(() => {
      findBranchClockMock.mockResolvedValue({
        timeZone: 'America/Santiago',
        businessDayStartHour: 4,
      });
    });

    it('opens the range at the start hour and closes it at the same hour of the next day', async () => {
      const scope = await service.resolve(
        authUser,
        'branch-1',
        { from: '2026-12-01', to: '2026-12-01' },
        html,
      );

      expect(scope.businessDayStartHour).toBe(4);
      expect(scope.start.toISOString()).toBe('2026-12-01T07:00:00.000Z');
      expect(scope.end.toISOString()).toBe('2026-12-02T07:00:00.000Z');
      expect(new Date('2026-12-02T04:30:00.000Z') < scope.end).toBe(true);
      expect(new Date('2026-12-02T07:00:00.000Z') < scope.end).toBe(false);
    });

    it('keeps the cashier on the running shift at 00:30', async () => {
      mockRoles(Role.CASHIER);
      jest.useFakeTimers().setSystemTime(new Date('2026-12-02T03:30:00.000Z'));

      const scope = await service.resolve(authUser, 'branch-1', {}, html);

      expect(scope).toMatchObject({ from: '2026-12-01', to: '2026-12-01' });
      expect(scope.start.toISOString()).toBe('2026-12-01T07:00:00.000Z');
      expect(scope.end.toISOString()).toBe('2026-12-02T07:00:00.000Z');
    });

    it('moves the Z default date and the access window to the new day only after the start hour', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-02T06:59:00.000Z'));
      const before = await service.resolve(
        authUser,
        'branch-1',
        {},
        { forCsv: false, defaultToToday: true },
      );
      const accessBefore = await service.resolveAccess(authUser, 'branch-1');

      jest.setSystemTime(new Date('2026-12-02T07:00:00.000Z'));
      const after = await service.resolve(
        authUser,
        'branch-1',
        {},
        { forCsv: false, defaultToToday: true },
      );

      expect(before.from).toBe('2026-12-01');
      expect(after.from).toBe('2026-12-02');
      expect(accessBefore.businessDayStartHour).toBe(4);
      expect(accessBefore.todayStart.toISOString()).toBe(
        '2026-12-01T07:00:00.000Z',
      );
      expect(accessBefore.todayEnd.toISOString()).toBe(
        '2026-12-02T07:00:00.000Z',
      );
    });

    it('uses calendar days again when the hour is set to 0', async () => {
      findBranchClockMock.mockResolvedValue({
        timeZone: 'America/Santiago',
        businessDayStartHour: 0,
      });

      const scope = await service.resolve(
        authUser,
        'branch-1',
        { from: '2026-12-01', to: '2026-12-01' },
        html,
      );

      expect(scope.start.toISOString()).toBe('2026-12-01T03:00:00.000Z');
      expect(scope.end.toISOString()).toBe('2026-12-02T03:00:00.000Z');
    });
  });

  it.each([
    { label: 'missing from and to', query: {} },
    { label: 'missing to', query: { from: '2026-11-01' } },
    { label: 'invalid month', query: { from: '2026-13-01', to: '2026-13-02' } },
    {
      label: 'impossible day',
      query: { from: '2026-02-30', to: '2026-03-01' },
    },
    { label: 'from after to', query: { from: '2026-11-05', to: '2026-11-01' } },
    { label: '367 days', query: { from: '2025-01-01', to: '2026-01-02' } },
  ])('rejects a range with $label', async ({ query }) => {
    await expect(
      service.resolve(authUser, 'branch-1', query, html),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts exactly 366 days for JSON', async () => {
    await expect(
      service.resolve(
        authUser,
        'branch-1',
        { from: '2024-01-01', to: '2024-12-31' },
        html,
      ),
    ).resolves.toBeDefined();
  });

  it('accepts exactly 92 days for CSV and rejects 93', async () => {
    await expect(
      service.resolve(
        authUser,
        'branch-1',
        { from: '2026-01-01', to: '2026-04-02' },
        { forCsv: true },
      ),
    ).resolves.toBeDefined();
    await expect(
      service.resolve(
        authUser,
        'branch-1',
        { from: '2026-01-01', to: '2026-04-03' },
        { forCsv: true },
      ),
    ).rejects.toThrow('92');
  });

  describe('fullAccessOnly (hierarchy report)', () => {
    const strict = { forCsv: false, fullAccessOnly: true };

    it.each([Role.CASHIER, Role.WAITER, Role.KITCHEN, Role.BAR])(
      'rejects the %s role with 403',
      async (role) => {
        mockRoles(role);

        await expect(
          service.resolve(
            authUser,
            'branch-1',
            { from: '2026-11-01', to: '2026-11-02' },
            strict,
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
      },
    );

    it.each([Role.ADMIN, Role.SUPERVISOR])(
      'lets %s read the requested range without cashier scoping',
      async (role) => {
        mockRoles(role);

        const scope = await service.resolve(
          authUser,
          'branch-1',
          { from: '2026-11-01', to: '2026-11-03' },
          strict,
        );

        expect(scope).toMatchObject({
          from: '2026-11-01',
          to: '2026-11-03',
          cashierId: null,
          methods: [],
          cashierScoped: false,
        });
      },
    );

    it('requires from and to, with the same limits as the other reports', async () => {
      await expect(
        service.resolve(authUser, 'branch-1', {}, strict),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.resolve(
          authUser,
          'branch-1',
          { from: '2025-01-01', to: '2026-01-02' },
          strict,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.resolve(
          authUser,
          'branch-1',
          { from: '2026-01-01', to: '2026-04-03' },
          { forCsv: true, fullAccessOnly: true },
        ),
      ).rejects.toThrow('92');
    });
  });

  it('rejects unknown payment methods', async () => {
    await expect(
      service.resolve(
        authUser,
        'branch-1',
        { from: '2026-11-01', to: '2026-11-01', method: 'CASH,BITCOIN' },
        html,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
