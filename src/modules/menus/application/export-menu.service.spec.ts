import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { buildExportFilename, ExportMenuService } from './export-menu.service';
import { sourceMenuFixture } from './menu-transfer/menu-transfer-fixtures-spec';

describe('ExportMenuService', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'rest-1',
  };
  const menuFindUnique = jest.fn();
  const translationFindMany = jest.fn();
  const prisma = {
    menu: { findUnique: menuFindUnique },
    translation: { findMany: translationFindMany },
  } as unknown as PrismaService;
  const ensureAccess = jest.fn();
  const access = { ensureAccess } as unknown as BranchAccessService;
  let service: ExportMenuService;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    menuFindUnique.mockResolvedValue(sourceMenuFixture());
    translationFindMany.mockResolvedValue([]);
    ensureAccess.mockResolvedValue({ staffUserId: 'staff-1' });
    service = new ExportMenuService(prisma, access);
  });

  it('answers 404 MENU_NOT_FOUND before checking access', async () => {
    menuFindUnique.mockResolvedValue(null);

    await expect(service.execute(authUser, 'menu-1')).rejects.toMatchObject({
      response: { code: 'MENU_NOT_FOUND' },
    });
    await expect(service.execute(authUser, 'menu-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(ensureAccess).not.toHaveBeenCalled();
  });

  it('requires ADMIN on the branch of the menu and reads no translations when denied', async () => {
    ensureAccess.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, 'menu-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(ensureAccess).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
    ]);
    expect(translationFindMany).not.toHaveBeenCalled();
  });

  it('exports json by default with a stable ASCII file name', async () => {
    const file = await service.execute(authUser, 'menu-1');
    const body = JSON.parse(file.content) as {
      format: string;
      version: number;
      source: { branchName: string; menuName: string };
      categories: Array<{ items: Array<{ price: string; station: string }> }>;
    };

    expect(file.filename).toBe('carta-carta-verano-nandu-v4.json');
    expect(file.contentType).toBe('application/json; charset=utf-8');
    expect(file.content.endsWith('\n')).toBe(true);
    expect(body.format).toBe('sazono-menu');
    expect(body.version).toBe(1);
    expect(body.source).toEqual({
      branchName: 'Sucursal Centro',
      menuName: 'Carta Verano Ñandú',
    });
    expect(body.categories[0].items[0]).toMatchObject({
      price: '12500',
      station: 'Cocina',
    });
    expect(file.content).not.toContain('item-1');
    expect(file.content).not.toContain('group-1');
  });

  it('exports the category schedule, the dietary tags and the modifier translations', async () => {
    const fixture = sourceMenuFixture();
    const [category] = fixture.categories;
    const [item] = category.items;

    menuFindUnique.mockResolvedValue(
      sourceMenuFixture({
        categories: [
          {
            ...category,
            availability: { days: [6, 7], from: '08:00', until: '13:00' },
            items: [{ ...item, dietaryTags: ['GLUTEN', 'VEGAN'] }],
          },
        ],
      }),
    );
    translationFindMany.mockResolvedValue([
      {
        entityId: 'group-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Doneness',
      },
      {
        entityId: 'option-1',
        locale: 'en',
        fieldName: 'name',
        translatedValue: 'Medium',
      },
    ]);

    const body = JSON.parse(
      (await service.execute(authUser, 'menu-1')).content,
    ) as {
      modifierGroups: Array<{
        translations: unknown;
        options: Array<{ translations: unknown }>;
      }>;
      categories: Array<{
        availability: unknown;
        items: Array<{ dietaryTags: string[] }>;
      }>;
    };

    expect(body.categories[0].availability).toEqual({
      days: [6, 7],
      from: '08:00',
      until: '13:00',
    });
    expect(body.categories[0].items[0].dietaryTags).toEqual([
      'GLUTEN',
      'VEGAN',
    ]);
    expect(body.modifierGroups[0].translations).toEqual({
      en: { name: 'Doneness' },
    });
    expect(body.modifierGroups[0].options[0].translations).toEqual({
      en: { name: 'Medium' },
    });
    expect(translationFindMany).toHaveBeenCalledTimes(1);
  });

  it('exports csv with BOM and one row per product', async () => {
    const file = await service.execute(authUser, 'menu-1', 'csv');
    const lines = file.content
      .replace(/^\uFEFF/, '')
      .trim()
      .split(/\r?\n/);

    expect(file.content.startsWith('\uFEFF')).toBe(true);
    expect(file.filename).toBe('carta-carta-verano-nandu-v4.csv');
    expect(file.contentType).toBe('text/csv; charset=utf-8');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('Lomo');
    expect(lines[1]).toContain('12500');
  });

  it('exports the same content twice apart from the timestamp', async () => {
    const first = JSON.parse(
      (await service.execute(authUser, 'menu-1')).content,
    );
    const second = JSON.parse(
      (await service.execute(authUser, 'menu-1')).content,
    );

    delete first.exportedAt;
    delete second.exportedAt;

    expect(first).toEqual(second);
  });

  describe('buildExportFilename', () => {
    it.each([
      ['Carta Verano', 3, 'json', 'carta-carta-verano-v3.json'],
      ['  ¡Menú del día!  ', 1, 'csv', 'carta-menu-del-dia-v1.csv'],
      ['日本語', 2, 'json', 'carta-carta-v2.json'],
      ['', 5, 'json', 'carta-carta-v5.json'],
      ['a"b\r\nc;d/e\\f', 1, 'json', 'carta-a-b-c-d-e-f-v1.json'],
    ] as const)('turns %j into %s', (name, version, format, expected) => {
      expect(buildExportFilename(name, version, format)).toBe(expected);
    });

    it('cuts the slug at 40 characters without a trailing dash', () => {
      const name = `${'a'.repeat(39)} bbbbbbbb`;
      const filename = buildExportFilename(name, 1, 'json');
      const slug = filename.slice('carta-'.length, -'-v1.json'.length);

      expect(slug).toHaveLength(39);
      expect(slug.endsWith('-')).toBe(false);
    });
  });
});
