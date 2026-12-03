import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MenusController } from './menus.controller';

const getRoutePaths = (): string[] =>
  Object.getOwnPropertyNames(MenusController.prototype)
    .filter((name) => name !== 'constructor')
    .map(
      (name) =>
        Reflect.getMetadata(
          PATH_METADATA,
          MenusController.prototype[name as keyof MenusController],
        ) as string | undefined,
    )
    .filter((path): path is string => path !== undefined);

describe('MenusController route order', () => {
  it('declares literal GET routes before the :menuId parameter route', () => {
    const paths = getRoutePaths();
    const parameterIndex = paths.indexOf(':menuId');

    expect(parameterIndex).toBeGreaterThan(-1);
    expect(paths.indexOf('published')).toBeGreaterThan(-1);
    expect(paths.indexOf('published')).toBeLessThan(parameterIndex);
    expect(paths.indexOf('modifier-groups')).toBeLessThan(parameterIndex);
  });

  it('exposes DELETE routes for items, categories, modifier groups and options', () => {
    const deletes = Object.getOwnPropertyNames(MenusController.prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => {
        const handler =
          MenusController.prototype[name as keyof MenusController];

        return {
          method: Reflect.getMetadata(METHOD_METADATA, handler) as
            number | undefined,
          path: Reflect.getMetadata(PATH_METADATA, handler) as string,
        };
      })
      .filter((route) => route.method === RequestMethod.DELETE)
      .map((route) => route.path);

    expect(deletes).toEqual(
      expect.arrayContaining([
        'items/:menuItemId',
        'categories/:menuCategoryId',
        'modifier-groups/:modifierGroupId',
        'modifier-options/:modifierOptionId',
      ]),
    );
  });
});
