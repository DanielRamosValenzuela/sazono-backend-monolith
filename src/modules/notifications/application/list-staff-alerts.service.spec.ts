import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListStaffAlertsService } from './list-staff-alerts.service';
import type { StaffAlertsAvailabilityService } from './staff-alerts-availability.service';

describe('ListStaffAlertsService', () => {
  const ensureAccessMock = jest.fn();
  const findManyMock = jest.fn();
  const ensureAvailableMock = jest.fn();
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  } as JwtPayload;
  const now = new Date('2026-12-05T15:00:00.000Z');
  let service: ListStaffAlertsService;

  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'alert-1',
    branchId: 'branch-1',
    createdByStaffUserId: 'staff-2',
    createdByRole: Role.KITCHEN,
    targetRoles: ['WAITER', 'CASHIER'],
    message: 'Agotado: salmón',
    createdAt: new Date('2026-12-05T14:00:00.000Z'),
    createdBy: { firstName: 'Luis', lastName: 'Soto' },
    ...overrides,
  });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(now);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER, Role.BAR],
    });
    ensureAvailableMock.mockResolvedValue(undefined);
    findManyMock.mockResolvedValue([]);
    service = new ListStaffAlertsService(
      { staffAlert: { findMany: findManyMock } } as unknown as PrismaService,
      { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
      {
        ensureAvailable: ensureAvailableMock,
      } as unknown as StaffAlertsAvailabilityService,
    );
  });

  afterEach(() => jest.useRealTimers());

  it('runs one joined query filtered by branch, 24 hours, own alerts or any held role', async () => {
    await service.execute(authUser, { branchId: 'branch-1' });

    expect(ensureAccessMock).toHaveBeenCalledWith(
      authUser,
      'branch-1',
      expect.arrayContaining([
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.CASHIER,
        Role.WAITER,
        Role.KITCHEN,
        Role.BAR,
      ]),
    );
    expect(findManyMock).toHaveBeenCalledTimes(1);
    expect(findManyMock).toHaveBeenCalledWith({
      relationLoadStrategy: 'join',
      where: {
        branchId: 'branch-1',
        createdAt: { gte: new Date('2026-12-04T15:00:00.000Z') },
        OR: [
          { createdByStaffUserId: 'staff-1' },
          { targetRoles: { hasSome: [Role.WAITER, Role.BAR] } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { createdBy: { select: { firstName: true, lastName: true } } },
    });
  });

  it('maps rows to the contract with sender name, role and mine', async () => {
    findManyMock.mockResolvedValue([
      row(),
      row({
        id: 'alert-2',
        createdByStaffUserId: 'staff-1',
        createdByRole: Role.WAITER,
        createdBy: { firstName: 'Ana', lastName: 'Pérez' },
        targetRoles: ['KITCHEN'],
      }),
    ]);

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).resolves.toEqual([
      {
        alertId: 'alert-1',
        branchId: 'branch-1',
        message: 'Agotado: salmón',
        targetRoles: ['WAITER', 'CASHIER'],
        createdAt: '2026-12-05T14:00:00.000Z',
        sender: {
          staffUserId: 'staff-2',
          name: 'Luis Soto',
          role: Role.KITCHEN,
        },
        mine: false,
      },
      {
        alertId: 'alert-2',
        branchId: 'branch-1',
        message: 'Agotado: salmón',
        targetRoles: ['KITCHEN'],
        createdAt: '2026-12-05T14:00:00.000Z',
        sender: {
          staffUserId: 'staff-1',
          name: 'Ana Pérez',
          role: Role.WAITER,
        },
        mine: true,
      },
    ]);
  });

  it('propagates a 403 without reading alerts', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findManyMock).not.toHaveBeenCalled();
  });

  it('answers 503 without reading alerts when the table is missing', async () => {
    ensureAvailableMock.mockRejectedValue(new ServiceUnavailableException());

    await expect(
      service.execute(authUser, { branchId: 'branch-1' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(findManyMock).not.toHaveBeenCalled();
  });
});
