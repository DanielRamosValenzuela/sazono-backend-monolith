import { Prisma } from '@prisma/client';
import type { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';

describe('OrderableMenuItemResolverService', () => {
  const branchSettingsFindUniqueMock = jest.fn();
  const menuItemFindManyMock = jest.fn();
  const prisma = {
    branchSettings: { findUnique: branchSettingsFindUniqueMock },
    menuItem: { findMany: menuItemFindManyMock },
  } as unknown as PrismaService;
  const findClockMock = jest.fn();
  const branchTimezoneService = {
    findClock: findClockMock,
  } as unknown as BranchTimezoneService;
  const service = new OrderableMenuItemResolverService(
    prisma,
    branchTimezoneService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    branchSettingsFindUniqueMock.mockResolvedValue({
      defaultMenu: { id: 'menu-1', status: 'PUBLISHED' },
    });
    findClockMock.mockResolvedValue({
      timeZone: 'America/Santiago',
      businessDayStartHour: 4,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('resolves the category id and the root-to-category path of a nested category', async () => {
    menuItemFindManyMock.mockResolvedValue([
      {
        id: 'latte',
        name: 'Latte',
        price: new Prisma.Decimal(3500),
        isAvailable: true,
        menuCategoryId: 'calientes',
        preparationStationId: 'station-1',
        menuCategory: {
          menuId: 'menu-1',
          id: 'calientes',
          name: 'Bebidas Calientes',
          status: 'ACTIVE',
          parent: { name: 'Cafe', status: 'ACTIVE', parent: null },
        },
        preparationStation: { status: 'ACTIVE' },
        modifierGroups: [],
      },
    ]);

    const [resolved] = await service.resolve('branch-1', [
      { menuItemId: 'latte', quantity: 2 },
    ]);

    expect(resolved).toMatchObject({
      menuItemId: 'latte',
      menuCategoryId: 'calientes',
      categoryPath: ['Cafe', 'Bebidas Calientes'],
    });
  });

  it('rejects an item whose ancestor category is inactive', async () => {
    menuItemFindManyMock.mockResolvedValue([
      {
        id: 'latte',
        name: 'Latte',
        price: new Prisma.Decimal(3500),
        isAvailable: true,
        menuCategoryId: 'calientes',
        preparationStationId: 'station-1',
        menuCategory: {
          menuId: 'menu-1',
          id: 'calientes',
          name: 'Bebidas Calientes',
          status: 'ACTIVE',
          parent: { name: 'Cafe', status: 'INACTIVE', parent: null },
        },
        preparationStation: { status: 'ACTIVE' },
        modifierGroups: [],
      },
    ]);

    await expect(
      service.resolve('branch-1', [{ menuItemId: 'latte', quantity: 1 }]),
    ).rejects.toThrow('no esta disponible para ordenar');
  });

  it('resolves a one element path for a root category', async () => {
    menuItemFindManyMock.mockResolvedValue([
      {
        id: 'torta',
        name: 'Torta',
        price: new Prisma.Decimal(2500),
        isAvailable: true,
        menuCategoryId: 'postres',
        preparationStationId: 'station-1',
        menuCategory: {
          menuId: 'menu-1',
          id: 'postres',
          name: 'Postres',
          status: 'ACTIVE',
          parent: null,
        },
        preparationStation: { status: 'ACTIVE' },
        modifierGroups: [],
      },
    ]);

    const [resolved] = await service.resolve('branch-1', [
      { menuItemId: 'torta', quantity: 1 },
    ]);

    expect(resolved.categoryPath).toEqual(['Postres']);
  });

  it('adds the modifier deltas to the unit price, so priceSnapshot already includes them', async () => {
    menuItemFindManyMock.mockResolvedValue([
      {
        id: 'lomo',
        name: 'Lomo saltado',
        price: new Prisma.Decimal(11900),
        isAvailable: true,
        menuCategoryId: 'fondos',
        preparationStationId: 'station-1',
        menuCategory: {
          menuId: 'menu-1',
          id: 'fondos',
          name: 'Fondos',
          status: 'ACTIVE',
          parent: null,
        },
        preparationStation: { status: 'ACTIVE' },
        modifierGroups: [
          {
            modifierGroup: {
              id: 'group-1',
              name: 'Extras',
              minSelect: 0,
              maxSelect: null,
              isRequired: false,
              options: [
                {
                  id: 'option-1',
                  name: 'Papas',
                  priceDelta: new Prisma.Decimal(1500),
                  isAvailable: true,
                },
              ],
            },
          },
        ],
      },
    ]);

    const [resolved] = await service.resolve('branch-1', [
      { menuItemId: 'lomo', quantity: 1, modifierOptionIds: ['option-1'] },
    ]);

    expect(resolved.price).toEqual(new Prisma.Decimal(13400));
  });

  const nestedItem = (papasDelta: number) => [
    {
      id: 'lomo',
      name: 'Lomo saltado',
      price: new Prisma.Decimal(1000),
      isAvailable: true,
      menuCategoryId: 'fondos',
      preparationStationId: 'station-1',
      menuCategory: {
        menuId: 'menu-1',
        id: 'fondos',
        name: 'Fondos',
        status: 'ACTIVE',
        parent: null,
      },
      preparationStation: { status: 'ACTIVE' },
      modifierGroups: [
        {
          modifierGroup: {
            id: 'side',
            name: 'Acompanamiento',
            minSelect: 0,
            maxSelect: null,
            isRequired: false,
            options: [
              {
                id: 'papas',
                name: 'Papas',
                priceDelta: new Prisma.Decimal(papasDelta),
                isAvailable: true,
                childGroups: [
                  {
                    id: 'papas-type',
                    name: 'Tipo de papas',
                    minSelect: 0,
                    maxSelect: 1,
                    isRequired: true,
                    options: [
                      {
                        id: 'duquesa',
                        name: 'Duquesa',
                        priceDelta: new Prisma.Decimal(800),
                        isAvailable: true,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  ];

  it('prices every selected node and exposes the tree metadata', async () => {
    menuItemFindManyMock.mockResolvedValue(nestedItem(1500));

    const [resolved] = await service.resolve('branch-1', [
      {
        menuItemId: 'lomo',
        quantity: 1,
        modifierOptionIds: ['duquesa', 'papas'],
      },
    ]);

    expect(resolved.price).toEqual(new Prisma.Decimal(3300));
    expect(
      resolved.modifiers.map((m) => [m.modifierOptionId, m.depth]),
    ).toEqual([
      ['papas', 1],
      ['duquesa', 2],
    ]);
    expect(resolved.modifiers[1]).toMatchObject({
      parentModifierOptionId: 'papas',
      path: ['Papas', 'Duquesa'],
    });
  });

  it('requires the sub-choice when the parent option is picked and rejects negative totals', async () => {
    menuItemFindManyMock.mockResolvedValue(nestedItem(1500));
    await expect(
      service.resolve('branch-1', [
        { menuItemId: 'lomo', quantity: 1, modifierOptionIds: ['papas'] },
      ]),
    ).rejects.toThrow('Tipo de papas');

    menuItemFindManyMock.mockResolvedValue(nestedItem(-5000));
    await expect(
      service.resolve('branch-1', [
        {
          menuItemId: 'lomo',
          quantity: 1,
          modifierOptionIds: ['papas', 'duquesa'],
        },
      ]),
    ).rejects.toThrow('bajo cero');
  });

  it('looks up the settings and the items together and rejects an item of another menu', async () => {
    menuItemFindManyMock.mockResolvedValue([
      {
        id: 'torta',
        name: 'Torta',
        price: new Prisma.Decimal(3000),
        isAvailable: true,
        menuCategoryId: 'postres',
        preparationStationId: 'station-1',
        menuCategory: {
          menuId: 'menu-2',
          id: 'postres',
          name: 'Postres',
          status: 'ACTIVE',
          parent: null,
        },
        preparationStation: { status: 'ACTIVE' },
        modifierGroups: [],
      },
    ]);

    await expect(
      service.resolve('branch-1', [{ menuItemId: 'torta', quantity: 1 }]),
    ).rejects.toThrow('no pertenece a la carta publicada');
    expect(branchSettingsFindUniqueMock).toHaveBeenCalledTimes(1);
    expect(menuItemFindManyMock).toHaveBeenCalledTimes(1);
    expect(menuItemFindManyMock.mock.calls[0][0].where).toEqual({
      id: { in: ['torta'] },
    });
  });

  describe('category schedule windows', () => {
    const breakfast = { days: null, from: '07:00', until: '12:00' };
    const itemIn = (
      category: Record<string, unknown>,
      name = 'Tostada',
      id = 'tostada',
    ) => ({
      id,
      name,
      price: new Prisma.Decimal(1000),
      isAvailable: true,
      menuCategoryId: 'cat',
      preparationStationId: 'station-1',
      menuCategory: {
        menuId: 'menu-1',
        id: 'cat',
        name: 'Categoria',
        status: 'ACTIVE',
        availability: null,
        parent: null,
        ...category,
      },
      preparationStation: { status: 'ACTIVE' },
      modifierGroups: [],
    });
    const setNow = (iso: string) => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date(iso));
    };

    it('accepts an item whose category window is active', async () => {
      setNow('2026-12-07T09:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({ name: 'Desayuno', availability: breakfast }),
      ]);

      const [resolved] = await service.resolve('branch-1', [
        { menuItemId: 'tostada', quantity: 1 },
      ]);

      expect(resolved.menuItemId).toBe('tostada');
    });

    it('rejects an item outside its category window with the extra fields', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({ name: 'Desayuno', availability: breakfast }),
      ]);

      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          code: 'ITEM_OUT_OF_SCHEDULE',
          message: 'El ítem "Tostada" no está disponible en este horario.',
          itemName: 'Tostada',
          categoryName: 'Desayuno',
          nextAvailableAt: '2026-12-08T10:00:00.000Z',
        },
      });
    });

    it('lets the window of an ancestor block the child and names the ancestor', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({
          name: 'Panes',
          parent: {
            id: 'desayuno',
            name: 'Desayuno',
            status: 'ACTIVE',
            availability: breakfast,
            parent: null,
          },
        }),
      ]);

      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({
        response: { code: 'ITEM_OUT_OF_SCHEDULE', categoryName: 'Desayuno' },
      });
    });

    it('lets the window of a grandparent block the grandchild', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({
          name: 'Integrales',
          parent: {
            id: 'panes',
            name: 'Panes',
            status: 'ACTIVE',
            availability: null,
            parent: {
              id: 'desayuno',
              name: 'Desayuno',
              status: 'ACTIVE',
              availability: breakfast,
              parent: null,
            },
          },
        }),
      ]);

      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({
        response: { code: 'ITEM_OUT_OF_SCHEDULE', categoryName: 'Desayuno' },
      });
    });

    it('honors a window that crosses midnight', async () => {
      menuItemFindManyMock.mockResolvedValue([
        itemIn({
          name: 'Noche',
          availability: { days: [5], from: '20:00', until: '02:00' },
        }),
      ]);

      setNow('2026-12-12T01:00:00-03:00');
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).resolves.toHaveLength(1);

      setNow('2026-12-12T03:00:00-03:00');
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({ response: { code: 'ITEM_OUT_OF_SCHEDULE' } });
    });

    it('does not affect a category without a window or with a corrupt one', async () => {
      setNow('2026-12-07T03:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([itemIn({ availability: null })]);
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).resolves.toHaveLength(1);

      menuItemFindManyMock.mockResolvedValue([
        itemIn({ availability: 'basura' }),
      ]);
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).resolves.toHaveLength(1);
    });

    it('rejects the whole order when one item is in a valid category and another is out of its window', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({ id: 'bebidas', name: 'Bebidas' }, 'Jugo', 'jugo'),
        itemIn({ name: 'Desayuno', availability: breakfast }),
      ]);

      await expect(
        service.resolve('branch-1', [
          { menuItemId: 'jugo', quantity: 1 },
          { menuItemId: 'tostada', quantity: 1 },
        ]),
      ).rejects.toMatchObject({ response: { itemName: 'Tostada' } });
    });

    it('falls back to America/Santiago when the clock is missing or has an invalid zone', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({ name: 'Desayuno', availability: breakfast }),
      ]);

      findClockMock.mockResolvedValue(null);
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({ response: { code: 'ITEM_OUT_OF_SCHEDULE' } });

      findClockMock.mockResolvedValue({
        timeZone: 'Mars/Olympus',
        businessDayStartHour: 4,
      });
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({ response: { code: 'ITEM_OUT_OF_SCHEDULE' } });
    });

    it('evaluates the window in the zone of the branch', async () => {
      setNow('2026-12-07T13:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([
        itemIn({ name: 'Desayuno', availability: breakfast }),
      ]);
      findClockMock.mockResolvedValue({
        timeZone: 'Asia/Tokyo',
        businessDayStartHour: 4,
      });

      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).rejects.toMatchObject({ response: { code: 'ITEM_OUT_OF_SCHEDULE' } });

      findClockMock.mockResolvedValue({
        timeZone: 'America/Bogota',
        businessDayStartHour: 4,
      });
      setNow('2026-12-07T09:00:00-05:00');
      await expect(
        service.resolve('branch-1', [{ menuItemId: 'tostada', quantity: 1 }]),
      ).resolves.toHaveLength(1);
    });

    it('keeps price and modifier validation unchanged for an item inside its window', async () => {
      setNow('2026-12-07T09:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue(nestedItem(1500));

      const [resolved] = await service.resolve('branch-1', [
        {
          menuItemId: 'lomo',
          quantity: 2,
          modifierOptionIds: ['duquesa', 'papas'],
        },
      ]);

      expect(resolved.price).toEqual(new Prisma.Decimal(3300));
    });

    it('reads the clock of the branch once, in parallel with the other lookups', async () => {
      setNow('2026-12-07T09:00:00-03:00');
      menuItemFindManyMock.mockResolvedValue([itemIn({})]);

      await service.resolve('branch-1', [
        { menuItemId: 'tostada', quantity: 1 },
        { menuItemId: 'tostada', quantity: 2 },
      ]);

      expect(findClockMock).toHaveBeenCalledTimes(1);
      expect(findClockMock).toHaveBeenCalledWith('branch-1');
    });
  });
});
