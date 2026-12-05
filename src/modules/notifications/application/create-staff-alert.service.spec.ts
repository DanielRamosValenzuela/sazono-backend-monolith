import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CreateStaffAlertService } from './create-staff-alert.service';
import type { StaffAlertsAvailabilityService } from './staff-alerts-availability.service';

describe('CreateStaffAlertService', () => {
  const ensureAccessMock = jest.fn();
  const staffUserFindUniqueMock = jest.fn();
  const staffAlertCreateMock = jest.fn();
  const ensureAvailableMock = jest.fn();
  const emitMock = jest.fn();
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  } as JwtPayload;
  const createdAt = new Date('2026-12-05T15:00:00.000Z');
  let service: CreateStaffAlertService;

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-ctx',
      roles: [Role.KITCHEN, Role.BAR],
    });
    staffUserFindUniqueMock.mockResolvedValue({
      firstName: 'Ana',
      lastName: 'Pérez',
    });
    ensureAvailableMock.mockResolvedValue(undefined);
    staffAlertCreateMock.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'alert-1', createdAt, ...data }),
    );
    service = new CreateStaffAlertService(
      {
        staffUser: { findUnique: staffUserFindUniqueMock },
        staffAlert: { create: staffAlertCreateMock },
      } as unknown as PrismaService,
      { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
      {
        ensureAvailable: ensureAvailableMock,
      } as unknown as StaffAlertsAvailabilityService,
      { emit: emitMock } as unknown as EventEmitter2,
    );
  });

  const dto = {
    branchId: 'branch-body',
    message: 'Agotado: salmón',
    targetRoles: [Role.WAITER, Role.CASHIER],
  };

  it('checks access on the body branch for the six roles and reads the sender name only', async () => {
    await service.execute(authUser, dto);

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-body', [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
      Role.WAITER,
      Role.KITCHEN,
      Role.BAR,
    ]);
    expect(staffUserFindUniqueMock).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      select: { firstName: true, lastName: true },
    });
  });

  it('stores sender, branch and role from the server context, never from the body', async () => {
    await service.execute(authUser, dto);

    expect(staffAlertCreateMock).toHaveBeenCalledTimes(1);
    expect(staffAlertCreateMock).toHaveBeenCalledWith({
      data: {
        branchId: 'branch-ctx',
        createdByStaffUserId: 'staff-1',
        createdByRole: Role.KITCHEN,
        targetRoles: [Role.WAITER, Role.CASHIER],
        message: 'Agotado: salmón',
      },
    });
  });

  it('uses the highest role of the sender and falls back to the first one', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-ctx',
      roles: [Role.BAR, Role.CASHIER],
    });

    const result = await service.execute(authUser, dto);

    expect(result.sender.role).toBe(Role.CASHIER);
    expect(staffAlertCreateMock.mock.calls[0][0].data.createdByRole).toBe(
      Role.CASHIER,
    );
  });

  it('creates without include so the insert is a single statement', async () => {
    await service.execute(authUser, dto);

    expect(staffAlertCreateMock.mock.calls[0][0]).not.toHaveProperty('include');
    expect(staffAlertCreateMock.mock.calls[0][0]).not.toHaveProperty('select');
  });

  it('emits staff-alert.created once, after the insert, with the sender name', async () => {
    await service.execute(authUser, dto);

    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock).toHaveBeenCalledWith('staff-alert.created', {
      alertId: 'alert-1',
      branchId: 'branch-ctx',
      targetRoles: [Role.WAITER, Role.CASHIER],
      senderStaffUserId: 'staff-1',
      senderName: 'Ana Pérez',
      senderRole: Role.KITCHEN,
      message: 'Agotado: salmón',
    });
    expect(staffAlertCreateMock.mock.invocationCallOrder[0]).toBeLessThan(
      emitMock.mock.invocationCallOrder[0],
    );
  });

  it('answers the contract shape with mine true', async () => {
    await expect(service.execute(authUser, dto)).resolves.toEqual({
      alertId: 'alert-1',
      branchId: 'branch-ctx',
      message: 'Agotado: salmón',
      targetRoles: [Role.WAITER, Role.CASHIER],
      createdAt: '2026-12-05T15:00:00.000Z',
      sender: { staffUserId: 'staff-1', name: 'Ana Pérez', role: Role.KITCHEN },
      mine: true,
    });
  });

  it('propagates a 403 and creates nothing', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(staffAlertCreateMock).not.toHaveBeenCalled();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('answers 503 and creates nothing when the table is not there yet', async () => {
    ensureAvailableMock.mockRejectedValue(new ServiceUnavailableException());

    await expect(service.execute(authUser, dto)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(staffAlertCreateMock).not.toHaveBeenCalled();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('does not emit when the insert fails', async () => {
    staffAlertCreateMock.mockRejectedValue(new Error('db down'));

    await expect(service.execute(authUser, dto)).rejects.toThrow('db down');
    expect(emitMock).not.toHaveBeenCalled();
  });
});
