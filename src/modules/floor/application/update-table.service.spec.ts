import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role, TableSessionStatus, TableStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { UpdateTableService } from './update-table.service';

describe('UpdateTableService', () => {
  const tableFindUniqueMock = jest.fn();
  const tableFindUniqueOrThrowMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const tableUpdateMock = jest.fn();
  const sessionFindFirstMock = jest.fn();
  const queryRawMock = jest.fn();
  const auditRecordMock = jest.fn();
  const transactionMock = jest.fn();
  const ensureAccessMock = jest.fn();

  const tx = {
    $queryRaw: queryRawMock,
    table: { update: tableUpdateMock },
    tableSession: { findFirst: sessionFindFirstMock },
  };
  const prisma = {
    table: {
      findUnique: tableFindUniqueMock,
      findUniqueOrThrow: tableFindUniqueOrThrowMock,
      findFirst: tableFindFirstMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;
  const auditService = {
    record: auditRecordMock,
  } as unknown as AuditService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const baseTable = {
    id: 'table-1',
    branchId: 'branch-1',
    code: 'M01',
    name: 'Mesa 1',
    capacity: 4,
    status: TableStatus.AVAILABLE,
    isVirtual: false,
    qrToken: 'qr-1',
    zoneId: null,
  };

  let service: UpdateTableService;

  beforeEach(() => {
    jest.resetAllMocks();
    transactionMock.mockImplementation(
      (callback: (client: typeof tx) => unknown) => callback(tx),
    );
    tableFindUniqueMock.mockResolvedValue({ ...baseTable });
    tableFindUniqueOrThrowMock.mockResolvedValue({
      ...baseTable,
      tableSessions: [],
    });
    tableFindFirstMock.mockResolvedValue(null);
    sessionFindFirstMock.mockResolvedValue(null);
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.SUPERVISOR],
    });
    service = new UpdateTableService(prisma, branchAccessService, auditService);
  });

  it('renames, resizes and changes the code of an idle table and audits the change', async () => {
    await service.execute(authUser, 'table-1', {
      code: 'T-02',
      name: 'Terraza 2',
      capacity: 6,
    });

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.SUPERVISOR,
    ]);
    expect(tableFindFirstMock).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
        id: { not: 'table-1' },
        code: { equals: 'T-02', mode: 'insensitive' },
      },
      select: { id: true },
    });
    expect(tableUpdateMock).toHaveBeenCalledWith({
      where: { id: 'table-1' },
      data: { code: 'T-02', name: 'Terraza 2', capacity: 6 },
    });
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'TABLE_UPDATED',
        actorRole: Role.SUPERVISOR,
        entityId: 'table-1',
      }),
    );
  });

  it('allows renaming and resizing a table with an open account', async () => {
    sessionFindFirstMock.mockResolvedValue({ id: 'session-1' });

    await service.execute(authUser, 'table-1', {
      name: 'Terraza 1',
      capacity: 8,
    });

    expect(sessionFindFirstMock).not.toHaveBeenCalled();
    expect(tableUpdateMock).toHaveBeenCalledWith({
      where: { id: 'table-1' },
      data: { name: 'Terraza 1', capacity: 8 },
    });
  });

  it('rejects disabling a table with an open account with TABLE_HAS_ACTIVE_SESSION', async () => {
    sessionFindFirstMock.mockResolvedValue({ id: 'session-1' });

    const call = service.execute(authUser, 'table-1', {
      status: TableStatus.DISABLED,
    });

    await expect(call).rejects.toBeInstanceOf(ConflictException);
    await expect(call).rejects.toMatchObject({
      response: { code: 'TABLE_HAS_ACTIVE_SESSION' },
    });
    expect(sessionFindFirstMock).toHaveBeenCalledWith({
      where: {
        tableId: 'table-1',
        status: {
          in: [TableSessionStatus.OPEN, TableSessionStatus.PAYMENT_COMPLETED],
        },
      },
      select: { id: true },
    });
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('rejects changing the code while the table has an open account', async () => {
    sessionFindFirstMock.mockResolvedValue({ id: 'session-1' });

    await expect(
      service.execute(authUser, 'table-1', { code: 'M09' }),
    ).rejects.toMatchObject({ response: { code: 'TABLE_HAS_ACTIVE_SESSION' } });
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('disables an idle table and enables it again', async () => {
    await service.execute(authUser, 'table-1', {
      status: TableStatus.DISABLED,
    });
    expect(tableUpdateMock).toHaveBeenLastCalledWith({
      where: { id: 'table-1' },
      data: { status: TableStatus.DISABLED },
    });

    tableFindUniqueMock.mockResolvedValue({
      ...baseTable,
      status: TableStatus.DISABLED,
    });
    await service.execute(authUser, 'table-1', {
      status: TableStatus.AVAILABLE,
    });
    expect(tableUpdateMock).toHaveBeenLastCalledWith({
      where: { id: 'table-1' },
      data: { status: TableStatus.AVAILABLE },
    });
  });

  it('does nothing when the payload matches the current values', async () => {
    await service.execute(authUser, 'table-1', {
      code: 'M01',
      name: 'Mesa 1',
      capacity: 4,
      status: TableStatus.AVAILABLE,
    });

    expect(transactionMock).not.toHaveBeenCalled();
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('rejects a code that already exists in the branch ignoring case', async () => {
    tableFindFirstMock.mockResolvedValue({ id: 'table-2' });

    await expect(
      service.execute(authUser, 'table-1', { code: 'm02' }),
    ).rejects.toMatchObject({ response: { code: 'TABLE_CODE_TAKEN' } });
    expect(tableUpdateMock).not.toHaveBeenCalled();
  });

  it('maps a unique violation raised by the database to TABLE_CODE_TAKEN', async () => {
    tableUpdateMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.execute(authUser, 'table-1', { code: 'M09' }),
    ).rejects.toMatchObject({ response: { code: 'TABLE_CODE_TAKEN' } });
  });

  it('rejects the reserved virtual table code', async () => {
    await expect(
      service.execute(authUser, 'table-1', { code: 'mostrador' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects the virtual table and unknown tables', async () => {
    tableFindUniqueMock.mockResolvedValue({ ...baseTable, isVirtual: true });
    await expect(
      service.execute(authUser, 'table-1', { name: 'X' }),
    ).rejects.toMatchObject({ response: { code: 'TABLE_VIRTUAL' } });

    tableFindUniqueMock.mockResolvedValue(null);
    await expect(
      service.execute(authUser, 'table-9', { name: 'X' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
