import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import type { App } from 'supertest/types';
import {
  BranchStatus,
  PlatformAdminStatus,
  PlatformRole,
  RestaurantStatus,
  Role,
} from '@prisma/client';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import type { JwtPayload } from '../src/modules/auth/interfaces/jwt-payload.interface';
import { createTestApp, type TestApp } from './create-test-app';

const BRANCH_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const BILL_ID = '0f6c1f6e-3b1d-4d57-9a55-6f0d1d6b6a10';
const REFUND_ITEMS_URL = `/api/v1/branches/${BRANCH_ID}/bills/${BILL_ID}/refunds/items`;
const QR_PAY_URL = '/api/v1/qr/tables/unknown-qr-token/bill/payments';

const ACTIVE_RESTAURANT = {
  status: RestaurantStatus.ACTIVE,
  _count: { branches: 1 },
};

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const LEAD_ID = 'c1a2b3c4-d5e6-4f70-8a9b-0c1d2e3f4a5b';

const PLATFORM_ADMINS: Record<
  string,
  { status: PlatformAdminStatus; role: PlatformRole }
> = {
  'admin-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.OWNER,
  },
  'support-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.SUPPORT,
  },
  'demoted-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.SUPPORT,
  },
  'promoted-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.OWNER,
  },
  'disabled-owner-1': {
    status: PlatformAdminStatus.DISABLED,
    role: PlatformRole.OWNER,
  },
};

function staffWithRole(role: Role) {
  return {
    id: 'staff-1',
    restaurantId: 'restaurant-1',
    restaurant: ACTIVE_RESTAURANT,
    branchRoles: [
      { branchId: BRANCH_ID, role, branch: { status: BranchStatus.ACTIVE } },
    ],
  };
}

describe('HTTP integration (sin base de datos real)', () => {
  let testApp: TestApp;
  let server: App;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer() as App;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    testApp.prisma.platformAdmin.findFirst.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.resolve(PLATFORM_ADMINS[where.id] ?? null),
    );
    testApp.prisma.staffUser.findFirst.mockReset();
    testApp.prisma.table.findUnique.mockReset();
    testApp.prisma.bill.findFirst.mockReset();
    testApp.prisma.billItem.findMany.mockReset();
  });

  describe('estado del servicio', () => {
    it('GET / responde el estado fuera del prefijo /api', async () => {
      const response = await request(server).get('/').expect(200);

      expect(response.body).toEqual({
        service: 'sazono-backend-monolith',
        status: 'ok',
      });
    });

    it('GET /api/v1/app-config/staff-app es publico y no bloquea por defecto', async () => {
      const expected = {
        minVersionCode: 0,
        latestVersionName: null,
        downloadUrl: null,
      };

      const anonymous = await request(server)
        .get('/api/v1/app-config/staff-app')
        .expect(200);
      const badToken = await request(server)
        .get('/api/v1/app-config/staff-app')
        .set('Authorization', 'Bearer basura')
        .expect(200);
      const withQuery = await request(server)
        .get('/api/v1/app-config/staff-app?minVersionCode=9')
        .expect(200);

      expect(anonymous.body).toEqual(expected);
      expect(badToken.body).toEqual(expected);
      expect(withQuery.body).toEqual(expected);
    });

    it('una ruta inexistente responde 404', async () => {
      await request(server).get('/api/v1/no-existe').expect(404);
    });
  });

  describe('autenticacion', () => {
    it('una ruta protegida sin token responde 401', async () => {
      await request(server).get(REFUND_ITEMS_URL).expect(401);
    });

    it('un token firmado con otro secreto responde 401', async () => {
      const forged = new JwtService({ secret: 'otro-secreto' }).sign({
        sub: 'auth-user-1',
        profileType: LoginProfileType.STAFF,
        profileId: 'staff-1',
        restaurantId: 'restaurant-1',
      });

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${forged}`)
        .expect(401);
    });

    it('un token basura responde 401', async () => {
      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', 'Bearer no-es-un-jwt')
        .expect(401);
    });
  });

  describe('autorizacion', () => {
    it('un administrador de plataforma no puede usar una ruta de staff (403)', async () => {
      const token = testApp.tokenFor({
        profileType: LoginProfileType.PLATFORM_ADMIN,
        restaurantId: undefined,
      });

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      expect(testApp.prisma.staffUser.findFirst).not.toHaveBeenCalled();
    });

    it('un mesero no puede ver las lineas reembolsables (403)', async () => {
      testApp.prisma.staffUser.findFirst.mockResolvedValue(
        staffWithRole(Role.WAITER),
      );

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(403);
      expect(testApp.prisma.bill.findFirst).not.toHaveBeenCalled();
    });

    it('un cajero de la sucursal si puede (200)', async () => {
      testApp.prisma.staffUser.findFirst.mockResolvedValue(
        staffWithRole(Role.CASHIER),
      );
      testApp.prisma.bill.findFirst.mockResolvedValue({ id: BILL_ID });
      testApp.prisma.billItem.findMany.mockResolvedValue([]);

      const response = await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(200);

      expect(response.body).toEqual({ billId: BILL_ID, items: [] });
    });

    it('un cajero de otra sucursal recibe 403', async () => {
      testApp.prisma.staffUser.findFirst.mockResolvedValue({
        id: 'staff-1',
        restaurantId: 'restaurant-1',
        restaurant: ACTIVE_RESTAURANT,
        branchRoles: [
          {
            branchId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            role: Role.CASHIER,
            branch: { status: BranchStatus.ACTIVE },
          },
        ],
      });

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(403);
    });
  });

  describe('ajustes de plataforma', () => {
    const SETTINGS_URL = '/api/v1/platform/settings';
    const platformToken = () =>
      testApp.tokenFor({
        profileType: LoginProfileType.PLATFORM_ADMIN,
        profileId: 'admin-1',
        restaurantId: undefined,
      });

    it('exige un token de administrador de plataforma', async () => {
      await request(server).get(SETTINGS_URL).expect(401);
      await request(server)
        .get('/api/v1/platform/system-status')
        .set('Authorization', 'Bearer basura')
        .expect(401);
      await request(server)
        .get(SETTINGS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(403);
      await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .send({ changes: [] })
        .expect(403);
    });

    it('lista los ajustes con su origen', async () => {
      const response = await request(server)
        .get(SETTINGS_URL)
        .set('Authorization', `Bearer ${platformToken()}`)
        .expect(200);

      expect(response.body).toMatchObject({ tableMissing: false });
      expect(
        (response.body as { items: Array<{ key: string }> }).items.map(
          (item) => item.key,
        ),
      ).toContain('mail.leadNotifyEmails');
    });

    it('rechaza un cuerpo mal formado y propiedades desconocidas (400)', async () => {
      const auth = `Bearer ${platformToken()}`;

      await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', auth)
        .send({ changes: [] })
        .expect(400);
      await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', auth)
        .send({
          changes: [{ key: 'mail.replyTo', expectedVersion: 0, extra: 1 }],
        })
        .expect(400);
    });

    it('guarda un cambio valido y rechaza uno invalido con su regla', async () => {
      testApp.prisma.platformSetting.findUnique.mockResolvedValue(null);
      testApp.prisma.platformSetting.createMany.mockResolvedValue({ count: 1 });
      Reflect.set(testApp.prisma, '$executeRaw', jest.fn());
      testApp.prisma.platformAdmin.findMany.mockResolvedValue([]);
      Reflect.set(
        testApp.prisma,
        '$transaction',
        jest
          .fn()
          .mockImplementation((callback: (client: unknown) => unknown) =>
            callback(testApp.prisma),
          ),
      );
      const auth = `Bearer ${platformToken()}`;

      const invalid = await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', auth)
        .send({
          changes: [
            {
              key: 'staffApp.downloadUrl',
              expectedVersion: 0,
              value: 'http://x.cl/app.apk',
            },
          ],
        })
        .expect(400);

      expect(invalid.body).toMatchObject({
        code: 'SETTING_INVALID_VALUE',
        rule: 'https_required',
      });

      await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', auth)
        .send({
          changes: [
            {
              key: 'mail.leadNotifyEmails',
              expectedVersion: 0,
              value: ['ventas@sazono.cl'],
            },
          ],
        })
        .expect(200);
      expect(testApp.prisma.platformSetting.createMany).toHaveBeenCalled();
    });

    it('el estado del sistema responde sin valores secretos', async () => {
      const response = await request(server)
        .get('/api/v1/platform/system-status')
        .set('Authorization', `Bearer ${platformToken()}`)
        .expect(200);
      const text = JSON.stringify(response.body);

      expect(text).not.toContain(process.env.JWT_ACCESS_TOKEN_SECRET ?? 'x');
      expect(
        (response.body as { checks: Array<{ id: string }> }).checks.map(
          (check) => check.id,
        ),
      ).toContain('security.production');
    });
  });

  describe('roles de plataforma (OWNER y SUPPORT)', () => {
    const SETTINGS_URL = '/api/v1/platform/settings';
    const STATEMENTS_URL = '/api/v1/platform/statements?period=2026-10';
    const tokenOf = (profileId: string, platformRole?: PlatformRole) =>
      testApp.tokenFor({
        profileType: LoginProfileType.PLATFORM_ADMIN,
        profileId,
        restaurantId: undefined,
        ...(platformRole ? { platformRole } : {}),
      });
    const ownerToken = () => `Bearer ${tokenOf('admin-1', PlatformRole.OWNER)}`;
    const supportToken = () =>
      `Bearer ${tokenOf('support-1', PlatformRole.SUPPORT)}`;

    beforeEach(() => {
      testApp.prisma.restaurant.findMany.mockResolvedValue([]);
      testApp.prisma.restaurant.update.mockClear();
      testApp.prisma.restaurant.create.mockClear();
      testApp.prisma.platformSetting.createMany.mockClear();
    });

    it('SUPPORT puede leer restaurantes, ajustes y estado del sistema (200)', async () => {
      const auth = supportToken();

      await request(server)
        .get('/api/v1/restaurants')
        .set('Authorization', auth)
        .expect(200);
      await request(server)
        .get(SETTINGS_URL)
        .set('Authorization', auth)
        .expect(200);
      await request(server)
        .get('/api/v1/platform/system-status')
        .set('Authorization', auth)
        .expect(200);
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED al cambiar el estado de un lead y no se escribe nada', async () => {
      const response = await request(server)
        .patch(`/api/v1/leads/${LEAD_ID}`)
        .set('Authorization', supportToken())
        .send({ status: 'CONTACTED' })
        .expect(403);

      expect(response.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
      expect(testApp.prisma.lead.update).not.toHaveBeenCalled();
    });

    it('SUPPORT lee los leads y su resumen (200)', async () => {
      testApp.prisma.lead.findMany.mockResolvedValue([]);
      testApp.prisma.lead.groupBy.mockResolvedValue([]);

      await request(server)
        .get('/api/v1/leads')
        .set('Authorization', supportToken())
        .expect(200);
      await request(server)
        .get('/api/v1/leads/summary')
        .set('Authorization', supportToken())
        .expect(200);
    });

    it('OWNER cambia el estado de un lead (200)', async () => {
      testApp.prisma.lead.update.mockResolvedValue({
        id: LEAD_ID,
        name: 'Ana',
        email: 'ana@resto.cl',
        phone: null,
        businessName: null,
        intent: 'DEMO',
        message: null,
        status: 'CONTACTED',
        createdAt: new Date('2026-12-09T12:00:00.000Z'),
      });

      await request(server)
        .patch(`/api/v1/leads/${LEAD_ID}`)
        .set('Authorization', ownerToken())
        .send({ status: 'CONTACTED' })
        .expect(200);
    });

    it('un token anterior a la funcion (sin platformRole) sigue leyendo (200)', async () => {
      await request(server)
        .get('/api/v1/restaurants')
        .set('Authorization', `Bearer ${tokenOf('admin-1')}`)
        .expect(200);
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED al cambiar ajustes y no se escribe nada', async () => {
      const response = await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', supportToken())
        .send({
          changes: [
            {
              key: 'mail.leadNotifyEmails',
              expectedVersion: 0,
              value: ['ventas@sazono.cl'],
            },
          ],
        })
        .expect(403);

      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'PLATFORM_OWNER_REQUIRED',
      });
      expect(testApp.prisma.platformSetting.createMany).not.toHaveBeenCalled();
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED en todos los estados de cuenta', async () => {
      const auth = supportToken();
      const responses = await Promise.all([
        request(server).get(STATEMENTS_URL).set('Authorization', auth),
        request(server)
          .get('/api/v1/platform/statements/export?period=2026-10&format=csv')
          .set('Authorization', auth),
        request(server)
          .get(`/api/v1/platform/statements/${RESTAURANT_ID}?period=2026-10`)
          .set('Authorization', auth),
        request(server)
          .post('/api/v1/platform/statements/2026-10/finalize')
          .set('Authorization', auth),
        request(server)
          .patch(`/api/v1/platform/statements/${RESTAURANT_ID}/2026-10`)
          .set('Authorization', auth)
          .send({ status: 'PAID' }),
      ]);

      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({
          code: 'PLATFORM_OWNER_REQUIRED',
        });
      }
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED al editar o crear restaurantes', async () => {
      const auth = supportToken();
      const patch = await request(server)
        .patch(`/api/v1/restaurants/${RESTAURANT_ID}`)
        .set('Authorization', auth)
        .send({ name: 'Nuevo nombre' })
        .expect(403);
      const bootstrap = await request(server)
        .post('/api/v1/restaurants/bootstrap')
        .set('Authorization', auth)
        .send({})
        .expect(403);

      expect(patch.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
      expect(bootstrap.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
      expect(testApp.prisma.restaurant.update).not.toHaveBeenCalled();
      expect(testApp.prisma.restaurant.create).not.toHaveBeenCalled();
    });

    it('OWNER pasa las guardas de escritura y de dinero (llega a la validacion)', async () => {
      const auth = ownerToken();

      await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', auth)
        .send({ changes: [] })
        .expect(400);
      await request(server)
        .get('/api/v1/platform/statements?period=mal')
        .set('Authorization', auth)
        .expect(400);
      await request(server)
        .post('/api/v1/restaurants/bootstrap')
        .set('Authorization', auth)
        .send({})
        .expect(400);
      await request(server)
        .patch(`/api/v1/restaurants/${RESTAURANT_ID}`)
        .set('Authorization', auth)
        .send({ campoDesconocido: 1 })
        .expect(400);
    });

    it('la base manda: un token OWNER de alguien degradado a SUPPORT recibe 403', async () => {
      const response = await request(server)
        .patch(SETTINGS_URL)
        .set(
          'Authorization',
          `Bearer ${tokenOf('demoted-1', PlatformRole.OWNER)}`,
        )
        .send({ changes: [] })
        .expect(403);

      expect(response.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
    });

    it('la base manda: un token SUPPORT de alguien ascendido a OWNER pasa la guarda', async () => {
      await request(server)
        .patch(SETTINGS_URL)
        .set(
          'Authorization',
          `Bearer ${tokenOf('promoted-1', PlatformRole.SUPPORT)}`,
        )
        .send({ changes: [] })
        .expect(400);
    });

    it('un propietario desactivado o inexistente recibe 403', async () => {
      for (const profileId of ['disabled-owner-1', 'borrado-1']) {
        const response = await request(server)
          .patch(SETTINGS_URL)
          .set(
            'Authorization',
            `Bearer ${tokenOf(profileId, PlatformRole.OWNER)}`,
          )
          .send({ changes: [] })
          .expect(403);

        expect(response.body).toMatchObject({
          code: 'PLATFORM_OWNER_REQUIRED',
        });
      }
    });

    it('sin token o con token de staff no llega a la guarda de propietario', async () => {
      await request(server).get(STATEMENTS_URL).expect(401);
      await request(server)
        .patch(SETTINGS_URL)
        .send({ changes: [] })
        .expect(401);

      const staff = await request(server)
        .patch(SETTINGS_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .send({ changes: [] })
        .expect(403);

      expect(staff.body).not.toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
    });
  });

  describe('sesiones de soporte (Ver como)', () => {
    const START_URL = '/api/v1/platform/support-sessions';
    const END_CURRENT_URL = '/api/v1/support-sessions/current/end';
    const ME_URL = '/api/v1/auth/me';
    const CURRENT_BILL_URL = `/api/v1/billing/table-sessions/${BILL_ID}/current-bill`;
    const DISCOUNTS_URL = `/api/v1/reports/branches/${BRANCH_ID}/discounts`;
    const FOREIGN_BRANCH_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    let counter = 0;

    const newSessionId = () =>
      `20000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
    const supportToken = (
      sessionId: string,
      overrides: Partial<JwtPayload> = {},
    ) =>
      testApp.tokenFor({
        profileType: LoginProfileType.STAFF,
        profileId: sessionId,
        restaurantId: RESTAURANT_ID,
        sid: sessionId,
        imp: { sessionId, platformAdminId: 'admin-1' },
        ...overrides,
      });
    const liveSession = (sessionId: string, branchId = BRANCH_ID) => ({
      id: sessionId,
      expiresAt: new Date(Date.now() + 20 * 60_000),
      platformAdmin: { firstName: 'Camila' },
      restaurant: {
        name: 'Casa Sur',
        slug: 'casa-sur',
        branches: [{ id: branchId, name: 'Centro', status: 'ACTIVE' }],
      },
    });
    const adminToken = (profileId: string, platformRole: PlatformRole) =>
      testApp.tokenFor({
        profileType: LoginProfileType.PLATFORM_ADMIN,
        profileId,
        restaurantId: undefined,
        platformRole,
      });
    const codeOf = (body: unknown) => (body as { code?: string }).code;

    beforeEach(() => {
      const { prisma } = testApp;

      prisma.supportSession.findFirst.mockReset();
      prisma.supportSession.findUnique.mockReset();
      prisma.supportSession.create.mockReset();
      prisma.supportSession.updateMany.mockReset();
      prisma.supportSession.count.mockReset();
      prisma.auditLog.create.mockReset();
      prisma.bill.findFirst.mockReset();
      prisma.billItem.findMany.mockReset();
      prisma.platformAdmin.findFirst.mockImplementation(
        ({ where }: { where: { id: string } }) =>
          Promise.resolve(
            PLATFORM_ADMINS[where.id]
              ? {
                  id: where.id,
                  firstName: 'Camila',
                  ...PLATFORM_ADMINS[where.id],
                }
              : null,
          ),
      );
      Reflect.set(prisma, '$executeRaw', jest.fn());
      Reflect.set(
        prisma,
        '$transaction',
        jest
          .fn()
          .mockImplementation((callback: (client: unknown) => unknown) =>
            callback(prisma),
          ),
      );
    });

    it('un OWNER inicia una sesion: token de 30 min con imp, sin type, y auditoria en la misma transaccion', async () => {
      const { prisma } = testApp;

      prisma.restaurant.findUnique.mockResolvedValue({
        id: RESTAURANT_ID,
        name: 'Casa Sur',
        slug: 'casa-sur',
      });
      prisma.supportSession.count.mockResolvedValue(0);
      prisma.supportSession.create.mockResolvedValue({});
      prisma.auditLog.create.mockResolvedValue({});

      const response = await request(server)
        .post(START_URL)
        .set('Authorization', `Bearer ${adminToken('admin-1', 'OWNER')}`)
        .send({
          restaurantId: RESTAURANT_ID,
          reason: '  Cliente reporta caja descuadrada  ',
        })
        .expect(201);
      const claims = new JwtService({}).verify<Record<string, unknown>>(
        response.body.accessToken as string,
        { secret: process.env.JWT_ACCESS_TOKEN_SECRET },
      );

      expect(response.body).toMatchObject({
        restaurant: { id: RESTAURANT_ID, name: 'Casa Sur', slug: 'casa-sur' },
        operatorFirstName: 'Camila',
      });
      expect(response.body).not.toHaveProperty('refreshToken');
      expect(claims).toMatchObject({
        profileType: 'staff',
        restaurantId: RESTAURANT_ID,
        sid: response.body.sessionId,
        profileId: response.body.sessionId,
        imp: { sessionId: response.body.sessionId, platformAdminId: 'admin-1' },
      });
      expect(claims).not.toHaveProperty('type');
      expect((claims.exp as number) - (claims.iat as number)).toBe(1800);
      expect(prisma.supportSession.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          reason: 'Cliente reporta caja descuadrada',
          restaurantId: RESTAURANT_ID,
          platformAdminId: 'admin-1',
        }) as unknown,
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'SUPPORT_SESSION_STARTED',
          entityType: 'SupportSession',
          entityId: response.body.sessionId,
          actorPlatformAdminId: 'admin-1',
          branchId: null,
          reason: 'Cliente reporta caja descuadrada',
        }) as unknown,
      });
    });

    it('un SUPPORT tambien puede iniciar, pero el motivo corto, el cuarto intento y un token de soporte fallan', async () => {
      const { prisma } = testApp;

      prisma.restaurant.findUnique.mockResolvedValue({
        id: RESTAURANT_ID,
        name: 'Casa Sur',
        slug: 'casa-sur',
      });
      prisma.supportSession.create.mockResolvedValue({});
      prisma.auditLog.create.mockResolvedValue({});
      const auth = `Bearer ${adminToken('support-1', 'SUPPORT')}`;
      const body = {
        restaurantId: RESTAURANT_ID,
        reason: 'Revisar cierre de caja',
      };

      prisma.supportSession.count.mockResolvedValue(0);
      await request(server)
        .post(START_URL)
        .set('Authorization', auth)
        .send(body)
        .expect(201);

      await request(server)
        .post(START_URL)
        .set('Authorization', auth)
        .send({ ...body, reason: 'corto' })
        .expect(400);

      prisma.supportSession.count.mockResolvedValue(3);
      const limit = await request(server)
        .post(START_URL)
        .set('Authorization', auth)
        .send(body)
        .expect(409);

      expect(codeOf(limit.body)).toBe('SUPPORT_SESSION_LIMIT');

      const sessionId = newSessionId();
      const nested = await request(server)
        .post(START_URL)
        .set('Authorization', `Bearer ${supportToken(sessionId)}`)
        .send(body)
        .expect(403);

      expect(codeOf(nested.body)).toBe('IMPERSONATION_READ_ONLY');
    });

    it('un token de soporte puede leer una ruta de staff sin tocar staff_users (200)', async () => {
      const { prisma } = testApp;
      const sessionId = newSessionId();

      prisma.supportSession.findFirst.mockResolvedValue(liveSession(sessionId));
      prisma.bill.findFirst.mockResolvedValue({ id: BILL_ID });
      prisma.billItem.findMany.mockResolvedValue([]);

      const response = await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${supportToken(sessionId)}`)
        .expect(200);

      expect(response.body).toEqual({ billId: BILL_ID, items: [] });
      expect(prisma.staffUser.findFirst).not.toHaveBeenCalled();
      expect(prisma.supportSession.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: sessionId,
            platformAdminId: 'admin-1',
            restaurantId: RESTAURANT_ID,
            endedAt: null,
          }) as unknown,
        }),
      );
    });

    it('un token de soporte nunca escribe: POST, PATCH y DELETE responden 403 IMPERSONATION_READ_ONLY sin tocar la base', async () => {
      const { prisma } = testApp;
      const auth = `Bearer ${supportToken(newSessionId())}`;

      for (const response of [
        await request(server)
          .post(`${REFUND_ITEMS_URL}/preview`)
          .set('Authorization', auth)
          .send({}),
        await request(server)
          .patch(`/api/v1/leads/${LEAD_ID}`)
          .set('Authorization', auth)
          .send({ status: 'CONTACTED' }),
        await request(server)
          .delete(`/api/v1/floor/tables/${BILL_ID}`)
          .set('Authorization', auth),
      ]) {
        expect(response.status).toBe(403);
        expect(codeOf(response.body)).toBe('IMPERSONATION_READ_ONLY');
      }
      expect(prisma.supportSession.findFirst).not.toHaveBeenCalled();
      expect(prisma.staffUser.findFirst).not.toHaveBeenCalled();
      expect(prisma.bill.findFirst).not.toHaveBeenCalled();
    });

    it('las lecturas riesgosas responden 403 IMPERSONATION_FORBIDDEN: cuenta, sonido de notificacion y CSV', async () => {
      const { prisma } = testApp;
      const auth = `Bearer ${supportToken(newSessionId())}`;

      for (const url of [
        CURRENT_BILL_URL,
        '/api/v1/notifications/device-tokens/me',
        `${DISCOUNTS_URL}?format=csv`,
        `${DISCOUNTS_URL}?format=CSV`,
      ]) {
        const response = await request(server)
          .get(url)
          .set('Authorization', auth)
          .expect(403);

        expect([url, codeOf(response.body)]).toEqual([
          url,
          'IMPERSONATION_FORBIDDEN',
        ]);
      }
      expect(prisma.supportSession.findFirst).not.toHaveBeenCalled();
    });

    it('un token de soporte no entra a ninguna ruta de plataforma (403)', async () => {
      const auth = `Bearer ${supportToken(newSessionId())}`;

      for (const url of [
        '/api/v1/restaurants',
        '/api/v1/platform/settings',
        '/api/v1/platform/system-status',
        '/api/v1/platform/admins',
        '/api/v1/platform/statements?period=2026-10',
        START_URL,
      ]) {
        await request(server).get(url).set('Authorization', auth).expect(403);
      }
    });

    it('una sesion terminada en la base responde 401 SUPPORT_SESSION_ENDED', async () => {
      const { prisma } = testApp;

      prisma.supportSession.findFirst.mockResolvedValue(null);

      const response = await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${supportToken(newSessionId())}`)
        .expect(401);

      expect(codeOf(response.body)).toBe('SUPPORT_SESSION_ENDED');
      expect(prisma.bill.findFirst).not.toHaveBeenCalled();
    });

    it('una sucursal de otro restaurante responde 403 aunque el token sea valido', async () => {
      const { prisma } = testApp;
      const sessionId = newSessionId();

      prisma.supportSession.findFirst.mockResolvedValue(
        liveSession(sessionId, FOREIGN_BRANCH_ID),
      );

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', `Bearer ${supportToken(sessionId)}`)
        .expect(403);
      expect(prisma.bill.findFirst).not.toHaveBeenCalled();
    });

    it('un claim imp mal formado o con sid distinto se rechaza (401)', async () => {
      const sessionId = newSessionId();

      await request(server)
        .get(REFUND_ITEMS_URL)
        .set(
          'Authorization',
          `Bearer ${supportToken(sessionId, { sid: newSessionId() })}`,
        )
        .expect(401);
      await request(server)
        .get(REFUND_ITEMS_URL)
        .set(
          'Authorization',
          `Bearer ${supportToken(sessionId, { imp: { sessionId } as never })}`,
        )
        .expect(401);
    });

    it('GET /auth/me devuelve el perfil sintetico con viewAs', async () => {
      const { prisma } = testApp;
      const sessionId = newSessionId();

      prisma.supportSession.findFirst.mockResolvedValue(liveSession(sessionId));

      const response = await request(server)
        .get(ME_URL)
        .set('Authorization', `Bearer ${supportToken(sessionId)}`)
        .expect(200);

      expect(response.body).toMatchObject({
        profileType: 'staff',
        profileId: sessionId,
        restaurantId: RESTAURANT_ID,
        restaurantSlug: 'casa-sur',
        firstName: 'Camila',
        lastName: 'Soporte Sazono',
        isRestaurantOwner: true,
        branchRoles: [{ branchId: BRANCH_ID, role: 'ADMIN' }],
        viewAs: {
          sessionId,
          restaurantName: 'Casa Sur',
          operatorFirstName: 'Camila',
          readOnly: true,
        },
      });
      expect(prisma.staffUser.findFirst).not.toHaveBeenCalled();
    });

    it('POST /support-sessions/current/end termina la sesion, la audita y el mismo token queda revocado al instante', async () => {
      const { prisma } = testApp;
      const sessionId = newSessionId();
      const token = `Bearer ${supportToken(sessionId)}`;

      prisma.supportSession.findFirst.mockResolvedValue({
        platformAdminId: 'admin-1',
        restaurantId: RESTAURANT_ID,
        reason: 'Cliente reporta caja descuadrada',
        endedAt: null,
        ...liveSession(sessionId),
      });
      prisma.supportSession.findUnique.mockResolvedValue(null);
      prisma.supportSession.updateMany.mockResolvedValue({ count: 1 });
      prisma.auditLog.create.mockResolvedValue({});

      const ended = await request(server)
        .post(END_CURRENT_URL)
        .set('Authorization', token)
        .expect(200);

      expect(ended.body).toEqual({
        sessionId,
        endedAt: expect.any(String) as unknown,
      });
      expect(prisma.supportSession.updateMany).toHaveBeenCalledWith({
        where: { id: sessionId, endedAt: null },
        data: { endedAt: expect.any(Date) as unknown, endReason: 'MANUAL' },
      });
      expect(prisma.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'SUPPORT_SESSION_ENDED',
          entityId: sessionId,
          actorPlatformAdminId: 'admin-1',
          reason: 'Cliente reporta caja descuadrada',
        }) as unknown,
      });

      const after = await request(server)
        .get(REFUND_ITEMS_URL)
        .set('Authorization', token)
        .expect(401);

      expect(codeOf(after.body)).toBe('SUPPORT_SESSION_ENDED');
    });

    it('current/end rechaza un token de staff normal y las rutas de plataforma de fin respetan al dueno de la sesion', async () => {
      const { prisma } = testApp;
      const sessionId = newSessionId();

      await request(server)
        .post(END_CURRENT_URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(404);

      prisma.supportSession.findUnique.mockResolvedValue({
        id: sessionId,
        platformAdminId: 'admin-1',
        restaurantId: RESTAURANT_ID,
        reason: 'Cliente reporta caja descuadrada',
        endedAt: null,
      });

      const hidden = await request(server)
        .post(`${START_URL}/${sessionId}/end`)
        .set('Authorization', `Bearer ${adminToken('support-1', 'SUPPORT')}`)
        .expect(404);

      expect(codeOf(hidden.body)).toBe('SUPPORT_SESSION_NOT_FOUND');
      expect(prisma.supportSession.updateMany).not.toHaveBeenCalled();
    });

    it('el historial es solo para OWNER', async () => {
      const { prisma } = testApp;

      prisma.supportSession.findMany.mockResolvedValue([]);

      const denied = await request(server)
        .get(START_URL)
        .set('Authorization', `Bearer ${adminToken('support-1', 'SUPPORT')}`)
        .expect(403);

      expect(codeOf(denied.body)).toBe('PLATFORM_OWNER_REQUIRED');

      const listed = await request(server)
        .get(`${START_URL}?limit=5`)
        .set('Authorization', `Bearer ${adminToken('admin-1', 'OWNER')}`)
        .expect(200);

      expect(listed.body).toEqual({ items: [] });
    });
  });

  describe('validacion de entrada', () => {
    it('un parametro que no es UUID responde 400', async () => {
      await request(server)
        .get(`/api/v1/branches/no-es-uuid/bills/${BILL_ID}/refunds/items`)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .expect(400);
    });

    it('un campo desconocido en el body responde 400 (forbidNonWhitelisted)', async () => {
      const response = await request(server)
        .post(QR_PAY_URL)
        .send({ amount: '1000', paidAlready: true })
        .expect(400);

      expect(JSON.stringify(response.body)).toContain(
        'paidAlready: no es un campo permitido',
      );
      expect(testApp.prisma.table.findUnique).not.toHaveBeenCalled();
    });

    it('un monto que no es numerico responde 400', async () => {
      await request(server)
        .post(QR_PAY_URL)
        .send({ amount: 'mil' })
        .expect(400);
      expect(testApp.prisma.table.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('pago publico por QR', () => {
    it('un QR desconocido responde 404 sin cobrar nada', async () => {
      testApp.prisma.table.findUnique.mockResolvedValue(null);

      await request(server)
        .post(QR_PAY_URL)
        .send({ amount: '1000' })
        .expect(404);
      expect(testApp.prisma.table.findUnique).toHaveBeenCalledWith({
        where: { qrToken: 'unknown-qr-token' },
      });
    });
  });
});
