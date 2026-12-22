import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { ParseUUIDPipe, RequestMethod } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { getMetadataStorage } from 'class-validator';

import { REQUIRED_PROFILE_TYPE_KEY } from '../../modules/auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import { JwtAuthGuard } from '../../modules/auth/guards/jwt-auth.guard';
import { PlatformOwnerGuard } from '../../modules/auth/guards/platform-owner.guard';
import { ProfileTypeGuard } from '../../modules/auth/guards/profile-type.guard';

type RouteArgument = { index: number; data?: unknown; pipes?: unknown[] };
type ControllerClass = { name: string; prototype: object };
type DtoClass = { name: string; prototype: object };

const MODULES_DIR = join(__dirname, '..', '..', 'modules');

function controllerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      return controllerFiles(path);
    }

    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

function loadControllers(): ControllerClass[] {
  return controllerFiles(MODULES_DIR).flatMap((file) =>
    Object.values(jest.requireActual<Record<string, unknown>>(file)).filter(
      (value): value is ControllerClass =>
        typeof value === 'function' &&
        Reflect.getMetadata('path', value) !== undefined,
    ),
  );
}

function routeArguments(controller: ControllerClass, paramtype: number) {
  return Object.getOwnPropertyNames(controller.prototype).flatMap((method) => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      controller,
      method,
    ) as Record<string, RouteArgument> | undefined;

    return Object.entries(args ?? {})
      .filter(([key]) => key.startsWith(`${paramtype}:`))
      .map(([, arg]) => ({ method, arg }));
  });
}

function routeMethods(controller: ControllerClass): string[] {
  return Object.getOwnPropertyNames(controller.prototype).filter(
    (method) =>
      method !== 'constructor' &&
      Reflect.getMetadata(
        'method',
        (controller.prototype as Record<string, object>)[method],
      ) !== undefined,
  );
}

function routeGuards(controller: ControllerClass, method: string): unknown[] {
  const classGuards = (Reflect.getMetadata('__guards__', controller) ??
    []) as unknown[];
  const methodGuards = (Reflect.getMetadata(
    '__guards__',
    (controller.prototype as Record<string, object>)[method],
  ) ?? []) as unknown[];

  return [...classGuards, ...methodGuards];
}

function httpMethod(controller: ControllerClass, method: string) {
  return Reflect.getMetadata(
    'method',
    (controller.prototype as Record<string, object>)[method],
  ) as RequestMethod;
}

function requiredProfileType(controller: ControllerClass, method: string) {
  return (Reflect.getMetadata(
    REQUIRED_PROFILE_TYPE_KEY,
    (controller.prototype as Record<string, object>)[method],
  ) ?? Reflect.getMetadata(REQUIRED_PROFILE_TYPE_KEY, controller)) as
    LoginProfileType | undefined;
}

function usesParseUuidPipe(pipes: unknown[] = []) {
  return pipes.some(
    (pipe) => pipe === ParseUUIDPipe || pipe instanceof ParseUUIDPipe,
  );
}

function validatedProperties(dto: DtoClass): string[] {
  return getMetadataStorage()
    .getTargetValidationMetadatas(
      dto as never,
      undefined as never,
      false,
      false,
    )
    .map((metadata) => metadata.propertyName);
}

function documentedProperties(dto: DtoClass): string[] {
  const entries = (Reflect.getMetadata(
    'swagger/apiModelPropertiesArray',
    dto.prototype,
  ) ?? []) as string[];

  return entries.map((entry) => entry.replace(/^:/, ''));
}

describe('controller contracts', () => {
  const controllers = loadControllers();

  it('validates every path param named *Id with ParseUUIDPipe', () => {
    const missing = controllers.flatMap((controller) =>
      routeArguments(controller, RouteParamtypes.PARAM)
        .filter(
          ({ arg }) =>
            typeof arg.data === 'string' &&
            arg.data.endsWith('Id') &&
            !usesParseUuidPipe(arg.pipes),
        )
        .map(
          ({ method, arg }) =>
            `${controller.name}.${method}(${String(arg.data)})`,
        ),
    );

    expect(controllers.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('documents every validated query dto property in OpenAPI', () => {
    const undocumented = controllers.flatMap((controller) =>
      routeArguments(controller, RouteParamtypes.QUERY)
        .filter(({ arg }) => arg.data === undefined)
        .flatMap(({ method, arg }) => {
          const types = Reflect.getMetadata(
            'design:paramtypes',
            controller.prototype,
            method,
          ) as DtoClass[] | undefined;
          const dto = types?.[arg.index];

          if (!dto || dto === Object) {
            return [];
          }

          const documented = documentedProperties(dto);

          return [...new Set(validatedProperties(dto))]
            .filter((property) => !documented.includes(property))
            .map((property) => `${dto.name}.${property}`);
        }),
    );

    expect(undocumented).toEqual([]);
  });

  describe('platform roles', () => {
    const OWNER_ONLY = [
      'LeadsController.updateStatus',
      'PlatformAdminsController.create',
      'PlatformAdminsController.list',
      'PlatformAdminsController.update',
      'PlatformSettingsController.update',
      'PlatformStatementsController.detail',
      'PlatformStatementsController.export',
      'PlatformStatementsController.finalize',
      'PlatformStatementsController.list',
      'PlatformStatementsController.reissue',
      'PlatformStatementsController.updateStatus',
      'PlatformSupportSessionsController.list',
      'RestaurantStaffCredentialsController.resetPassword',
      'RestaurantsController.bootstrap',
      'RestaurantsController.setPlatformFee',
      'RestaurantsController.updateRestaurant',
    ];
    const SUPPORT_CAN_USE = [
      'LeadsController.list',
      'LeadsController.summary',
      'PlatformSettingsController.history',
      'PlatformSettingsController.list',
      'PlatformSettingsController.systemStatus',
      'PlatformSupportSessionsController.end',
      'PlatformSupportSessionsController.listMine',
      'PlatformSupportSessionsController.start',
      'RestaurantInsightsController.getAttention',
      'RestaurantInsightsController.getFeeSummary',
      'RestaurantInsightsController.listActivity',
      'RestaurantsController.getPlatformMetrics',
      'RestaurantsController.getRestaurantDetail',
      'RestaurantsController.listRestaurants',
    ];
    const SUPPORT_WRITES = [
      'PlatformSupportSessionsController.end',
      'PlatformSupportSessionsController.start',
    ];
    const classified = controllers.flatMap((controller) =>
      routeMethods(controller).map((method) => ({
        controller,
        method,
        key: `${controller.name}.${method}`,
        guards: routeGuards(controller, method),
      })),
    );
    const platformRoutes = classified.filter(
      ({ controller, method }) =>
        requiredProfileType(controller, method) ===
        LoginProfileType.PLATFORM_ADMIN,
    );

    it('limits PlatformOwnerGuard to the money and tenant-changing routes', () => {
      const ownerOnly = platformRoutes
        .filter(({ guards }) => guards.includes(PlatformOwnerGuard))
        .map(({ key }) => key)
        .sort();
      const supportCanUse = platformRoutes
        .filter(({ guards }) => !guards.includes(PlatformOwnerGuard))
        .map(({ key }) => key)
        .sort();

      expect(ownerOnly).toEqual(OWNER_ONLY);
      expect(supportCanUse).toEqual(SUPPORT_CAN_USE);
    });

    it('lets SUPPORT write only through the explicit SUPPORT_WRITES list', () => {
      const supportWrites = platformRoutes
        .filter(
          ({ controller, method, guards }) =>
            !guards.includes(PlatformOwnerGuard) &&
            httpMethod(controller, method) !== RequestMethod.GET,
        )
        .map(({ key }) => key)
        .sort();

      expect(supportWrites).toEqual(SUPPORT_WRITES);
      expect(SUPPORT_WRITES.every((key) => SUPPORT_CAN_USE.includes(key))).toBe(
        true,
      );
    });

    it('runs PlatformOwnerGuard after JwtAuthGuard and ProfileTypeGuard, once, on platform_admin routes only', () => {
      const guarded = classified.filter(({ guards }) =>
        guards.includes(PlatformOwnerGuard),
      );

      expect(guarded.length).toBeGreaterThan(0);

      for (const { controller, method, guards } of guarded) {
        const owner = guards.indexOf(PlatformOwnerGuard);

        expect(guards.lastIndexOf(PlatformOwnerGuard)).toBe(owner);
        expect(guards.indexOf(JwtAuthGuard)).toBeGreaterThanOrEqual(0);
        expect(guards.indexOf(JwtAuthGuard)).toBeLessThan(owner);
        expect(guards.indexOf(ProfileTypeGuard)).toBeGreaterThanOrEqual(0);
        expect(guards.indexOf(ProfileTypeGuard)).toBeLessThan(owner);
        expect(requiredProfileType(controller, method)).toBe(
          LoginProfileType.PLATFORM_ADMIN,
        );
      }
    });
  });
});
