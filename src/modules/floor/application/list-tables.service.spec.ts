import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ListTablesService } from './list-tables.service';

describe('ListTablesService', () => {
  const ensureAccess = jest.fn();
  const findTables = jest.fn();
  const service = new ListTablesService(
    { table: { findMany: findTables } } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
    {
      find: jest.fn().mockResolvedValue({ tableAssignmentEnabled: false }),
    } as unknown as BranchFloorSettingsService,
  );
  const staff: JwtPayload = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const support: JwtPayload = {
    ...staff,
    profileId: 'session-1',
    sid: 'session-1',
    imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccess.mockResolvedValue({ roles: [Role.ADMIN] });
    findTables.mockResolvedValue([
      {
        id: 'table-1',
        branchId: 'branch-1',
        code: 'M1',
        name: 'Mesa 1',
        capacity: 4,
        status: 'AVAILABLE',
        qrToken: 'qr-secret-1',
        zoneId: null,
        tableSessions: [],
      },
    ]);
  });

  it('returns the qrToken to regular staff', async () => {
    const [table] = await service.execute(staff, { branchId: 'branch-1' });

    expect(table.qrToken).toBe('qr-secret-1');
  });

  it('hides the qrToken from a support session, because it lets anyone order and pay as a diner', async () => {
    const tables = await service.execute(support, { branchId: 'branch-1' });

    expect(tables[0]).toMatchObject({
      tableId: 'table-1',
      name: 'Mesa 1',
      qrToken: '[oculto]',
    });
    expect(JSON.stringify(tables)).not.toContain('qr-secret-1');
  });
});
