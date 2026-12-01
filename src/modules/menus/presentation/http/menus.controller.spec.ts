import { PATH_METADATA } from '@nestjs/common/constants';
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
});
