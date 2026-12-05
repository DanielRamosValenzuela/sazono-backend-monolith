import { ForbiddenException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { CopyMenuToBranchDto } from '../presentation/http/dto/menu-transfer.dto';
import { CopyMenuToBranchService } from './copy-menu-to-branch.service';
import { sourceMenuFixture } from './menu-transfer/menu-transfer-fixtures-spec';

const TARGET = '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';

describe('CopyMenuToBranchService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'rest-1',
  };
  const menuFindUnique = jest.fn();
  const translationFindMany = jest.fn();
  const stationFindMany = jest.fn();
  const groupFindMany = jest.fn();
  const branchFindUnique = jest.fn();
  const transaction = jest.fn();
  const prisma = {
    menu: { findUnique: menuFindUnique },
    translation: { findMany: translationFindMany },
    preparationStation: { findMany: stationFindMany },
    modifierGroup: { findMany: groupFindMany },
    branch: { findUnique: branchFindUnique },
    $transaction: transaction,
  } as unknown as PrismaService;
  const ensureAccess = jest.fn();
  const branchAccess = { ensureAccess } as unknown as BranchAccessService;
  const auditRecord = jest.fn();
  const audit = { record: auditRecord } as unknown as AuditService;
  const config = {
    get: jest.fn().mockReturnValue('https://abc.supabase.co'),
  } as unknown as ConfigService;
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    preparationStation: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({}),
    },
    modifierGroup: { createMany: jest.fn().mockResolvedValue({}) },
    modifierOption: { createMany: jest.fn().mockResolvedValue({}) },
    menu: {
      findFirst: jest.fn().mockResolvedValue({ version: 6 }),
      create: jest.fn().mockResolvedValue({}),
    },
    menuCategory: { createMany: jest.fn().mockResolvedValue({}) },
    menuItem: { createMany: jest.fn().mockResolvedValue({}) },
    menuItemMedia: { createMany: jest.fn().mockResolvedValue({}) },
    menuItemModifierGroup: { createMany: jest.fn().mockResolvedValue({}) },
    translation: { createMany: jest.fn().mockResolvedValue({}) },
  };
  let service: CopyMenuToBranchService;

  const dto = (patch: Partial<CopyMenuToBranchDto> = {}) => ({
    targetBranchId: TARGET,
    ...patch,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    menuFindUnique.mockResolvedValue(sourceMenuFixture());
    translationFindMany.mockResolvedValue([]);
    ensureAccess.mockImplementation((_user: unknown, branchId: string) =>
      Promise.resolve({
        staffUserId: 'staff-1',
        restaurantId: 'rest-1',
        branchId,
        roles: [Role.ADMIN],
      }),
    );
    stationFindMany.mockResolvedValue([
      { id: 'st-t', name: 'cocina', stationType: 'KITCHEN', status: 'ACTIVE' },
    ]);
    groupFindMany.mockResolvedValue([]);
    branchFindUnique.mockResolvedValue({ restaurantId: 'rest-1' });
    transaction.mockImplementation((fn: (client: unknown) => unknown) =>
      fn(tx),
    );
    service = new CopyMenuToBranchService(prisma, branchAccess, audit, config);
  });

  it('answers 404 MENU_NOT_FOUND without checking access', async () => {
    menuFindUnique.mockResolvedValue(null);

    await expect(
      service.preview(authUser, 'menu-1', dto()),
    ).rejects.toMatchObject({ response: { code: 'MENU_NOT_FOUND' } });
    expect(ensureAccess).not.toHaveBeenCalled();
  });

  it('checks ADMIN on the source branch first and only then reports the same-branch error', async () => {
    ensureAccess.mockRejectedValueOnce(new ForbiddenException());

    await expect(
      service.preview(authUser, 'menu-1', dto({ targetBranchId: 'branch-1' })),
    ).rejects.toBeInstanceOf(ForbiddenException);

    ensureAccess.mockClear();

    await expect(
      service.preview(authUser, 'menu-1', dto({ targetBranchId: 'branch-1' })),
    ).rejects.toMatchObject({ response: { code: 'MENU_COPY_SAME_BRANCH' } });
    expect(ensureAccess).toHaveBeenCalledTimes(1);
    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
  });

  it('requires ADMIN on the target branch too', async () => {
    ensureAccess
      .mockResolvedValueOnce({ staffUserId: 'staff-1', restaurantId: 'rest-1' })
      .mockRejectedValueOnce(new ForbiddenException());

    await expect(
      service.apply(authUser, 'menu-1', dto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccess).toHaveBeenLastCalledWith(authUser, TARGET, [
      Role.ADMIN,
    ]);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('previews the copy matching stations by name and writes nothing', async () => {
    const report = await service.preview(authUser, 'menu-1', dto());

    expect(report.valid).toBe(true);
    expect(report.format).toBe('json');
    expect(report.menuName).toBe('Carta Verano Ñandú (copia)');
    expect(report.summary.stations[0]).toMatchObject({
      name: 'cocina',
      resolution: 'MATCHED',
      targetStationId: 'st-t',
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('reports the missing station as an error unless asked to create it or given a default', async () => {
    stationFindMany.mockResolvedValue([]);

    const strict = await service.preview(authUser, 'menu-1', dto());
    const creating = await service.preview(
      authUser,
      'menu-1',
      dto({ createMissingStations: true }),
    );

    expect(strict.errors.map((issue) => issue.code)).toEqual([
      'STATION_NOT_FOUND',
    ]);
    expect(creating.valid).toBe(true);
    expect(creating.summary.stations[0].resolution).toBe('CREATE');
  });

  it('copies as a draft into the target branch with the audit of the destination', async () => {
    const result = await service.apply(
      authUser,
      'menu-1',
      dto({ name: 'Carta Sur' }),
    );

    expect(result.menu).toMatchObject({
      name: 'Carta Sur',
      status: 'DRAFT',
      branchId: TARGET,
      version: 7,
      itemCount: 1,
    });
    expect(tx.menu.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ branchId: TARGET, status: 'DRAFT' }),
    });
    expect(auditRecord).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        branchId: TARGET,
        action: 'MENU_COPIED_TO_BRANCH',
        before: expect.objectContaining({
          sourceMenuId: 'menu-1',
          sourceBranchId: 'branch-1',
          sourceName: expect.any(String),
          sourceStatus: expect.any(String),
        }),
      }),
    );
  });

  it('answers 422 when the copy has errors and writes nothing', async () => {
    stationFindMany.mockResolvedValue([]);

    await expect(
      service.apply(authUser, 'menu-1', dto()),
    ).rejects.toMatchObject({ response: { code: 'MENU_IMPORT_INVALID' } });
    expect(transaction).not.toHaveBeenCalled();
  });
});
