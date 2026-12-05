import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateMenuCategoryDto,
  CreateMenuDto,
  CreateMenuItemDto,
  CreateModifierGroupDto,
  CreateModifierOptionDto,
  CreatePreparationStationDto,
  DeleteMenuCategoryQueryDto,
  DeleteModifierGroupQueryDto,
  UpdateMenuItemDto,
  UpdateModifierGroupDto,
  UpdateModifierOptionDto,
  UpdatePreparationStationDto,
  UpsertCategoryTranslationDto,
  UpsertItemTranslationDto,
  UpsertModifierTranslationDto,
} from './menus.dto';

const UUID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

async function errorsOf<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(cls, payload, {
    enableImplicitConversion: true,
  });
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  return errors.map((error) => error.property);
}

const validItem = {
  name: 'Pisco Sour',
  price: '5900',
  itemType: 'FOOD',
  preparationStationId: UUID,
};

describe('menu item price validation', () => {
  it.each(['0', '12000', '999999999'])('accepts %s', async (price) => {
    expect(await errorsOf(CreateMenuItemDto, { ...validItem, price })).toEqual(
      [],
    );
    expect(await errorsOf(UpdateMenuItemDto, { price })).toEqual([]);
  });

  it.each([
    '-5',
    '1.5',
    '1e3',
    ' 5',
    '+7',
    '',
    '9999999999',
    '99999999999',
    '5900.00',
  ])('rejects %p', async (price) => {
    expect(await errorsOf(CreateMenuItemDto, { ...validItem, price })).toEqual([
      'price',
    ]);
    expect(await errorsOf(UpdateMenuItemDto, { price })).toEqual(['price']);
  });

  it('accepts a numeric JSON price', async () => {
    expect(
      await errorsOf(CreateMenuItemDto, { ...validItem, price: 5900 }),
    ).toEqual([]);
  });

  it('rejects a negative numeric JSON price', async () => {
    expect(
      await errorsOf(CreateMenuItemDto, { ...validItem, price: -5 }),
    ).toEqual(['price']);
  });
});

describe('modifier option priceDelta validation', () => {
  it.each(['0', '500', '-500', '999999999', '-999999999'])(
    'accepts %s',
    async (priceDelta) => {
      expect(
        await errorsOf(CreateModifierOptionDto, { name: 'Palta', priceDelta }),
      ).toEqual([]);
      expect(await errorsOf(UpdateModifierOptionDto, { priceDelta })).toEqual(
        [],
      );
    },
  );

  it.each(['1.5', '1e3', '--5', '+5', '', '9999999999', '1'.repeat(30)])(
    'rejects %p',
    async (priceDelta) => {
      expect(
        await errorsOf(CreateModifierOptionDto, { name: 'Palta', priceDelta }),
      ).toEqual(['priceDelta']);
      expect(await errorsOf(UpdateModifierOptionDto, { priceDelta })).toEqual([
        'priceDelta',
      ]);
    },
  );

  it('keeps priceDelta optional', async () => {
    expect(await errorsOf(CreateModifierOptionDto, { name: 'Palta' })).toEqual(
      [],
    );
  });
});

describe('clearing optional item text', () => {
  it.each([
    ['empty string', ''],
    ['null', null],
  ])('accepts %s for description and sku on update', async (_label, value) => {
    expect(
      await errorsOf(UpdateMenuItemDto, { description: value, sku: value }),
    ).toEqual([]);
  });
});

describe('integer bounds', () => {
  it('rejects sortOrder above the maximum and accepts the maximum', async () => {
    expect(
      await errorsOf(CreateMenuCategoryDto, {
        name: 'Fondos',
        sortOrder: 100000,
      }),
    ).toEqual([]);
    expect(
      await errorsOf(CreateMenuCategoryDto, {
        name: 'Fondos',
        sortOrder: 2147483648,
      }),
    ).toEqual(['sortOrder']);
    expect(
      await errorsOf(UpdateMenuItemDto, { sortOrder: 2147483648 }),
    ).toEqual(['sortOrder']);
    expect(
      await errorsOf(UpdateModifierOptionDto, { sortOrder: 100001 }),
    ).toEqual(['sortOrder']);
  });

  it('rejects minSelect and maxSelect above 50', async () => {
    const base = { branchId: UUID, name: 'Punto', selectionType: 'ONE' };

    expect(
      await errorsOf(CreateModifierGroupDto, { ...base, minSelect: 50 }),
    ).toEqual([]);
    expect(
      await errorsOf(CreateModifierGroupDto, { ...base, minSelect: 51 }),
    ).toEqual(['minSelect']);
    expect(await errorsOf(UpdateModifierGroupDto, { maxSelect: 51 })).toEqual([
      'maxSelect',
    ]);
  });
});

describe('required names', () => {
  const blanks = ['', '   ', '\t\n'];

  it.each(blanks)('rejects blank %p on every create DTO', async (name) => {
    expect(await errorsOf(CreateMenuItemDto, { ...validItem, name })).toEqual([
      'name',
    ]);
    expect(
      await errorsOf(CreateModifierGroupDto, {
        branchId: UUID,
        name,
        selectionType: 'ONE',
      }),
    ).toEqual(['name']);
    expect(await errorsOf(CreateModifierOptionDto, { name })).toEqual(['name']);
    expect(
      await errorsOf(CreatePreparationStationDto, {
        branchId: UUID,
        name,
        stationType: 'KITCHEN',
      }),
    ).toEqual(['name']);
    expect(
      await errorsOf(CreateMenuDto, {
        branchId: UUID,
        name,
        defaultLanguage: 'es',
      }),
    ).toEqual(['name']);
    expect(await errorsOf(UpsertCategoryTranslationDto, { name })).toEqual([
      'name',
    ]);
    expect(await errorsOf(UpsertItemTranslationDto, { name })).toEqual([
      'name',
    ]);
    expect(await errorsOf(UpsertModifierTranslationDto, { name })).toEqual([
      'name',
    ]);
  });

  it.each(blanks)('rejects blank %p on every update DTO', async (name) => {
    expect(await errorsOf(UpdateMenuItemDto, { name })).toEqual(['name']);
    expect(await errorsOf(UpdateModifierGroupDto, { name })).toEqual(['name']);
    expect(await errorsOf(UpdateModifierOptionDto, { name })).toEqual(['name']);
    expect(await errorsOf(UpdatePreparationStationDto, { name })).toEqual([
      'name',
    ]);
  });

  it('accepts a boolean confirm on station updates', async () => {
    expect(
      await errorsOf(UpdatePreparationStationDto, {
        status: 'INACTIVE',
        confirm: true,
      }),
    ).toEqual([]);
  });

  it('keeps names optional on update DTOs', async () => {
    expect(await errorsOf(UpdateMenuItemDto, { price: '100' })).toEqual([]);
    expect(
      await errorsOf(UpdatePreparationStationDto, { status: 'INACTIVE' }),
    ).toEqual([]);
  });

  it('trims names before the length check', async () => {
    const instance = plainToInstance(CreateMenuItemDto, {
      ...validItem,
      name: '  Pisco Sour  ',
    });

    expect(instance.name).toBe('Pisco Sour');
    expect(
      await errorsOf(CreateMenuItemDto, {
        ...validItem,
        name: `  ${'a'.repeat(120)}  `,
      }),
    ).toEqual([]);
    expect(
      await errorsOf(CreateMenuItemDto, {
        ...validItem,
        name: 'a'.repeat(121),
      }),
    ).toEqual(['name']);
  });

  it('restricts the menu default language to es and en', async () => {
    const base = { branchId: UUID, name: 'Carta' };

    expect(
      await errorsOf(CreateMenuDto, { ...base, defaultLanguage: 'en' }),
    ).toEqual([]);
    expect(
      await errorsOf(CreateMenuDto, { ...base, defaultLanguage: 'zz' }),
    ).toEqual(['defaultLanguage']);
  });
});

describe('UpdateMenuItemDto menuCategoryId', () => {
  it('accepts a uuid and rejects anything else', async () => {
    expect(await errorsOf(UpdateMenuItemDto, { menuCategoryId: UUID })).toEqual(
      [],
    );
    expect(
      await errorsOf(UpdateMenuItemDto, { menuCategoryId: 'fondos' }),
    ).toEqual(['menuCategoryId']);
  });
});

describe('delete query flags', () => {
  it('only accepts true or false', async () => {
    expect(await errorsOf(DeleteMenuCategoryQueryDto, {})).toEqual([]);
    expect(
      await errorsOf(DeleteMenuCategoryQueryDto, { cascade: 'true' }),
    ).toEqual([]);
    expect(
      await errorsOf(DeleteMenuCategoryQueryDto, { cascade: 'yes' }),
    ).toEqual(['cascade']);
    expect(
      await errorsOf(DeleteModifierGroupQueryDto, { detach: 'false' }),
    ).toEqual([]);
    expect(
      await errorsOf(DeleteModifierGroupQueryDto, { detach: '1' }),
    ).toEqual(['detach']);
  });
});

describe('menu item dietary tags validation', () => {
  it('accepts every allowed tag, an empty list and a missing field', async () => {
    const all = [
      'GLUTEN',
      'LACTOSE',
      'NUTS',
      'EGG',
      'SEAFOOD',
      'VEGETARIAN',
      'VEGAN',
      'SPICY',
    ];

    expect(
      await errorsOf(CreateMenuItemDto, { ...validItem, dietaryTags: all }),
    ).toEqual([]);
    expect(
      await errorsOf(CreateMenuItemDto, { ...validItem, dietaryTags: [] }),
    ).toEqual([]);
    expect(await errorsOf(CreateMenuItemDto, validItem)).toEqual([]);
    expect(await errorsOf(UpdateMenuItemDto, { dietaryTags: all })).toEqual([]);
    expect(await errorsOf(UpdateMenuItemDto, { dietaryTags: [] })).toEqual([]);
  });

  it.each([
    ['an unknown tag', ['KOSHER']],
    ['a lowercase tag', ['vegan']],
    ['duplicates', ['VEGAN', 'VEGAN']],
    ['more than eight tags', Array.from({ length: 9 }, (_, i) => `T${i}`)],
    ['a non array value', 'VEGAN'],
  ])('rejects %s', async (_label, dietaryTags) => {
    expect(
      await errorsOf(CreateMenuItemDto, { ...validItem, dietaryTags }),
    ).toEqual(['dietaryTags']);
    expect(await errorsOf(UpdateMenuItemDto, { dietaryTags })).toEqual([
      'dietaryTags',
    ]);
  });

  it('limits modifier translation names to 120 characters and rejects extra fields', async () => {
    expect(
      await errorsOf(UpsertModifierTranslationDto, { name: 'a'.repeat(120) }),
    ).toEqual([]);
    expect(
      await errorsOf(UpsertModifierTranslationDto, { name: 'a'.repeat(121) }),
    ).toEqual(['name']);
    expect(
      await errorsOf(UpsertModifierTranslationDto, { name: 'x', foo: 1 }),
    ).toEqual(['foo']);
  });
});
