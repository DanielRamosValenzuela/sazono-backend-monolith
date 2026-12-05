import {
  loadAssignedStaffNames,
  toAttendantDisplayName,
} from './assigned-staff-names';
import { ListTablesService } from './list-tables.service';
import { GetCurrentTableSessionService } from './get-current-table-session.service';

describe('toAttendantDisplayName', () => {
  it('uses first name and last initial', () => {
    expect(
      toAttendantDisplayName({ firstName: ' María ', lastName: 'pérez' }),
    ).toBe('María P.');
  });

  it('falls back to the first name when there is no last name', () => {
    expect(toAttendantDisplayName({ firstName: 'Ana', lastName: ' ' })).toBe(
      'Ana',
    );
  });

  it('returns null without a first name', () => {
    expect(toAttendantDisplayName({ firstName: ' ', lastName: 'Soto' })).toBe(
      null,
    );
  });
});

describe('loadAssignedStaffNames', () => {
  it('scopes the lookup to the branch restaurant and branch roles', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([{ id: 's1', firstName: 'Luis', lastName: 'Gómez' }]);
    const prisma = { staffUser: { findMany } } as never;

    const names = await loadAssignedStaffNames(prisma, 'b1', [
      's1',
      's1',
      null,
      undefined,
    ]);

    expect(names.get('s1')).toBe('Luis G.');
    expect(findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['s1'] },
        restaurant: { branches: { some: { id: 'b1' } } },
        branchRoles: { some: { branchId: 'b1' } },
      },
      select: { id: true, firstName: true, lastName: true },
    });
  });

  it('skips the query without ids', async () => {
    const findMany = jest.fn();
    const names = await loadAssignedStaffNames(
      { staffUser: { findMany } } as never,
      'b1',
      [null],
    );

    expect(names.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('omits staff of other tenants because the query does not return them', async () => {
    const names = await loadAssignedStaffNames(
      { staffUser: { findMany: jest.fn().mockResolvedValue([]) } } as never,
      'b1',
      ['foreign'],
    );

    expect(names.has('foreign')).toBe(false);
  });
});

describe('assignedStaffName in floor payloads', () => {
  const authUser = { sub: 'u1' } as never;
  const sessionRow = {
    id: 'ts1',
    status: 'ACTIVE',
    openedBySource: 'WAITER',
    openedAt: new Date('2026-12-05T10:00:00Z'),
    assignedStaffUserId: 'staff-9',
    guestCount: 2,
    tableId: 't1',
    branchId: 'b1',
    closeReason: null,
    closedAt: null,
  };
  const staffUser = {
    findMany: jest
      .fn()
      .mockResolvedValue([
        { id: 'staff-9', firstName: 'Rosa', lastName: 'Díaz' },
      ]),
  };

  beforeEach(() => staffUser.findMany.mockClear());

  const listService = (enabled: boolean) =>
    new ListTablesService(
      {
        staffUser,
        table: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 't1',
              branchId: 'b1',
              code: '1',
              name: 'Mesa 1',
              capacity: 4,
              status: 'ENABLED',
              qrToken: 'q',
              zoneId: null,
              tableSessions: [sessionRow],
            },
          ]),
        },
      } as never,
      { ensureAccess: jest.fn() } as never,
      {
        find: jest.fn().mockResolvedValue({ tableAssignmentEnabled: enabled }),
      } as never,
    );

  it('adds the attendant name to the table summary', async () => {
    const result = await listService(true).execute(authUser, {
      branchId: 'b1',
    } as never);

    expect(result[0].currentSession?.assignedStaffName).toBe('Rosa D.');
  });

  it('returns null and does not query staff when assignment is off', async () => {
    const result = await listService(false).execute(authUser, {
      branchId: 'b1',
    } as never);

    expect(result[0].currentSession?.assignedStaffUserId).toBeNull();
    expect(result[0].currentSession?.assignedStaffName).toBeNull();
    expect(staffUser.findMany).not.toHaveBeenCalled();
  });

  it('adds the attendant name to the current session payload', async () => {
    const service = new GetCurrentTableSessionService(
      {
        staffUser,
        table: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: 't1', branchId: 'b1', isVirtual: false }),
        },
        tableSession: { findFirst: jest.fn().mockResolvedValue(sessionRow) },
      } as never,
      { ensureAccess: jest.fn() } as never,
      {
        find: jest.fn().mockResolvedValue({ tableAssignmentEnabled: true }),
      } as never,
    );

    const result = await service.execute(authUser, 't1');

    expect(result.assignedStaffUserId).toBe('staff-9');
    expect(result.assignedStaffName).toBe('Rosa D.');
  });
});
