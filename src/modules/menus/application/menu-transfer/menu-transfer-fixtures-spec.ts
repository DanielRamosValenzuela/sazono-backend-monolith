const date = new Date('2026-01-01T00:00:00.000Z');

export const sourceMenuFixture = (patch: Record<string, unknown> = {}) => ({
  id: 'menu-1',
  branchId: 'branch-1',
  name: 'Carta Verano Ñandú',
  status: 'PUBLISHED',
  version: 4,
  defaultLanguage: 'es',
  publishedAt: date,
  branch: { name: 'Sucursal Centro' },
  categories: [
    {
      id: 'cat-1',
      menuId: 'menu-1',
      name: 'Fondos',
      sortOrder: 0,
      status: 'ACTIVE',
      parentId: null,
      items: [
        {
          id: 'item-1',
          menuCategoryId: 'cat-1',
          name: 'Lomo',
          description: 'Con papas',
          price: { toString: () => '12500.00' },
          sku: 'L-1',
          itemType: 'FOOD',
          preparationStationId: 'st-1',
          isAvailable: true,
          dietaryTags: [],
          sortOrder: 0,
          preparationStation: { name: 'Cocina', stationType: 'KITCHEN' },
          media: [{ id: 'media-1', url: 'https://x/y.webp', sortOrder: 0 }],
          modifierGroups: [
            {
              sortOrder: 0,
              modifierGroup: {
                id: 'group-1',
                name: 'Punto',
                selectionType: 'ONE',
                minSelect: 1,
                maxSelect: 1,
                isRequired: true,
                sortOrder: 0,
                options: [
                  {
                    id: 'option-1',
                    name: 'Medio',
                    priceDelta: { toString: () => '0.00' },
                    isAvailable: true,
                    sortOrder: 0,
                    imageUrl: null,
                    createdAt: date,
                    childGroups: [],
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  ],
  ...patch,
});
