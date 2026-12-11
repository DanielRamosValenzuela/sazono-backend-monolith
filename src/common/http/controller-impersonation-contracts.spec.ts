import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ForbiddenException,
  RequestMethod,
  type ExecutionContext,
  type Type,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  ALLOW_IMPERSONATION_WRITE_KEY,
  NO_IMPERSONATION_KEY,
} from '../../modules/auth/decorators/impersonation.decorators';
import { REQUIRED_PROFILE_TYPE_KEY } from '../../modules/auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../modules/auth/dto/login.dto';
import { JwtAuthGuard } from '../../modules/auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../modules/auth/guards/profile-type.guard';
import type { JwtPayload } from '../../modules/auth/interfaces/jwt-payload.interface';

type ControllerClass = Type<object>;
type Route = {
  controller: ControllerClass;
  controllerFile: string;
  method: string;
  key: string;
  httpMethod: string;
  handler: () => unknown;
  guards: unknown[];
  profileType: LoginProfileType | undefined;
};

const MODULES_DIR = join(__dirname, '..', '..', 'modules');
const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';
const SUPPORT_TOKEN: JwtPayload = {
  sub: 'auth-admin-1',
  profileType: LoginProfileType.STAFF,
  profileId: SESSION_ID,
  restaurantId: '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11',
  sid: SESSION_ID,
  imp: { sessionId: SESSION_ID, platformAdminId: ADMIN_ID },
};

const NO_IMPERSONATION_ROUTES: Record<string, 'always' | 'csv'> = {
  'DeviceTokensController.getSound': 'always',
  'MenuTransferController.exportMenu': 'always',
  'ReportsCashController.getCashSessions': 'csv',
  'ReportsController.getPayments': 'csv',
  'ReportsController.getRefunds': 'csv',
  'ReportsController.getSalesByHierarchy': 'csv',
  'ReportsController.getSalesByOrder': 'csv',
  'ReportsDiscountsController.getDiscounts': 'csv',
  'ReportsInsightsController.getOpenTabs': 'csv',
  'ReportsInsightsController.getSalesByMethod': 'csv',
  'ReportsInsightsController.getSalesByStaff': 'csv',
  'ReportsInsightsController.getSalesByTime': 'csv',
  'ReportsInsightsController.getSummaryKpis': 'csv',
  'ReportsInsightsController.getTips': 'csv',
  'ReportsWasteController.getWaste': 'csv',
  'RestaurantAnalyticsController.getSummary': 'csv',
  'TaxDocumentsController.pdf': 'always',
  'TerminalChargesController.get': 'always',
};

const JWT_ONLY_ROUTES = [
  'AuthController.changePassword',
  'AuthController.logoutAll',
  'AuthController.me',
  'AuthController.removeAvatar',
  'AuthController.setPin',
  'AuthController.updateMe',
  'AuthController.uploadAvatar',
];

function controllerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      return controllerFiles(path);
    }

    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

function loadRoutes(): Route[] {
  return controllerFiles(MODULES_DIR).flatMap((file) =>
    Object.values(jest.requireActual<Record<string, unknown>>(file))
      .filter(
        (value): value is ControllerClass =>
          typeof value === 'function' &&
          Reflect.getMetadata('path', value) !== undefined,
      )
      .flatMap((controller) =>
        Object.getOwnPropertyNames(controller.prototype).flatMap((method) => {
          const handler = (
            controller.prototype as Record<string, () => unknown>
          )[method];
          const requestMethod = Reflect.getMetadata('method', handler) as
            RequestMethod | undefined;

          if (method === 'constructor' || requestMethod === undefined) {
            return [];
          }

          const classGuards = (Reflect.getMetadata('__guards__', controller) ??
            []) as unknown[];
          const methodGuards = (Reflect.getMetadata('__guards__', handler) ??
            []) as unknown[];

          return [
            {
              controller,
              controllerFile: file,
              method,
              key: `${controller.name}.${method}`,
              httpMethod: RequestMethod[requestMethod],
              handler,
              guards: [...classGuards, ...methodGuards],
              profileType: (Reflect.getMetadata(
                REQUIRED_PROFILE_TYPE_KEY,
                handler,
              ) ??
                Reflect.getMetadata(REQUIRED_PROFILE_TYPE_KEY, controller)) as
                LoginProfileType | undefined,
            },
          ];
        }),
      ),
  );
}

function contextOf(route: Route, query: Record<string, unknown> = {}) {
  return {
    getHandler: () => route.handler,
    getClass: () => route.controller,
    switchToHttp: () => ({
      getRequest: () => ({ method: route.httpMethod, query }),
    }),
  } as unknown as ExecutionContext;
}

function streamableGetHandlers(): string[] {
  return controllerFiles(MODULES_DIR).flatMap((file) => {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const found: string[] = [];
    let currentClass = '';

    for (let index = 0; index < lines.length; index += 1) {
      const classMatch = /^export class (\w+)/.exec(lines[index]);

      if (classMatch) {
        currentClass = classMatch[1];
      }

      if (!lines[index].startsWith('  @Get(')) {
        continue;
      }

      let end = lines.length;

      for (let next = index + 1; next < lines.length; next += 1) {
        if (/^ {2}@(Get|Post|Put|Patch|Delete)\(/.test(lines[next])) {
          end = next;
          break;
        }
      }

      const chunk = lines.slice(index, end);
      const name = chunk
        .map((line) => /^ {2}(?:async )?(\w+)\(/.exec(line)?.[1])
        .find((value) => value !== undefined);

      if (name && chunk.some((line) => /Promise<.*StreamableFile/.test(line))) {
        found.push(`${currentClass}.${name}`);
      }
    }

    return found;
  });
}

describe('controller impersonation contracts', () => {
  const routes = loadRoutes();
  const reflector = new Reflector();
  const policyOf = (route: Route) =>
    reflector.getAllAndOverride<string | undefined>(NO_IMPERSONATION_KEY, [
      route.handler,
      route.controller,
    ]);

  it('loads the controllers', () => {
    expect(routes.length).toBeGreaterThan(100);
  });

  it('blocks exactly the reviewed risky reads for support tokens', () => {
    const declared = Object.fromEntries(
      routes
        .filter((route) => policyOf(route) !== undefined)
        .map((route) => [route.key, policyOf(route)])
        .sort(([a], [b]) => (a as string).localeCompare(b as string)),
    );

    expect(declared).toEqual(NO_IMPERSONATION_ROUTES);
  });

  it('only declares NoImpersonation on GET routes of staff profile tokens', () => {
    for (const route of routes.filter((item) => policyOf(item) !== undefined)) {
      expect(route.httpMethod).toBe('GET');
      expect(route.profileType).toBe(LoginProfileType.STAFF);
      expect(route.guards).toContain(JwtAuthGuard);
    }
  });

  it('declares an imp policy on every staff GET that returns a StreamableFile', () => {
    const streamable = streamableGetHandlers();
    const staffStreamable = streamable.filter((key) =>
      routes.some(
        (route) =>
          route.key === key && route.profileType === LoginProfileType.STAFF,
      ),
    );
    const undeclared = staffStreamable.filter((key) => {
      const route = routes.find((item) => item.key === key);

      return !route || policyOf(route) === undefined;
    });

    expect(staffStreamable.length).toBeGreaterThanOrEqual(15);
    expect(undeclared).toEqual([]);
  });

  it('csv scoped routes are exactly the ones that take a format=csv query', () => {
    const csvRoutes = Object.entries(NO_IMPERSONATION_ROUTES)
      .filter(([, scope]) => scope === 'csv')
      .map(([key]) => key);
    const streamable = new Set(streamableGetHandlers());

    for (const key of csvRoutes) {
      expect(streamable.has(key)).toBe(true);
    }
  });

  it('allows a write with a support token on one handler only: ending the session', () => {
    const writable = routes
      .filter(
        (route) =>
          Reflect.getMetadata(ALLOW_IMPERSONATION_WRITE_KEY, route.handler) ===
          true,
      )
      .map((route) => ({ key: route.key, method: route.httpMethod }));

    expect(writable).toEqual([
      { key: 'SupportSessionsController.endCurrent', method: 'POST' },
    ]);
  });

  it('rejects every write route that uses the JWT guard when the token is a support token', () => {
    const guard = new JwtAuthGuard(reflector);
    const writes = routes.filter(
      (route) =>
        route.guards.includes(JwtAuthGuard) &&
        !['GET', 'HEAD'].includes(route.httpMethod) &&
        route.key !== 'SupportSessionsController.endCurrent',
    );

    expect(writes.length).toBeGreaterThan(80);

    for (const route of writes) {
      let caught: unknown;

      try {
        guard.handleRequest(null, SUPPORT_TOKEN, undefined, contextOf(route));
      } catch (error) {
        caught = error;
      }

      const code = (
        (caught as ForbiddenException | undefined)?.getResponse() as
          { code?: string } | undefined
      )?.code;

      expect([route.key, code]).toEqual([route.key, 'IMPERSONATION_READ_ONLY']);
    }
  });

  it('keeps JWT only routes (no profile type) down to auth self service', () => {
    const jwtOnly = routes
      .filter(
        (route) =>
          route.guards.includes(JwtAuthGuard) &&
          route.profileType === undefined,
      )
      .map((route) => route.key)
      .sort();

    expect(jwtOnly).toEqual(JWT_ONLY_ROUTES);
  });

  it('a support token (profile type staff) cannot reach any platform_admin route', () => {
    const profileGuard = new ProfileTypeGuard(reflector);
    const platformRoutes = routes.filter(
      (route) => route.profileType === LoginProfileType.PLATFORM_ADMIN,
    );

    expect(platformRoutes.length).toBeGreaterThanOrEqual(20);

    for (const route of platformRoutes) {
      expect(route.guards).toContain(JwtAuthGuard);
      expect(route.guards).toContain(ProfileTypeGuard);

      const context = {
        getHandler: () => route.handler,
        getClass: () => route.controller,
        switchToHttp: () => ({
          getRequest: () => ({
            method: route.httpMethod,
            query: {},
            user: SUPPORT_TOKEN,
          }),
        }),
      } as unknown as ExecutionContext;

      let rejected = false;

      try {
        profileGuard.canActivate(context);
      } catch (error) {
        rejected = error instanceof ForbiddenException;
      }

      expect([route.key, rejected]).toEqual([route.key, true]);
    }
  });
});
