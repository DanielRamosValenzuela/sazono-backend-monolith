import {
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { ImportMenuDto } from '../presentation/http/dto/menu-transfer.dto';
import { ImportMenuService } from './import-menu.service';

const BRANCH = '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';
const STATION = '9f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';

const file = (text: string) => ({
  buffer: Buffer.from(text, 'utf8'),
  size: Buffer.byteLength(text, 'utf8'),
});

const jsonFile = (price = '12500', station = 'Cocina') =>
  file(
    JSON.stringify({
      format: 'sazono-menu',
      version: 1,
      menu: { name: 'Carta', defaultLanguage: 'es' },
      stations: [{ name: station, stationType: 'KITCHEN' }],
      modifierGroups: [],
      categories: [
        {
          name: 'Fondos',
          items: [
            {
              name: 'Lomo',
              price,
              itemType: 'FOOD',
              station,
            },
          ],
        },
      ],
    }),
  );

describe('ImportMenuService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'rest-1',
  };
  const access = {
    staffUserId: 'staff-1',
    restaurantId: 'rest-1',
    branchId: BRANCH,
    roles: [Role.ADMIN],
  };
  const stationFindMany = jest.fn();
  const groupFindMany = jest.fn();
  const branchFindUnique = jest.fn();
  const transaction = jest.fn();
  const prisma = {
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
    menu: {
      findFirst: jest.fn().mockResolvedValue({ version: 2 }),
      create: jest.fn().mockResolvedValue({}),
    },
    menuCategory: { createMany: jest.fn().mockResolvedValue({}) },
    menuItem: { createMany: jest.fn().mockResolvedValue({}) },
  };
  let service: ImportMenuService;

  const dto = (patch: Partial<ImportMenuDto> = {}): ImportMenuDto => ({
    branchId: BRANCH,
    ...patch,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    ensureAccess.mockResolvedValue(access);
    stationFindMany.mockResolvedValue([
      { id: STATION, name: 'Cocina', stationType: 'KITCHEN', status: 'ACTIVE' },
    ]);
    groupFindMany.mockResolvedValue([]);
    branchFindUnique.mockResolvedValue({ restaurantId: 'rest-1' });
    transaction.mockImplementation((fn: (client: unknown) => unknown) =>
      fn(tx),
    );
    service = new ImportMenuService(prisma, branchAccess, audit, config);
  });

  it('checks ADMIN on the target branch before looking at the file', async () => {
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(
      service.preview(authUser, file('not even a file'), dto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensureAccess).toHaveBeenCalledWith(authUser, BRANCH, [Role.ADMIN]);
    expect(stationFindMany).not.toHaveBeenCalled();
  });

  it.each([
    ['no file', undefined],
    ['an empty file', file('')],
    ['a blank file', file('  \r\n ')],
  ])('answers EMPTY for %s', async (_label, upload) => {
    await expect(
      service.preview(authUser, upload, dto()),
    ).rejects.toMatchObject({
      response: { code: 'MENU_IMPORT_INVALID_FILE', reason: 'EMPTY' },
    });
  });

  it('answers 400 with a reason for a broken file and reads nothing from the database', async () => {
    await expect(
      service.preview(authUser, file('{"format": '), dto()),
    ).rejects.toMatchObject({
      response: { code: 'MENU_IMPORT_INVALID_FILE', reason: 'JSON' },
    });
    await expect(
      service.preview(authUser, file('{"a":1}'), dto()),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stationFindMany).not.toHaveBeenCalled();
  });

  it('previews without writing', async () => {
    const report = await service.preview(authUser, jsonFile(), dto());

    expect(report.valid).toBe(true);
    expect(report.menuName).toBe('Carta (importada)');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('returns the issues of a bad price in preview but 422 when applying', async () => {
    const preview = await service.preview(authUser, jsonFile('abc'), dto());

    expect(preview.valid).toBe(false);
    await expect(
      service.apply(authUser, jsonFile('abc'), dto()),
    ).rejects.toMatchObject({
      response: { code: 'MENU_IMPORT_INVALID', report: { valid: false } },
    });
  });

  it('applies a csv file and audits the format', async () => {
    const result = await service.apply(
      authUser,
      file('categoria;producto;precio;estacion\r\nFondos;Lomo;12.500;Cocina'),
      dto({ name: 'Mi carta' }),
    );

    expect(result.menu.name).toBe('Mi carta');
    expect(result.menu.status).toBe('DRAFT');
    expect(result.format).toBe('csv');
    expect(auditRecord).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'MENU_IMPORTED',
        after: expect.objectContaining({ format: 'csv' }),
      }),
    );
  });

  it('only creates missing stations when the multipart flag is the string true', async () => {
    const withoutFlag = await service.preview(
      authUser,
      jsonFile('100', 'Parrilla'),
      dto({ createMissingStations: 'false' }),
    );
    const withFlag = await service.preview(
      authUser,
      jsonFile('100', 'Parrilla'),
      dto({ createMissingStations: 'true' }),
    );

    expect(withoutFlag.valid).toBe(false);
    expect(withFlag.valid).toBe(true);
    expect(withFlag.summary.stations[0].resolution).toBe('CREATE');
  });

  it('uses an active default station for products whose station does not exist', async () => {
    const report = await service.preview(
      authUser,
      jsonFile('100', 'Parrilla'),
      dto({ defaultStationId: STATION }),
    );

    expect(report.valid).toBe(true);
    expect(report.summary.stations[0].resolution).toBe('FALLBACK');
  });

  it('rejects a default station that does not belong to the branch', async () => {
    await expect(
      service.preview(
        authUser,
        jsonFile(),
        dto({ defaultStationId: '7f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2' }),
      ),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
  });

  it('rejects a branch that belongs to another restaurant', async () => {
    branchFindUnique.mockResolvedValue({ restaurantId: 'rest-2' });

    await expect(
      service.preview(authUser, jsonFile(), dto()),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
