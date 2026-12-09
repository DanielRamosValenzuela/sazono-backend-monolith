import { Prisma } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import { createTestApp, type TestApp } from './create-test-app';

const ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const WRITE_METHODS = [
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
];
const END_CURRENT = 'POST /api/v1/support-sessions/current/end';
const OWN_AUTH_PREFIXES = ['/api/v1/print/device/', '/api/v1/webhooks/'];

type Layer = { route?: { path: unknown; methods: Record<string, boolean> } };

type RouteKey = { method: string; path: string; url: string };

const lowerFirst = (value: string) =>
  value.charAt(0).toLowerCase() + value.slice(1);

function registeredRoutes(testApp: TestApp): RouteKey[] {
  const instance = testApp.app.getHttpAdapter().getInstance() as {
    router: { stack: Layer[] };
  };
  const seen = new Set<string>();
  const routes: RouteKey[] = [];

  for (const layer of instance.router.stack) {
    const route = layer.route;

    if (!route || typeof route.path !== 'string') {
      continue;
    }

    for (const method of Object.keys(route.methods)) {
      const key = `${method.toUpperCase()} ${route.path}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      routes.push({
        method: method.toUpperCase(),
        path: route.path,
        url: route.path.replace(/:\w+/g, ID),
      });
    }
  }

  return routes;
}

describe('sesion de soporte: barrido de todas las rutas registradas', () => {
  let testApp: TestApp;
  let server: App;
  let routes: RouteKey[];
  let protectedRoutes: RouteKey[];
  let ownAuthRoutes: RouteKey[];
  let writeSpies: jest.Mock[];
  let rawWrite: jest.Mock;
  let impToken: string;

  const resetSpies = () => {
    for (const spy of writeSpies) {
      spy.mockClear();
    }

    rawWrite.mockClear();
    testApp.prisma.supportSession.findFirst.mockClear();
    testApp.prisma.staffUser.findFirst.mockClear();
  };
  const writeCalls = () =>
    writeSpies.reduce((total, spy) => total + spy.mock.calls.length, 0) +
    rawWrite.mock.calls.length;
  const send = (method: string, url: string, token?: string) => {
    const agent = request(server);
    const call = (
      {
        GET: () => agent.get(url),
        HEAD: () => agent.head(url),
        POST: () => agent.post(url).send({}),
        PUT: () => agent.put(url).send({}),
        PATCH: () => agent.patch(url).send({}),
        DELETE: () => agent.delete(url),
        OPTIONS: () => agent.options(url),
      } as Record<string, () => request.Test>
    )[method]();

    return (
      token ? call.set('Authorization', `Bearer ${token}`) : call
    ).timeout(10_000);
  };

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer() as App;

    const { prisma } = testApp;

    writeSpies = Object.keys(Prisma.ModelName).flatMap((model) =>
      WRITE_METHODS.map((method) => prisma[lowerFirst(model)][method]),
    );
    rawWrite = jest.fn().mockResolvedValue(0);
    Reflect.set(prisma, '$executeRaw', rawWrite);
    Reflect.set(prisma, '$executeRawUnsafe', rawWrite);
    Reflect.set(
      prisma,
      '$transaction',
      jest
        .fn()
        .mockImplementation((callback: (client: unknown) => unknown) =>
          callback(prisma),
        ),
    );
    prisma.supportSession.findFirst.mockResolvedValue({
      id: SESSION_ID,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      platformAdmin: { firstName: 'Camila' },
      restaurant: {
        name: 'Casa Sur',
        slug: 'casa-sur',
        branches: [{ id: ID, name: 'Centro', status: 'ACTIVE' }],
      },
    });
    impToken = testApp.tokenFor({
      profileType: LoginProfileType.STAFF,
      profileId: SESSION_ID,
      restaurantId: RESTAURANT_ID,
      sid: SESSION_ID,
      imp: { sessionId: SESSION_ID, platformAdminId: 'admin-1' },
    });
    routes = registeredRoutes(testApp);

    protectedRoutes = [];
    ownAuthRoutes = [];

    for (const route of routes) {
      if (route.method === 'HEAD' || route.method === 'OPTIONS') {
        continue;
      }

      const anonymous = await send(route.method, route.url).ok(() => true);

      if (anonymous.status === 401) {
        (OWN_AUTH_PREFIXES.some((prefix) => route.path.startsWith(prefix))
          ? ownAuthRoutes
          : protectedRoutes
        ).push(route);
      }
    }
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(resetSpies);

  it('registers the expected surface', () => {
    expect(routes.length).toBeGreaterThan(200);
    expect(protectedRoutes.length).toBeGreaterThan(150);
  });

  it('device and webhook routes authenticate with their own credentials and ignore a support token', async () => {
    expect(ownAuthRoutes.length).toBeGreaterThan(5);

    for (const route of ownAuthRoutes) {
      const response = await send(route.method, route.url, impToken).ok(
        () => true,
      );

      expect([`${route.method} ${route.path}`, response.status]).toEqual([
        `${route.method} ${route.path}`,
        401,
      ]);
    }

    expect(writeCalls()).toBe(0);
  });

  it('never lets a support token write: every protected non GET route answers 403 IMPERSONATION_READ_ONLY without touching the database', async () => {
    const offenders: string[] = [];
    const writes = protectedRoutes.filter(
      (route) =>
        route.method !== 'GET' &&
        `${route.method} ${route.path}` !== END_CURRENT,
    );

    expect(writes.length).toBeGreaterThan(80);

    for (const route of writes) {
      const response = await send(route.method, route.url, impToken).ok(
        () => true,
      );
      const code = (response.body as { code?: string }).code;

      if (response.status !== 403 || code !== 'IMPERSONATION_READ_ONLY') {
        offenders.push(
          `${route.method} ${route.path} -> ${response.status} ${code}`,
        );
      }
    }

    expect(offenders).toEqual([]);
    expect(writeCalls()).toBe(0);
    expect(testApp.prisma.supportSession.findFirst).not.toHaveBeenCalled();
  });

  it('GET and HEAD with a support token never reach a prisma write, a raw write or the staff tables', async () => {
    const offenders: string[] = [];
    const reads = protectedRoutes.filter((route) => route.method === 'GET');

    expect(reads.length).toBeGreaterThan(60);

    for (const route of reads) {
      for (const method of ['GET', 'HEAD']) {
        resetSpies();
        testApp.prisma.staffUser.findFirst.mockClear();

        await send(method, route.url, impToken).ok(() => true);

        if (writeCalls() > 0) {
          offenders.push(`${method} ${route.path} wrote`);
        }

        if (testApp.prisma.staffUser.findFirst.mock.calls.length > 0) {
          offenders.push(`${method} ${route.path} read staff_users`);
        }
      }
    }

    expect(offenders).toEqual([]);
  }, 120_000);

  it('OPTIONS never runs a handler or a guard that touches the database', async () => {
    for (const route of routes) {
      await send('OPTIONS', route.url, impToken).ok(() => true);
    }

    expect(writeCalls()).toBe(0);
    expect(testApp.prisma.staffUser.findFirst).not.toHaveBeenCalled();
    expect(testApp.prisma.supportSession.findFirst).not.toHaveBeenCalled();
  });

  it('a method override header cannot turn a GET into a write for a support token', async () => {
    const writes = protectedRoutes.filter((route) => route.method === 'POST');

    for (const route of writes.slice(0, 40)) {
      await request(server)
        .get(route.url)
        .set('Authorization', `Bearer ${impToken}`)
        .set('X-HTTP-Method-Override', 'POST')
        .ok(() => true);
    }

    expect(writeCalls()).toBe(0);
  });
});
