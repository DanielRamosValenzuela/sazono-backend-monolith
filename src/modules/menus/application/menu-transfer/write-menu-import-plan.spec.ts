import type { Prisma } from '@prisma/client';
import type { ImportContext, ImportPlan } from '../../domain/menu-transfer';
import { planMenuImport } from './plan-menu-import';
import { writeMenuImportPlan } from './write-menu-import-plan';

const SUPABASE = 'https://abc.supabase.co';
const IMAGE = `${SUPABASE}/storage/v1/object/public/menu-media/menu-items/8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2/0123456789abcdef.webp?v=1`;

const context = (): ImportContext => ({
  stations: [
    {
      id: 'st-kitchen',
      name: 'Cocina',
      stationType: 'KITCHEN',
      status: 'ACTIVE',
    },
  ],
  rootGroups: [],
  supabaseUrl: SUPABASE,
});

const richDocument = () => ({
  format: 'sazono-menu',
  version: 1,
  menu: { name: 'Carta', defaultLanguage: 'en' },
  stations: [{ name: 'Barra', stationType: 'BAR' }],
  modifierGroups: [
    {
      key: 'g1',
      name: 'Punto',
      selectionType: 'ONE',
      minSelect: 1,
      maxSelect: null,
      isRequired: true,
      options: [
        {
          name: 'Medio',
          priceDelta: '0',
          childGroups: [
            {
              name: 'Salsa',
              selectionType: 'MANY',
              minSelect: 0,
              maxSelect: 2,
              options: [{ name: 'Pimienta', priceDelta: '100' }],
            },
          ],
        },
        { name: 'Cocido', priceDelta: '500' },
      ],
    },
  ],
  categories: [
    {
      name: 'Fondos',
      translations: { en: { name: 'Mains' } },
      children: [
        {
          name: 'Carnes',
          items: [
            {
              name: 'Lomo',
              price: '12500',
              itemType: 'FOOD',
              station: 'Cocina',
              imageUrl: IMAGE,
              modifierGroups: ['g1'],
              translations: { en: { name: 'Beef', description: 'Tasty' } },
            },
          ],
        },
      ],
      items: [
        {
          name: 'Pisco',
          price: '5900',
          itemType: 'DRINK',
          station: 'Barra',
        },
      ],
    },
  ],
});

const buildPlan = (createMissingStations: boolean): ImportPlan => {
  const { plan, report } = planMenuImport({
    document: richDocument(),
    source: { format: 'json' },
    context: context(),
    options: {
      name: null,
      nameSuffix: ' (importada)',
      createMissingStations,
      defaultStationId: createMissingStations ? null : 'st-kitchen',
    },
  });

  expect(report.errors).toEqual([]);

  return plan as ImportPlan;
};

type Call = { name: string; args: unknown };

const fakeTx = (existingStations: Array<{ id: string; name: string }> = []) => {
  const calls: Call[] = [];
  const record =
    (name: string, result: unknown = undefined) =>
    (args?: unknown) => {
      calls.push({ name, args });

      return Promise.resolve(result);
    };
  const tx = {
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ name: 'lock', args: values[0] });

      return Promise.resolve(1);
    },
    preparationStation: {
      findMany: record('stations.findMany', existingStations),
      createMany: record('stations.createMany'),
    },
    modifierGroup: { createMany: record('groups.createMany') },
    modifierOption: { createMany: record('options.createMany') },
    menu: {
      findFirst: record('menu.findFirst', { version: 4 }),
      create: record('menu.create'),
      updateMany: record('menu.updateMany'),
    },
    menuCategory: { createMany: record('categories.createMany') },
    menuItem: { createMany: record('items.createMany') },
    menuItemMedia: { createMany: record('media.createMany') },
    menuItemModifierGroup: { createMany: record('links.createMany') },
    translation: { createMany: record('translations.createMany') },
    branchSettings: { update: record('branchSettings.update') },
  } as unknown as Prisma.TransactionClient;

  return { tx, calls };
};

const names = (calls: Call[]) => calls.map((call) => call.name);

describe('writeMenuImportPlan', () => {
  it('writes one createMany per table and level, never one statement per row', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    expect(names(calls)).toEqual([
      'lock',
      'stations.findMany',
      'stations.createMany',
      'groups.createMany',
      'options.createMany',
      'groups.createMany',
      'options.createMany',
      'lock',
      'menu.findFirst',
      'menu.create',
      'categories.createMany',
      'items.createMany',
      'media.createMany',
      'links.createMany',
      'translations.createMany',
    ]);
  });

  it('takes the station lock before the version lock and the version lock right before menu.create', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    const locks = calls.filter((call) => call.name === 'lock');
    const order = names(calls);

    expect(locks.map((call) => call.args)).toEqual([
      'menu-import-stations:branch-1',
      'menu-version:branch-1',
    ]);
    expect(order.indexOf('menu.create') - order.lastIndexOf('lock')).toBe(2);
    expect(order.indexOf('groups.createMany')).toBeLessThan(
      order.lastIndexOf('lock'),
    );
  });

  it('creates the menu as DRAFT with the next version and the plan ids', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();
    const result = await writeMenuImportPlan(tx, plan, {
      branchId: 'branch-1',
    });
    const created = calls.find((call) => call.name === 'menu.create')?.args as {
      data: Record<string, unknown>;
    };

    expect(created.data).toMatchObject({
      id: plan.menu.id,
      branchId: 'branch-1',
      status: 'DRAFT',
      version: 5,
      defaultLanguage: 'en',
    });
    expect(result.version).toBe(5);
  });

  it('remaps the parent category and option ids and keeps ONE groups at max 1', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    const categories = (
      calls.find((call) => call.name === 'categories.createMany')?.args as {
        data: Array<{ id: string; parentId: string | null; menuId: string }>;
      }
    ).data;
    const groups = calls.filter((call) => call.name === 'groups.createMany');
    const level1 = (groups[0].args as { data: Array<Record<string, unknown>> })
      .data[0];
    const level2 = (groups[1].args as { data: Array<Record<string, unknown>> })
      .data[0];

    expect(categories[1].parentId).toBe(categories[0].id);
    expect(categories.every((row) => row.menuId === plan.menu.id)).toBe(true);
    expect(level1).toMatchObject({ selectionType: 'ONE', maxSelect: 1 });
    expect(level2.parentOptionId).toBe(plan.options[0].id);
  });

  it('writes media with IMAGE type and the exact url', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    expect(
      (
        calls.find((call) => call.name === 'media.createMany')?.args as {
          data: unknown[];
        }
      ).data,
    ).toEqual([
      {
        menuItemId: plan.items[1].id,
        mediaType: 'IMAGE',
        url: IMAGE,
        sortOrder: 0,
      },
    ]);
  });

  it('creates missing stations only when the plan asks for them and reuses ones that appeared after the lock', async () => {
    const plan = buildPlan(true);
    const barId = plan.stationsToCreate[0].id;
    const raced = fakeTx([{ id: 'st-raced', name: ' BARRA ' }]);
    const result = await writeMenuImportPlan(raced.tx, plan, {
      branchId: 'branch-1',
    });
    const items = (
      raced.calls.find((call) => call.name === 'items.createMany')?.args as {
        data: Array<{ name: string; preparationStationId: string }>;
      }
    ).data;

    expect(names(raced.calls)).not.toContain('stations.createMany');
    expect(result.stationsCreated).toEqual([]);
    expect(
      items.find((item) => item.name === 'Pisco')?.preparationStationId,
    ).toBe('st-raced');

    const fresh = fakeTx();
    const created = await writeMenuImportPlan(fresh.tx, plan, {
      branchId: 'branch-1',
    });
    const stationRows = (
      fresh.calls.find((call) => call.name === 'stations.createMany')?.args as {
        data: Array<{ id: string; status: string; branchId: string }>;
      }
    ).data;

    expect(created.stationsCreated).toEqual(['Barra']);
    expect(stationRows).toEqual([
      expect.objectContaining({
        id: barId,
        status: 'ACTIVE',
        branchId: 'branch-1',
      }),
    ]);
  });

  it('skips station work entirely when nothing has to be created', async () => {
    const plan = buildPlan(false);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    expect(names(calls)).not.toContain('stations.findMany');
    expect(names(calls)).not.toContain('stations.createMany');
    expect(calls.filter((call) => call.name === 'lock')).toHaveLength(1);
  });

  it('never updates other menus or branch settings', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    expect(names(calls)).not.toContain('menu.updateMany');
    expect(names(calls)).not.toContain('branchSettings.update');
  });

  it('builds the response from the plan with category and item counts', async () => {
    const plan = buildPlan(true);
    const { tx } = fakeTx();
    const { menu } = await writeMenuImportPlan(tx, plan, {
      branchId: 'branch-1',
    });

    expect(menu).toMatchObject({
      menuId: plan.menu.id,
      branchId: 'branch-1',
      status: 'DRAFT',
      version: 5,
      isDefaultMenu: false,
      publishedAt: null,
      categoryCount: 2,
      itemCount: 2,
    });
  });

  it('stays within 20 statements counting BEGIN, COMMIT and the audit row', async () => {
    const plan = buildPlan(true);
    const { tx, calls } = fakeTx();

    await writeMenuImportPlan(tx, plan, { branchId: 'branch-1' });

    const beginCommitAndAudit = 3;

    expect(calls.length + beginCommitAndAudit).toBeLessThanOrEqual(20);
  });
});
