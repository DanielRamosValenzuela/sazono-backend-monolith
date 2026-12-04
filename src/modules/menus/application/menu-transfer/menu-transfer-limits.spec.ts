import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateMenuCategoryDto,
  CreateMenuItemDto,
  CreateModifierGroupDto,
  CreateModifierOptionDto,
  CreatePreparationStationDto,
  UpsertItemTranslationDto,
} from '../../presentation/http/dto/menus.dto';
import type { ImportContext } from '../../domain/menu-transfer';
import { planMenuImport } from './plan-menu-import';

type DtoClass<T extends object> = new () => T;

const dtoAccepts = <T extends object>(
  dto: DtoClass<T>,
  payload: Record<string, unknown>,
): boolean =>
  validateSync(plainToInstance(dto, payload), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).length === 0;

const context: ImportContext = {
  stations: [
    {
      id: 'st-1',
      name: 'Cocina',
      stationType: 'KITCHEN',
      status: 'ACTIVE',
    },
  ],
  rootGroups: [],
  supabaseUrl: null,
};

const planAccepts = (document: Record<string, unknown>): boolean =>
  planMenuImport({
    document: {
      format: 'sazono-menu',
      version: 1,
      menu: { name: 'M', defaultLanguage: 'es' },
      stations: [],
      modifierGroups: [],
      categories: [],
      ...document,
    },
    source: { format: 'json' },
    context,
    options: {
      name: null,
      nameSuffix: ' (importada)',
      createMissingStations: false,
      defaultStationId: null,
    },
  }).report.valid;

const itemDocument = (patch: Record<string, unknown>) => ({
  categories: [
    {
      name: 'Cat',
      items: [
        {
          name: 'Item',
          price: '100',
          itemType: 'FOOD',
          station: 'Cocina',
          ...patch,
        },
      ],
    },
  ],
});

const groupDocument = (
  patch: Record<string, unknown>,
  optionPatch: Record<string, unknown> = {},
) => ({
  modifierGroups: [
    {
      key: 'g1',
      name: 'Grupo',
      selectionType: 'MANY',
      options: [{ name: 'Opcion', ...optionPatch }],
      ...patch,
    },
  ],
  categories: [
    {
      name: 'Cat',
      items: [
        {
          name: 'Item',
          price: '100',
          itemType: 'FOOD',
          station: 'Cocina',
          modifierGroups: ['g1'],
        },
      ],
    },
  ],
});

const itemPayload = (patch: Record<string, unknown>) => ({
  name: 'Item',
  price: '100',
  itemType: 'FOOD',
  preparationStationId: '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2',
  ...patch,
});

describe('import limits mirror the creation DTOs', () => {
  it.each([
    ['price 999999999', { price: '999999999' }],
    ['price 1000000000', { price: '1000000000' }],
    ['price -1', { price: '-1' }],
    ['price 12.5', { price: '12.5' }],
    ['name 120', { name: 'n'.repeat(120) }],
    ['name 121', { name: 'n'.repeat(121) }],
    ['description 1000', { description: 'd'.repeat(1000) }],
    ['description 1001', { description: 'd'.repeat(1001) }],
    ['sku 60', { sku: 's'.repeat(60) }],
    ['sku 61', { sku: 's'.repeat(61) }],
    ['tags valid', { dietaryTags: ['GLUTEN', 'EGG'] }],
    ['tags unknown', { dietaryTags: ['FOO'] }],
  ])('items: %s', (_label, patch) => {
    const dtoPatch = { ...patch };

    expect(planAccepts(itemDocument(patch))).toBe(
      dtoAccepts(CreateMenuItemDto, itemPayload(dtoPatch)),
    );
  });

  it.each([
    ['name 100', 'n'.repeat(100)],
    ['name 101', 'n'.repeat(101)],
  ])('categories: %s', (_label, name) => {
    const document = {
      categories: [
        {
          name,
          items: [
            {
              name: 'Item',
              price: '100',
              itemType: 'FOOD',
              station: 'Cocina',
            },
          ],
        },
      ],
    };

    expect(planAccepts(document)).toBe(
      dtoAccepts(CreateMenuCategoryDto, { name }),
    );
  });

  it.each([
    ['name 120', { name: 'n'.repeat(120) }],
    ['name 121', { name: 'n'.repeat(121) }],
    ['minSelect 50', { minSelect: 50 }],
    ['minSelect 51', { minSelect: 51 }],
    ['maxSelect 50', { maxSelect: 50 }],
    ['maxSelect 51', { maxSelect: 51 }],
  ])('modifier groups: %s', (_label, patch) => {
    const payload = {
      branchId: '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2',
      name: 'Grupo',
      selectionType: 'MANY',
      ...patch,
    };

    expect(planAccepts(groupDocument(patch))).toBe(
      dtoAccepts(CreateModifierGroupDto, payload),
    );
  });

  it.each([
    ['name 120', { name: 'n'.repeat(120) }],
    ['name 121', { name: 'n'.repeat(121) }],
    ['priceDelta -999999999', { priceDelta: '-999999999' }],
    ['priceDelta 999999999', { priceDelta: '999999999' }],
    ['priceDelta 1000000000', { priceDelta: '1000000000' }],
    ['priceDelta 1.5', { priceDelta: '1.5' }],
  ])('modifier options: %s', (_label, patch) => {
    expect(planAccepts(groupDocument({}, patch))).toBe(
      dtoAccepts(CreateModifierOptionDto, { name: 'Opcion', ...patch }),
    );
  });

  it.each([
    ['name 80', 'n'.repeat(80)],
    ['name 81', 'n'.repeat(81)],
  ])('stations: %s', (_label, name) => {
    const document = {
      stations: [{ name, stationType: 'KITCHEN' }],
      ...itemDocument({ station: name }),
    };
    const accepted = planMenuImport({
      document: {
        format: 'sazono-menu',
        version: 1,
        menu: { name: 'M', defaultLanguage: 'es' },
        modifierGroups: [],
        ...document,
      },
      source: { format: 'json' },
      context,
      options: {
        name: null,
        nameSuffix: ' (importada)',
        createMissingStations: true,
        defaultStationId: null,
      },
    }).report.valid;

    expect(accepted).toBe(
      dtoAccepts(CreatePreparationStationDto, {
        branchId: '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2',
        name,
        stationType: 'KITCHEN',
      }),
    );
  });

  it.each([
    ['name 120', { name: 'n'.repeat(120) }],
    ['name 121', { name: 'n'.repeat(121) }],
    ['description 1000', { name: 'x', description: 'd'.repeat(1000) }],
    ['description 1001', { name: 'x', description: 'd'.repeat(1001) }],
  ])('item translations: %s', (_label, translation) => {
    expect(
      planAccepts(itemDocument({ translations: { en: translation } })),
    ).toBe(dtoAccepts(UpsertItemTranslationDto, translation));
  });
});
