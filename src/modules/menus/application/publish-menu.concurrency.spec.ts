import { ConflictException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuStatus,
  Prisma,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { PublishMenuService } from './publish-menu.service';

type MenuRow = {
  id: string;
  branchId: string;
  name: string;
  status: MenuStatus;
  version: number;
  defaultLanguage: string;
  publishedAt: Date | null;
};

type Where = {
  id?: string | { not: string };
  branchId?: string;
  status?: MenuStatus;
};

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });

const categories = [
  {
    id: 'category-1',
    name: 'Fondos',
    sortOrder: 0,
    status: MenuCategoryStatus.ACTIVE,
    parentId: null,
    items: [
      {
        id: 'item-1',
        name: 'Lomo saltado',
        description: null,
        price: { toString: () => '11900' },
        sku: null,
        itemType: 'FOOD',
        isAvailable: true,
        sortOrder: 0,
        media: [],
        dietaryTags: [],
        preparationStation: {
          id: 'station-1',
          name: 'Cocina',
          stationType: PreparationStationType.KITCHEN,
          status: PreparationStationStatus.ACTIVE,
        },
        modifierGroups: [],
      },
    ],
  },
];

class FakeDatabase {
  readonly menus = new Map<string, MenuRow>();
  readonly audits: string[] = [];
  readonly settingsWrites: string[] = [];
  defaultMenuId: string | null = null;
  private readonly lockTails = new Map<string, Promise<void>>();

  constructor(
    drafts: string[],
    private readonly advisoryLocks = true,
  ) {
    drafts.forEach((id, index) =>
      this.menus.set(id, {
        id,
        branchId: 'branch-1',
        name: `Carta ${id}`,
        status: MenuStatus.DRAFT,
        version: index + 1,
        defaultLanguage: 'es',
        publishedAt: null,
      }),
    );
  }

  statusOf(id: string) {
    return this.menus.get(id)?.status;
  }

  idsWith(status: MenuStatus) {
    return [...this.menus.values()]
      .filter((menu) => menu.status === status)
      .map((menu) => menu.id);
  }

  readonly prisma = {
    menu: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        await tick();
        const row = this.menus.get(where.id);

        return row ? { ...row, categories } : null;
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        await tick();
        const row = this.menus.get(where.id);

        if (!row) {
          throw new Error('not found');
        }

        return { ...row, categories };
      },
    },
    $transaction: async <T>(
      callback: (tx: unknown) => Promise<T>,
    ): Promise<T> => {
      const undo: Array<() => void> = [];
      const releases: Array<() => void> = [];

      try {
        return await callback(this.transactionClient(undo, releases));
      } catch (error) {
        undo.reverse().forEach((revert) => revert());
        throw error;
      } finally {
        releases.forEach((release) => release());
      }
    },
  };

  private transactionClient(
    undo: Array<() => void>,
    releases: Array<() => void>,
  ) {
    return {
      $executeRaw: async (_strings: TemplateStringsArray, key: string) => {
        if (!this.advisoryLocks) {
          return 1;
        }

        const previous = this.lockTails.get(key) ?? Promise.resolve();
        let release!: () => void;
        const tail = new Promise<void>((resolve) => {
          release = resolve;
        });
        this.lockTails.set(
          key,
          previous.then(() => tail),
        );
        releases.push(release);
        await previous;

        return 1;
      },
      menuItem: {
        findMany: async () => {
          await tick();

          return [];
        },
      },
      menu: {
        updateMany: async ({
          where,
          data,
        }: {
          where: Where;
          data: Partial<MenuRow>;
        }) => {
          await tick();
          const matching = [...this.menus.values()].filter(
            (menu) =>
              (where.branchId === undefined ||
                menu.branchId === where.branchId) &&
              (where.status === undefined || menu.status === where.status) &&
              (where.id === undefined ||
                (typeof where.id === 'string'
                  ? menu.id === where.id
                  : menu.id !== where.id.not)),
          );

          for (const menu of matching) {
            const before = { ...menu };
            Object.assign(menu, data);
            undo.push(() => Object.assign(menu, before));

            const published = this.idsWith(MenuStatus.PUBLISHED).filter(
              (id) => this.menus.get(id)?.branchId === menu.branchId,
            );

            if (published.length > 1) {
              throw uniqueViolation();
            }
          }

          return { count: matching.length };
        },
      },
      branchSettings: {
        update: async ({ data }: { data: { defaultMenuId: string } }) => {
          await tick();
          const previous = this.defaultMenuId;
          this.defaultMenuId = data.defaultMenuId;
          this.settingsWrites.push(data.defaultMenuId);
          undo.push(() => {
            this.defaultMenuId = previous;
          });
        },
      },
    };
  }
}

describe('PublishMenuService against a serializing fake database', () => {
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };
  const branchAccessService = {
    ensureAccess: jest.fn().mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    }),
  } as unknown as BranchAccessService;

  const build = (drafts: string[], advisoryLocks = true) => {
    const database = new FakeDatabase(drafts, advisoryLocks);
    const auditService = {
      record: (_tx: unknown, input: { entityId: string }) => {
        database.audits.push(input.entityId);

        return Promise.resolve();
      },
    } as unknown as AuditService;
    const service = new PublishMenuService(
      database.prisma as unknown as PrismaService,
      branchAccessService,
      auditService,
    );

    return { database, service };
  };

  it('leaves exactly one PUBLISHED menu when two drafts of a branch publish at the same time', async () => {
    const { database, service } = build(['menu-1', 'menu-2']);

    const results = await Promise.allSettled([
      service.execute(authUser, 'menu-1'),
      service.execute(authUser, 'menu-2'),
    ]);

    const published = database.idsWith(MenuStatus.PUBLISHED);
    const archived = database.idsWith(MenuStatus.ARCHIVED);

    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    expect(published).toHaveLength(1);
    expect(archived).toHaveLength(1);
    expect(database.defaultMenuId).toBe(published[0]);
    expect(database.audits.sort()).toEqual(['menu-1', 'menu-2']);
  });

  it('answers 409 MENU_PUBLISH_CONFLICT to the loser when the same draft is published twice at once', async () => {
    const { database, service } = build(['menu-1']);

    const results = await Promise.allSettled([
      service.execute(authUser, 'menu-1'),
      service.execute(authUser, 'menu-1'),
    ]);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(
      (rejected[0].reason as ConflictException).getResponse(),
    ).toMatchObject({ code: 'MENU_PUBLISH_CONFLICT' });
    expect(database.idsWith(MenuStatus.PUBLISHED)).toEqual(['menu-1']);
    expect(database.audits).toEqual(['menu-1']);
    expect(database.settingsWrites).toEqual(['menu-1']);
  });

  it('still ends with one PUBLISHED menu and one 409 when the advisory lock does not serialize the writers', async () => {
    const { database, service } = build(['menu-1', 'menu-2'], false);

    const results = await Promise.allSettled([
      service.execute(authUser, 'menu-1'),
      service.execute(authUser, 'menu-2'),
    ]);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(
      (rejected[0].reason as ConflictException).getResponse(),
    ).toMatchObject({ code: 'MENU_PUBLISH_CONFLICT' });
    expect(database.idsWith(MenuStatus.PUBLISHED)).toHaveLength(1);
    expect(database.defaultMenuId).toBe(
      database.idsWith(MenuStatus.PUBLISHED)[0],
    );
    expect(database.audits).toHaveLength(1);
  });

  it('refuses to publish the already published menu again and changes nothing', async () => {
    const { database, service } = build(['menu-1', 'menu-2']);
    await service.execute(authUser, 'menu-1');
    const snapshot = JSON.stringify([...database.menus.values()]);

    await expect(service.execute(authUser, 'menu-1')).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(JSON.stringify([...database.menus.values()])).toBe(snapshot);
    expect(database.idsWith(MenuStatus.PUBLISHED)).toEqual(['menu-1']);
    expect(database.defaultMenuId).toBe('menu-1');
    expect(database.audits).toEqual(['menu-1']);
    expect(database.statusOf('menu-2')).toBe(MenuStatus.DRAFT);
  });

  it('archives the previous menu when a later draft is published', async () => {
    const { database, service } = build(['menu-1', 'menu-2']);

    await service.execute(authUser, 'menu-1');
    await service.execute(authUser, 'menu-2');

    expect(database.statusOf('menu-1')).toBe(MenuStatus.ARCHIVED);
    expect(database.statusOf('menu-2')).toBe(MenuStatus.PUBLISHED);
    expect(database.defaultMenuId).toBe('menu-2');
  });
});
