import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role, TableStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { RotateTableQrService } from './rotate-table-qr.service';

describe('RotateTableQrService', () => {
  const tableFindUniqueMock = jest.fn();
  const tableUpdateMock = jest.fn();
  const auditRecordMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const tx = { table: { update: tableUpdateMock } };
  const prisma = {
    table: { findUnique: tableFindUniqueMock },
    $transaction: jest.fn(),
  } as unknown as PrismaService;
  const service = new RotateTableQrService(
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
    capacity: 4,
    status: TableStatus.AVAILABLE,
    isVirtual: false,
    qrToken: 'old-token',
    zoneId: null,
  };

  beforeEach(() => {
    jest.resetAllMocks();
    (prisma.$transaction as jest.Mock).mockImplementation(
      (callback: (client: typeof tx) => unknown) => callback(tx),
    );
    tableFindUniqueMock.mockResolvedValue(table);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.ADMIN],
    });
    tableUpdateMock.mockImplementation(
      ({ data }: { data: { qrToken: string } }) => ({
        ...table,
        qrToken: data.qrToken,
        tableSessions: [],
      }),
    );
  });

  it('stores a fresh token, audits it and returns the new value', async () => {
    const result = await service.execute(authUser, 'table-1');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(result.qrToken).not.toBe('old-token');
    expect(result.qrToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'TABLE_QR_ROTATED',
        entityId: 'table-1',
        actorRole: Role.ADMIN,
      }),
    );
  });

  it('refuses roles other than ADMIN and never touches the token', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, 'table-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tableUpdateMock).not.toHaveBeenCalled();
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
