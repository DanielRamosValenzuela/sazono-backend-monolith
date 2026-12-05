import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { ImportContext, ImportOptions } from '../domain/menu-transfer';
import {
  loadImportContext,
  runImportPlan,
  type LoadedImportContext,
  type RunImportInput,
} from './run-import-plan';

const access = {
  staffUserId: 'staff-1',
  restaurantId: 'rest-1',
  branchId: 'branch-1',
  roles: [Role.ADMIN],
};

const context = (): ImportContext => ({
  stations: [
    { id: 'st-1', name: 'Cocina', stationType: 'KITCHEN', status: 'ACTIVE' },
    { id: 'st-off', name: 'Barra', stationType: 'BAR', status: 'INACTIVE' },
  ],
  rootGroups: [],
  supabaseUrl: null,
});

const options = (patch: Partial<ImportOptions> = {}): ImportOptions => ({
  name: null,
  nameSuffix: ' (importada)',
  createMissingStations: false,
  defaultStationId: null,
  ...patch,
});

const document = (price: string) => ({
  format: 'sazono-menu',
  version: 1,
  menu: { name: 'Carta', defaultLanguage: 'es' },
  stations: [],
  modifierGroups: [],
  categories: [
    {
      name: 'Fondos',
      items: [
        {
          name: 'Lomo',
          price,
          itemType: 'FOOD',
          station: 'Cocina',
        },
      ],
    },
  ],
});

describe('run-import-plan', () => {
  const auditRecord = jest.fn();
  const txCalls: string[] = [];
  const record =
    (name: string, result: unknown = undefined) =>
    () => {
      txCalls.push(name);

      return Promise.resolve(result);
    };
  const tx = {
    $executeRaw: () => {
      txCalls.push('lock');

      return Promise.resolve(1);
    },
    menu: {
      findFirst: record('menu.findFirst', null),
      create: record('menu.create'),
    },
    menuCategory: { createMany: record('categories') },
    menuItem: { createMany: record('items') },
    menuItemMedia: { createMany: record('media') },
    menuItemModifierGroup: { createMany: record('links') },
    translation: { createMany: record('translations') },
  };
  const transaction = jest.fn();
  const prisma = { $transaction: transaction } as unknown as PrismaService;
  const auditService = { record: auditRecord } as unknown as AuditService;

  const loaded = (patch: Partial<LoadedImportContext> = {}) => ({
    context: context(),
    restaurantId: 'rest-1',
    ...patch,
  });

  const input = (patch: Partial<RunImportInput> = {}): RunImportInput => ({
    prisma,
    auditService,
    access,
    loaded: loaded(),
    document: document('12500'),
    source: { format: 'json' },
    options: options(),
    audit: { action: 'MENU_IMPORTED', extraAfter: { format: 'json' } },
    ...patch,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    txCalls.length = 0;
    transaction.mockImplementation((fn: (client: unknown) => unknown) =>
      fn(tx),
    );
  });

  describe('loadImportContext', () => {
    it('reads stations, root groups ordered oldest first and the restaurant', async () => {
      const stationFindMany = jest.fn().mockResolvedValue([]);
      const groupFindMany = jest.fn().mockResolvedValue([]);
      const branchFindUnique = jest
        .fn()
        .mockResolvedValue({ restaurantId: 'rest-1' });
      const result = await loadImportContext(
        {
          preparationStation: { findMany: stationFindMany },
          modifierGroup: { findMany: groupFindMany },
          branch: { findUnique: branchFindUnique },
        } as unknown as PrismaService,
        'branch-1',
        'https://x.supabase.co',
      );

      expect(groupFindMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { branchId: 'branch-1', parentOptionId: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      );
      expect(stationFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { branchId: 'branch-1' } }),
      );
      expect(result.restaurantId).toBe('rest-1');
      expect(result.context.supabaseUrl).toBe('https://x.supabase.co');
    });
  });

  describe('preview', () => {
    it('returns the report without opening a transaction', () => {
      const report = runImportPlan(input(), 'preview');

      expect(report.valid).toBe(true);
      expect(report.summary.items).toBe(1);
      expect(transaction).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it('returns an invalid report instead of throwing', () => {
      const report = runImportPlan(
        input({ document: document('x') }),
        'preview',
      );

      expect(report.valid).toBe(false);
      expect(report.errors[0].code).toBe('PRICE_INVALID');
    });

    it('rejects a branch of another restaurant', () => {
      expect(() =>
        runImportPlan(
          input({ loaded: loaded({ restaurantId: 'rest-2' }) }),
          'preview',
        ),
      ).toThrow(ForbiddenException);
    });

    it.each([
      ['an inactive station', 'st-off'],
      ['a station that is not in the branch', 'st-other'],
    ])('rejects a default station that is %s', (_label, defaultStationId) => {
      expect.assertions(3);

      try {
        runImportPlan(
          input({ options: options({ defaultStationId }) }),
          'preview',
        );
      } catch (error) {
        const response = (error as BadRequestException).getResponse() as {
          code: string;
          message: string[];
        };

        expect(error).toBeInstanceOf(BadRequestException);
        expect(response.code).toBe('VALIDATION_FAILED');
        expect(response.message[0]).toContain('defaultStationId');
      }
    });
  });

  describe('apply', () => {
    it('answers 422 with the report and writes nothing when the file has errors', async () => {
      expect.assertions(5);

      try {
        await runImportPlan(input({ document: document('x') }), 'apply');
      } catch (error) {
        const response = (
          error as UnprocessableEntityException
        ).getResponse() as {
          code: string;
          report: { valid: boolean; errors: Array<{ code: string }> };
        };

        expect(error).toBeInstanceOf(UnprocessableEntityException);
        expect(response.code).toBe('MENU_IMPORT_INVALID');
        expect(response.report.valid).toBe(false);
        expect(response.report.errors[0].code).toBe('PRICE_INVALID');
        expect(transaction).not.toHaveBeenCalled();
      }
    });

    it('writes in one 30 second transaction, audits the new draft and returns the report with the menu', async () => {
      const result = await runImportPlan(input(), 'apply');

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(transaction.mock.calls[0][1]).toEqual({
        timeout: 30_000,
        maxWait: 10_000,
      });
      expect(txCalls).toEqual([
        'lock',
        'menu.findFirst',
        'menu.create',
        'categories',
        'items',
      ]);
      expect(result.valid).toBe(true);
      expect(result.menu).toMatchObject({
        status: 'DRAFT',
        branchId: 'branch-1',
        version: 1,
        categoryCount: 1,
        itemCount: 1,
      });
      expect(auditRecord).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          restaurantId: 'rest-1',
          branchId: 'branch-1',
          actorStaffUserId: 'staff-1',
          actorRole: Role.ADMIN,
          action: 'MENU_IMPORTED',
          entityType: 'Menu',
          entityId: result.menu.menuId,
          after: expect.objectContaining({
            status: 'DRAFT',
            items: 1,
            format: 'json',
          }),
        }),
      );
    });

    it.each(['P2002', 'P2003'])(
      'maps %s to 409 MENU_IMPORT_CONFLICT',
      async (code) => {
        transaction.mockRejectedValueOnce(
          new Prisma.PrismaClientKnownRequestError('boom', {
            code,
            clientVersion: 'test',
          }),
        );
        expect.assertions(2);

        try {
          await runImportPlan(input(), 'apply');
        } catch (error) {
          expect(error).toBeInstanceOf(ConflictException);
          expect(
            (error as ConflictException).getResponse() as { code: string },
          ).toMatchObject({ code: 'MENU_IMPORT_CONFLICT' });
        }
      },
    );

    it('lets unexpected errors through untouched', async () => {
      const failure = new Error('database down');

      transaction.mockRejectedValueOnce(failure);

      await expect(runImportPlan(input(), 'apply')).rejects.toBe(failure);
    });
  });
});
