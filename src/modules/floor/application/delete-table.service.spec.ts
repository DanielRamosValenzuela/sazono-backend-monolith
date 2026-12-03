import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, Role, TableStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { DeleteTableService } from './delete-table.service';

describe('DeleteTableService', () => {
  const tableFindUniqueMock = jest.fn();
  const tableDeleteMock = jest.fn();
  const sessionCountMock = jest.fn();
  const queryRawMock = jest.fn();
  const auditRecordMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const tx = {
    $queryRaw: queryRawMock,
    table: { delete: tableDeleteMock },
    tableSession: { count: sessionCountMock },
  };
  const prisma = {
    table: { findUnique: tableFindUniqueMock },
    $transaction: jest.fn(),
  } as unknown as PrismaService;
  const service = new DeleteTableService(
    prisma,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { record: auditRecordMock } as unknown as AuditService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const table = {
    id: 'table-1',
    branchId: 'branch-1',
    code: 'M01',
    name: 'Mesa 1',
    status: TableStatus.AVAILABLE,
    isVirtual: false,
  };

  beforeEach(() => {
    jest.resetAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(
      (callback: (client: typeof tx) => unknown) => callback(tx),
    );
    tableFindUniqueMock.mockResolvedValue(table);
    sessionCountMock.mockResolvedValue(0);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
  });

  it('deletes a table that never had an account and audits it', async () => {
    await service.execute(authUser, 'table-1');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(tableDeleteMock).toHaveBeenCalledWith({ where: { id: 'table-1' } });
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'TABLE_DELETED',
        before: { code: 'M01', name: 'Mesa 1' },
      }),
    );
  });

  it('answers 409 TABLE_HAS_HISTORY when the table already had accounts', async () => {
    sessionCountMock.mockResolvedValue(3);

    const call = service.execute(authUser, 'table-1');

    await expect(call).rejects.toBeInstanceOf(ConflictException);
    await expect(call).rejects.toMatchObject({
      response: { code: 'TABLE_HAS_HISTORY' },
    });
    expect(tableDeleteMock).not.toHaveBeenCalled();
  });

  it('maps a foreign key violation to TABLE_HAS_HISTORY', async () => {
    tableDeleteMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('fk', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );

    await expect(service.execute(authUser, 'table-1')).rejects.toMatchObject({
      response: { code: 'TABLE_HAS_HISTORY' },
    });
  });

  it('rejects the virtual table and unknown tables', async () => {
    tableFindUniqueMock.mockResolvedValue({ ...table, isVirtual: true });
    await expect(service.execute(authUser, 'table-1')).rejects.toMatchObject({
      response: { code: 'TABLE_VIRTUAL' },
    });

    tableFindUniqueMock.mockResolvedValue(null);
    await expect(service.execute(authUser, 'table-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
