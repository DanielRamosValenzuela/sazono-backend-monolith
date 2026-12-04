import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  Prisma,
  Role,
  StaffUserStatus,
  TableSessionOpenedBySource,
  TableSessionStatus,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { AssignTableSessionService } from './assign-table-session.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';

describe('AssignTableSessionService', () => {
  const findUniqueSessionMock = jest.fn();
  const branchSettingsFindUniqueMock = jest.fn();
  const staffUserBranchRoleFindFirstMock = jest.fn();
  const updateSessionMock = jest.fn();
  const auditRecordMock = jest.fn();
  const transactionMock = jest.fn();
  const prisma = {
    tableSession: {
      findUnique: findUniqueSessionMock,
      update: updateSessionMock,
    },
    branchSettings: {
      findUnique: branchSettingsFindUniqueMock,
    },
    staffUserBranchRole: {
      findFirst: staffUserBranchRoleFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const auditService = {
    record: auditRecordMock,
  } as unknown as AuditService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  let service: AssignTableSessionService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const existingSession = {
    id: 'session-1',
    tableId: 'table-1',
    branchId: 'branch-1',
    status: TableSessionStatus.OPEN,
    openedBySource: TableSessionOpenedBySource.WAITER,
    openedAt: new Date('2026-07-21T12:00:00.000Z'),
    closeReason: null,
    closedAt: null,
    assignedStaffUserId: null as string | null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    findUniqueSessionMock.mockResolvedValue(existingSession);
    branchSettingsFindUniqueMock.mockResolvedValue({
      tableAssignmentEnabled: true,
    });
    updateSessionMock.mockResolvedValue({
      ...existingSession,
      assignedStaffUserId: 'staff-1',
    });
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({ tableSession: { update: updateSessionMock } }),
    );
    service = new AssignTableSessionService(
      prisma,
      branchAccessService,
      auditService,
    );
  });

  describe('taking over a table assigned to someone else', () => {
    const waiterContext = {
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER],
    };

    it('refuses a waiter taking a table that another active waiter attends', async () => {
      ensureAccessMock.mockResolvedValue(waiterContext);
      staffUserBranchRoleFindFirstMock.mockResolvedValue({
        staffUserId: 'staff-9',
      });
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-9',
      });

      const error = await service
        .execute(authUser, 'session-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'TABLE_ASSIGNED_TO_OTHER_STAFF',
        assignedStaffUserId: 'staff-9',
      });
      expect(updateSessionMock).not.toHaveBeenCalled();
      expect(auditRecordMock).not.toHaveBeenCalled();
    });

    it('refuses a cashier too, since only admins and supervisors reassign', async () => {
      ensureAccessMock.mockResolvedValue({
        ...waiterContext,
        roles: [Role.CASHIER],
      });
      staffUserBranchRoleFindFirstMock.mockResolvedValue({
        staffUserId: 'staff-9',
      });
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-9',
      });

      await expect(
        service.execute(authUser, 'session-1', {}),
      ).rejects.toMatchObject({
        response: { code: 'TABLE_ASSIGNED_TO_OTHER_STAFF' },
      });
    });

    it('lets a waiter take a table whose holder is no longer an active floor member and records who lost it', async () => {
      ensureAccessMock.mockResolvedValue(waiterContext);
      staffUserBranchRoleFindFirstMock.mockResolvedValue(null);
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-9',
      });

      const result = await service.execute(authUser, 'session-1', {});

      expect(result.assignedStaffUserId).toBe('staff-1');
      expect(auditRecordMock).toHaveBeenCalledTimes(1);
      expect(auditRecordMock).toHaveBeenCalledWith(
        { tableSession: { update: updateSessionMock } },
        {
          restaurantId: 'restaurant-1',
          branchId: 'branch-1',
          actorStaffUserId: 'staff-1',
          actorRole: Role.WAITER,
          action: 'TABLE_SESSION_REASSIGNED',
          entityType: 'TableSession',
          entityId: 'session-1',
          before: { assignedStaffUserId: 'staff-9' },
          after: { assignedStaffUserId: 'staff-1' },
        },
      );
    });

    it('lets a supervisor and an admin take the table explicitly', async () => {
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-9',
      });

      for (const role of [Role.SUPERVISOR, Role.ADMIN]) {
        ensureAccessMock.mockResolvedValue({ ...waiterContext, roles: [role] });
        await service.execute(authUser, 'session-1', {});
      }

      expect(staffUserBranchRoleFindFirstMock).not.toHaveBeenCalled();
      expect(updateSessionMock).toHaveBeenCalledTimes(2);
      expect(auditRecordMock).toHaveBeenCalledTimes(2);
    });

    it('answers 409 when the assignment changed between the read and the write', async () => {
      ensureAccessMock.mockResolvedValue(waiterContext);
      updateSessionMock.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('not found', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      );

      const error = await service
        .execute(authUser, 'session-1', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'TABLE_ASSIGNMENT_CHANGED',
      });
      expect(auditRecordMock).not.toHaveBeenCalled();
    });

    it('records nothing for an unassigned table or when re-taking your own', async () => {
      ensureAccessMock.mockResolvedValue(waiterContext);

      await service.execute(authUser, 'session-1', {});
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-1',
      });
      await service.execute(authUser, 'session-1', {});

      expect(auditRecordMock).not.toHaveBeenCalled();
    });

    it('audits a supervisor reassignment with the supervisor role', async () => {
      ensureAccessMock.mockResolvedValue({
        ...waiterContext,
        staffUserId: 'staff-supervisor',
        roles: [Role.SUPERVISOR],
      });
      staffUserBranchRoleFindFirstMock.mockResolvedValue({
        staffUserId: 'staff-2',
      });
      findUniqueSessionMock.mockResolvedValue({
        ...existingSession,
        assignedStaffUserId: 'staff-9',
      });

      await service.execute(authUser, 'session-1', { staffUserId: 'staff-2' });

      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actorStaffUserId: 'staff-supervisor',
          actorRole: Role.SUPERVISOR,
          before: { assignedStaffUserId: 'staff-9' },
          after: { assignedStaffUserId: 'staff-2' },
        }),
      );
    });
  });

  it('lets a waiter self-assign the table', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER],
    });

    const result = await service.execute(authUser, 'session-1', {});

    expect(updateSessionMock).toHaveBeenCalledWith({
      where: { id: 'session-1', assignedStaffUserId: null },
      data: { assignedStaffUserId: 'staff-1' },
    });
    expect(result.assignedStaffUserId).toBe('staff-1');
  });

  it('rejects a waiter trying to assign the table to someone else', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER],
    });

    await expect(
      service.execute(authUser, 'session-1', { staffUserId: 'staff-2' }),
    ).rejects.toMatchObject({
      response: { code: 'TABLE_ASSIGN_SELF_ONLY' },
    });
    expect(updateSessionMock).not.toHaveBeenCalled();
  });

  it('lets a supervisor reassign the table to another staff member with branch access', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-supervisor',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    staffUserBranchRoleFindFirstMock.mockResolvedValue({
      staffUserId: 'staff-2',
    });
    updateSessionMock.mockResolvedValue({
      ...existingSession,
      assignedStaffUserId: 'staff-2',
    });

    const result = await service.execute(authUser, 'session-1', {
      staffUserId: 'staff-2',
    });

    expect(staffUserBranchRoleFindFirstMock).toHaveBeenCalledWith({
      where: {
        staffUserId: 'staff-2',
        branchId: 'branch-1',
        status: BranchRoleStatus.ACTIVE,
        role: { in: [Role.ADMIN, Role.SUPERVISOR, Role.WAITER, Role.CASHIER] },
        staffUser: { status: StaffUserStatus.ACTIVE },
      },
      select: { staffUserId: true },
    });
    expect(result.assignedStaffUserId).toBe('staff-2');
  });

  it('rejects reassigning to a staff member without an active role in the branch', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-supervisor',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    staffUserBranchRoleFindFirstMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'session-1', { staffUserId: 'staff-2' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateSessionMock).not.toHaveBeenCalled();
  });

  it('rejects reassigning to a staff member whose account is disabled, even if their branch role row is still active', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-supervisor',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    staffUserBranchRoleFindFirstMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'session-1', { staffUserId: 'staff-disabled' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(staffUserBranchRoleFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staffUser: { status: StaffUserStatus.ACTIVE },
        }),
      }),
    );
    expect(updateSessionMock).not.toHaveBeenCalled();
  });

  it('rejects assignment when the branch has table assignment disabled', async () => {
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.WAITER],
    });
    branchSettingsFindUniqueMock.mockResolvedValue({
      tableAssignmentEnabled: false,
    });

    await expect(
      service.execute(authUser, 'session-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateSessionMock).not.toHaveBeenCalled();
  });

  it('rejects assignment when the session no longer exists', async () => {
    findUniqueSessionMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'session-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects assignment on a session that is no longer active', async () => {
    findUniqueSessionMock.mockResolvedValue({
      ...existingSession,
      status: TableSessionStatus.CLOSED,
    });

    await expect(
      service.execute(authUser, 'session-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
