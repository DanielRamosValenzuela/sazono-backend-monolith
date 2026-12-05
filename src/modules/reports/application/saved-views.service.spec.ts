import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { SavedViewsService } from './saved-views.service';

const authUser = { sub: 'auth-1' } as JwtPayload;
const BRANCH = '11111111-1111-4111-8111-111111111111';
const STAFF = 'staff-ctx';
const SORT = { field: 'date', direction: 'desc' };

function row(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    staffUserId: STAFF,
    branchId: BRANCH,
    name: `Vista ${index}`,
    nameKey: `vista ${index}`,
    tab: null,
    filters: {},
    sort: SORT,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  };
}

function known(code: string, message = 'boom') {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: 'test',
  });
}

describe('SavedViewsService', () => {
  const findMany = jest.fn();
  const upsert = jest.fn();
  const createManyAndReturn = jest.fn();
  const deleteMany = jest.fn();
  const ensureAccess = jest.fn();
  const service = new SavedViewsService(
    {
      reportSavedView: { findMany, upsert, createManyAndReturn, deleteMany },
    } as unknown as PrismaService,
    { ensureAccess } as unknown as BranchAccessService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccess.mockResolvedValue({
      staffUserId: STAFF,
      restaurantId: 'restaurant-1',
      roles: ['ADMIN'],
    });
  });

  describe('list', () => {
    it('queries only the context user and branch, newest first, max 50', async () => {
      findMany.mockResolvedValue([row(1)]);

      const result = await service.list(authUser, BRANCH);

      expect(ensureAccess).toHaveBeenCalledWith(authUser, BRANCH, [
        'ADMIN',
        'SUPERVISOR',
        'CASHIER',
      ]);
      expect(findMany).toHaveBeenCalledWith({
        where: { staffUserId: STAFF, branchId: BRANCH },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: 50,
      });
      expect(result.limit).toBe(20);
      expect(result.views[0]).toEqual({
        id: row(1).id,
        name: 'Vista 1',
        tab: null,
        filters: {},
        sort: SORT,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
      });
    });

    it('propagates 403 without touching Prisma', async () => {
      ensureAccess.mockRejectedValue(new ForbiddenException());

      await expect(service.list(authUser, BRANCH)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findMany).not.toHaveBeenCalled();
    });
  });

  describe('save', () => {
    const input = {
      name: '  Con Propina ',
      tab: 'payments' as const,
      filters: { hasTip: 'true', q: '' },
      sort: { field: 'total' as const, direction: 'asc' as const },
    };

    it('creates a new view with normalized data and replaced false', async () => {
      findMany.mockResolvedValue([]);
      upsert.mockResolvedValue(row(1, { name: 'Con Propina' }));

      const result = await service.save(authUser, BRANCH, input);

      expect(findMany).toHaveBeenCalledWith({
        where: { staffUserId: STAFF, branchId: BRANCH },
        select: { nameKey: true },
        take: 50,
      });
      expect(upsert).toHaveBeenCalledWith({
        where: {
          staffUserId_branchId_nameKey: {
            staffUserId: STAFF,
            branchId: BRANCH,
            nameKey: 'con propina',
          },
        },
        create: {
          name: 'Con Propina',
          tab: 'payments',
          filters: { hasTip: 'true' },
          sort: input.sort,
          staffUserId: STAFF,
          branchId: BRANCH,
          nameKey: 'con propina',
        },
        update: {
          name: 'Con Propina',
          tab: 'payments',
          filters: { hasTip: 'true' },
          sort: input.sort,
        },
      });
      expect(result.replaced).toBe(false);
    });

    it('defaults sort and tab', async () => {
      findMany.mockResolvedValue([]);
      upsert.mockResolvedValue(row(1));

      await service.save(authUser, BRANCH, { name: 'x', filters: {} });

      expect(upsert.mock.calls[0][0].create).toMatchObject({
        tab: null,
        sort: SORT,
      });
    });

    it('replaces an existing name regardless of case', async () => {
      findMany.mockResolvedValue([{ nameKey: 'con propina' }]);
      upsert.mockResolvedValue(row(1, { name: 'Con Propina' }));

      const result = await service.save(authUser, BRANCH, {
        ...input,
        name: 'con propina',
      });

      expect(result.replaced).toBe(true);
      expect(result.view.id).toBe(row(1).id);
    });

    it('rejects a new name at the limit with 409', async () => {
      findMany.mockResolvedValue(
        Array.from({ length: 20 }, (_, index) => ({ nameKey: `v${index}` })),
      );

      const error = await service
        .save(authUser, BRANCH, input)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'REPORT_VIEW_LIMIT_REACHED',
        limit: 20,
      });
      expect(upsert).not.toHaveBeenCalled();
    });

    it('allows replacing an existing name at the limit', async () => {
      findMany.mockResolvedValue(
        Array.from({ length: 20 }, (_, index) => ({
          nameKey: index === 3 ? 'con propina' : `v${index}`,
        })),
      );
      upsert.mockResolvedValue(row(1));

      const result = await service.save(authUser, BRANCH, input);

      expect(result.replaced).toBe(true);
    });

    it('retries the upsert once on P2002', async () => {
      findMany.mockResolvedValue([]);
      upsert.mockRejectedValueOnce(known('P2002')).mockResolvedValue(row(1));

      await service.save(authUser, BRANCH, input);

      expect(upsert).toHaveBeenCalledTimes(2);
    });

    it('propagates the second P2002', async () => {
      findMany.mockResolvedValue([]);
      upsert.mockRejectedValue(known('P2002'));

      await expect(service.save(authUser, BRANCH, input)).rejects.toMatchObject(
        { code: 'P2002' },
      );
      expect(upsert).toHaveBeenCalledTimes(2);
    });
  });

  describe('import', () => {
    const view = (name: string) => ({ name, filters: {} });

    it('creates missing views with staggered updatedAt and merges the list', async () => {
      findMany.mockResolvedValue([
        row(9, { name: 'Existente', nameKey: 'existente' }),
      ]);
      createManyAndReturn.mockImplementation(
        ({ data }: { data: Record<string, unknown>[] }) =>
          Promise.resolve(
            data.map((entry, index) =>
              row(index + 1, { ...entry, id: row(index + 1).id }),
            ),
          ),
      );

      const result = await service.import(authUser, BRANCH, [
        view('Uno'),
        view(' EXISTENTE '),
        view('Dos'),
        view('uno'),
      ]);

      expect(findMany).toHaveBeenCalledWith({
        where: { staffUserId: STAFF, branchId: BRANCH },
        take: 50,
      });
      const call = createManyAndReturn.mock.calls[0][0] as {
        data: { name: string; staffUserId: string; updatedAt: Date }[];
        skipDuplicates: boolean;
      };

      expect(call.skipDuplicates).toBe(true);
      expect(call.data.map((entry) => entry.name)).toEqual(['Uno', 'Dos']);
      expect(call.data.every((entry) => entry.staffUserId === STAFF)).toBe(
        true,
      );
      expect(
        call.data[0].updatedAt.getTime() - call.data[1].updatedAt.getTime(),
      ).toBe(1000);
      expect(result.imported).toBe(2);
      expect(result.skipped).toBe(2);
      expect(result.views).toHaveLength(3);
      expect(result.limit).toBe(20);
    });

    it('trims to the remaining quota', async () => {
      findMany.mockResolvedValue(
        Array.from({ length: 18 }, (_, index) =>
          row(index + 1, { nameKey: `e${index}` }),
        ),
      );
      createManyAndReturn.mockImplementation(
        ({ data }: { data: Record<string, unknown>[] }) =>
          Promise.resolve(
            data.map((entry, index) => row(100 + index, { ...entry })),
          ),
      );

      const result = await service.import(
        authUser,
        BRANCH,
        ['a', 'b', 'c', 'd', 'e'].map(view),
      );

      expect(result.imported).toBe(2);
      expect(result.skipped).toBe(3);
      expect(result.views).toHaveLength(20);
    });

    it('is idempotent and skips the insert when nothing is new', async () => {
      findMany.mockResolvedValue([row(1, { nameKey: 'uno' })]);

      const result = await service.import(authUser, BRANCH, [view('Uno')]);

      expect(createManyAndReturn).not.toHaveBeenCalled();
      expect(result.imported).toBe(0);
      expect(result.skipped).toBe(1);
      expect(result.views).toHaveLength(1);
    });

    it('sorts the final list by updatedAt desc then id asc', async () => {
      findMany.mockResolvedValue([
        row(2, { updatedAt: new Date('2026-12-01T09:00:00.000Z') }),
        row(1, { updatedAt: new Date('2026-12-01T09:00:00.000Z') }),
        row(3, { updatedAt: new Date('2026-12-01T11:00:00.000Z') }),
      ]);

      const result = await service.import(authUser, BRANCH, [view('vista 1')]);

      expect(result.views.map((entry) => entry.id)).toEqual([
        row(3).id,
        row(1).id,
        row(2).id,
      ]);
    });
  });

  describe('remove', () => {
    const VIEW = '22222222-2222-4222-8222-222222222222';

    it('deletes scoped to the context user and branch', async () => {
      deleteMany.mockResolvedValue({ count: 1 });

      await service.remove(authUser, BRANCH, VIEW);

      expect(deleteMany).toHaveBeenCalledWith({
        where: { id: VIEW, staffUserId: STAFF, branchId: BRANCH },
      });
    });

    it('throws 404 REPORT_VIEW_NOT_FOUND when nothing matched', async () => {
      deleteMany.mockResolvedValue({ count: 0 });

      const error = await service
        .remove(authUser, BRANCH, VIEW)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toMatchObject({
        code: 'REPORT_VIEW_NOT_FOUND',
      });
    });
  });

  describe('missing table', () => {
    const missing = [
      ['P2021', known('P2021')],
      ['P2010', known('P2010', 'relation "report_saved_views" does not exist')],
    ] as const;

    it.each(missing)(
      'maps %s to 503 in every operation',
      async (_code, error) => {
        findMany.mockRejectedValue(error);
        createManyAndReturn.mockRejectedValue(error);
        upsert.mockRejectedValue(error);
        deleteMany.mockRejectedValue(error);
        const calls = [
          () => service.list(authUser, BRANCH),
          () => service.save(authUser, BRANCH, { name: 'a', filters: {} }),
          () => service.import(authUser, BRANCH, [{ name: 'a', filters: {} }]),
          () => service.remove(authUser, BRANCH, BRANCH),
        ];

        for (const call of calls) {
          const caught = await call().catch((thrown: unknown) => thrown);

          expect(caught).toBeInstanceOf(ServiceUnavailableException);
          expect(
            (caught as ServiceUnavailableException).getResponse(),
          ).toMatchObject({ code: 'REPORT_VIEWS_UNAVAILABLE' });
        }
      },
    );

    it('does not mask other database errors', async () => {
      findMany.mockRejectedValue(known('P2010', 'some other failure'));

      await expect(service.list(authUser, BRANCH)).rejects.toMatchObject({
        code: 'P2010',
      });
    });
  });
});
