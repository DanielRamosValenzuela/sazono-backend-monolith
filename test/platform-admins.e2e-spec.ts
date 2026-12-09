import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { RefreshSessionService } from '../src/modules/auth/application/refresh-session.service';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import { SupabaseAuthProvider } from '../src/modules/auth/infrastructure/providers/supabase-auth.provider';
import { createTestApp, type TestApp } from './create-test-app';

const ADMINS_URL = '/api/v1/platform/admins';
const OWNER_ID = '7d2f9a54-3c1e-4b6a-9f10-2a8c5e6d4b31';
const TARGET_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const CREATED_AT = new Date('2026-12-01T10:00:00.000Z');

const ACCESS: Record<
  string,
  { status: PlatformAdminStatus; role: PlatformRole }
> = {
  [OWNER_ID]: { status: PlatformAdminStatus.ACTIVE, role: PlatformRole.OWNER },
  'support-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.SUPPORT,
  },
  'disabled-owner-1': {
    status: PlatformAdminStatus.DISABLED,
    role: PlatformRole.OWNER,
  },
};

const row = (overrides: Record<string, unknown> = {}) => ({
  id: TARGET_ID,
  authUserId: 'auth-target',
  firstName: 'Camila',
  lastName: 'Rojas',
  status: PlatformAdminStatus.ACTIVE,
  role: PlatformRole.SUPPORT,
  createdAt: CREATED_AT,
  ...overrides,
});

describe('Equipo de plataforma (sin base de datos real)', () => {
  let testApp: TestApp;
  let server: App;
  let getUsersByIds: jest.SpyInstance;
  let findUserByEmail: jest.SpyInstance;
  let createUser: jest.SpyInstance;
  let deleteUser: jest.SpyInstance;
  let deny: jest.SpyInstance;
  let revokeForProfile: jest.SpyInstance;

  const bearer = (profileId: string) =>
    `Bearer ${testApp.tokenFor({
      profileType: LoginProfileType.PLATFORM_ADMIN,
      profileId,
      restaurantId: undefined,
    })}`;
  const owner = () => bearer(OWNER_ID);
  const prismaCalls = () => {
    const { platformAdmin, auditLog } = testApp.prisma;

    return {
      created: platformAdmin.create,
      updated: platformAdmin.update,
      audited: auditLog.create,
    };
  };

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer() as App;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    const { platformAdmin, auditLog } = testApp.prisma;

    for (const mock of [
      platformAdmin.create,
      platformAdmin.update,
      platformAdmin.findUnique,
      platformAdmin.findMany,
      platformAdmin.count,
      auditLog.create,
      testApp.prisma.supportSession.findMany,
      testApp.prisma.supportSession.updateMany,
      testApp.prisma.$queryRaw,
    ]) {
      mock.mockReset();
    }

    testApp.prisma.$queryRaw.mockResolvedValue([]);

    platformAdmin.findFirst.mockImplementation(
      ({ where }: { where: { id?: string } }) =>
        Promise.resolve((where.id && ACCESS[where.id]) || null),
    );
    platformAdmin.findMany.mockResolvedValue([]);
    Reflect.set(testApp.prisma, '$executeRaw', jest.fn());
    Reflect.set(
      testApp.prisma,
      '$transaction',
      jest
        .fn()
        .mockImplementation((callback: (client: unknown) => unknown) =>
          callback(testApp.prisma),
        ),
    );

    getUsersByIds = jest
      .spyOn(SupabaseAuthProvider.prototype, 'getUsersByIds')
      .mockResolvedValue([
        { authUserId: 'auth-target', email: 'soporte@sazono.cl' },
      ]);
    findUserByEmail = jest
      .spyOn(SupabaseAuthProvider.prototype, 'findUserByEmail')
      .mockResolvedValue(null);
    createUser = jest
      .spyOn(SupabaseAuthProvider.prototype, 'createUser')
      .mockResolvedValue({
        authUserId: 'auth-target',
        email: 'soporte@sazono.cl',
      });
    deleteUser = jest
      .spyOn(SupabaseAuthProvider.prototype, 'deleteUser')
      .mockResolvedValue(undefined);
    jest
      .spyOn(RefreshSessionService.prototype, 'isAvailable')
      .mockResolvedValue(true);
    revokeForProfile = jest
      .spyOn(RefreshSessionService.prototype, 'revokeForProfile')
      .mockResolvedValue(['family-1']);
    deny = jest.spyOn(RefreshSessionService.prototype, 'deny');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('autenticacion y autorizacion', () => {
    it('sin token o con un token basura responde 401 en las tres rutas', async () => {
      const calls = [
        () => request(server).get(ADMINS_URL),
        () => request(server).post(ADMINS_URL).send({}),
        () => request(server).patch(`${ADMINS_URL}/${TARGET_ID}`).send({}),
      ];

      for (const call of calls) {
        await call().expect(401);
        await call().set('Authorization', 'Bearer no-es-un-jwt').expect(401);
      }
    });

    it('un perfil de staff recibe 403 y no llega a la base', async () => {
      const token = testApp.tokenFor({});

      await request(server)
        .get(ADMINS_URL)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      expect(testApp.prisma.platformAdmin.findMany).not.toHaveBeenCalled();
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED en lista, alta y cambio y no se escribe nada', async () => {
      const auth = bearer('support-1');
      const responses = [
        await request(server).get(ADMINS_URL).set('Authorization', auth),
        await request(server).post(ADMINS_URL).set('Authorization', auth).send({
          email: 'nuevo@sazono.cl',
          firstName: 'Nuevo',
          lastName: 'Soporte',
          password: 'Temporal-2026!',
        }),
        await request(server)
          .patch(`${ADMINS_URL}/${TARGET_ID}`)
          .set('Authorization', auth)
          .send({ status: 'DISABLED' }),
      ];

      for (const response of responses) {
        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({
          statusCode: 403,
          code: 'PLATFORM_OWNER_REQUIRED',
        });
      }

      expect(createUser).not.toHaveBeenCalled();
      expect(prismaCalls().created).not.toHaveBeenCalled();
      expect(prismaCalls().updated).not.toHaveBeenCalled();
      expect(testApp.prisma.platformAdmin.findMany).not.toHaveBeenCalled();
    });

    it('un propietario desactivado recibe 403 PLATFORM_OWNER_REQUIRED', async () => {
      const response = await request(server)
        .get(ADMINS_URL)
        .set('Authorization', bearer('disabled-owner-1'))
        .expect(403);

      expect(response.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
    });
  });

  describe('GET /platform/admins', () => {
    it('lista el equipo con correo, rol, estado e isSelf, con una sola consulta de correos', async () => {
      testApp.prisma.platformAdmin.findMany.mockResolvedValue([
        row({
          id: OWNER_ID,
          authUserId: 'auth-user-1',
          role: PlatformRole.OWNER,
        }),
        row(),
      ]);
      getUsersByIds.mockResolvedValue([
        { authUserId: 'auth-user-1', email: 'dueno@sazono.cl' },
        { authUserId: 'auth-target', email: 'soporte@sazono.cl' },
      ]);

      const response = await request(server)
        .get(ADMINS_URL)
        .set('Authorization', owner())
        .expect(200);

      expect(getUsersByIds).toHaveBeenCalledTimes(1);
      expect(response.body).toEqual({
        items: [
          {
            id: OWNER_ID,
            email: 'dueno@sazono.cl',
            firstName: 'Camila',
            lastName: 'Rojas',
            role: 'OWNER',
            status: 'ACTIVE',
            createdAt: '2026-12-01T10:00:00.000Z',
            isSelf: true,
          },
          {
            id: TARGET_ID,
            email: 'soporte@sazono.cl',
            firstName: 'Camila',
            lastName: 'Rojas',
            role: 'SUPPORT',
            status: 'ACTIVE',
            createdAt: '2026-12-01T10:00:00.000Z',
            isSelf: false,
          },
        ],
      });
    });
  });

  describe('POST /platform/admins', () => {
    const body = {
      email: '  Soporte@Sazono.cl ',
      firstName: 'Camila',
      lastName: 'Rojas',
      password: 'Temporal-2026!',
    };

    it('crea una cuenta SUPPORT activa, audita y no devuelve la contraseña (201)', async () => {
      testApp.prisma.platformAdmin.create.mockResolvedValue(row());

      const response = await request(server)
        .post(ADMINS_URL)
        .set('Authorization', owner())
        .send(body)
        .expect(201);

      expect(findUserByEmail).toHaveBeenCalledWith('soporte@sazono.cl');
      expect(createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'soporte@sazono.cl',
          password: 'Temporal-2026!',
        }),
      );
      expect(prismaCalls().created).toHaveBeenCalledWith({
        data: {
          authUserId: 'auth-target',
          firstName: 'Camila',
          lastName: 'Rojas',
          status: 'ACTIVE',
          role: 'SUPPORT',
        },
      });
      expect(prismaCalls().audited).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'PLATFORM_ADMIN_CREATED',
          entityType: 'PlatformAdmin',
          entityId: TARGET_ID,
          actorPlatformAdminId: OWNER_ID,
        }),
      });
      expect(JSON.stringify(prismaCalls().audited.mock.calls)).not.toContain(
        'Temporal',
      );
      expect(JSON.stringify(response.body)).not.toContain('Temporal');
      expect(response.body).toMatchObject({
        id: TARGET_ID,
        email: 'soporte@sazono.cl',
        role: 'SUPPORT',
        status: 'ACTIVE',
        isSelf: false,
      });
    });

    it('responde 409 PLATFORM_ADMIN_EMAIL_IN_USE si el correo ya tiene una identidad', async () => {
      findUserByEmail.mockResolvedValue({
        authUserId: 'auth-staff',
        email: 'soporte@sazono.cl',
      });

      const response = await request(server)
        .post(ADMINS_URL)
        .set('Authorization', owner())
        .send(body)
        .expect(409);

      expect(response.body).toMatchObject({
        code: 'PLATFORM_ADMIN_EMAIL_IN_USE',
      });
      expect(createUser).not.toHaveBeenCalled();
    });

    it('borra la identidad nueva si no se puede guardar la fila', async () => {
      testApp.prisma.platformAdmin.create.mockRejectedValue(
        new Error('db down'),
      );

      await request(server)
        .post(ADMINS_URL)
        .set('Authorization', owner())
        .send(body)
        .expect(500);
      expect(deleteUser).toHaveBeenCalledWith('auth-target');
    });

    it.each([
      ['un rol OWNER', { role: 'OWNER' }],
      ['una contraseña corta', { password: 'corta12' }],
      ['un correo invalido', { email: 'no-es-correo' }],
      ['propiedades desconocidas', { status: 'ACTIVE' }],
    ])('rechaza %s con 400 sin tocar el proveedor', async (_name, extra) => {
      const response = await request(server)
        .post(ADMINS_URL)
        .set('Authorization', owner())
        .send({ ...body, ...extra })
        .expect(400);

      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(createUser).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /platform/admins/:adminId', () => {
    const patch = (id: string, payload: Record<string, unknown>) =>
      request(server)
        .patch(`${ADMINS_URL}/${id}`)
        .set('Authorization', owner())
        .send(payload);

    beforeEach(() => {
      testApp.prisma.platformAdmin.findUnique.mockResolvedValue(row());
      testApp.prisma.platformAdmin.count.mockResolvedValue(2);
      testApp.prisma.platformAdmin.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(row(data)),
      );
    });

    it('desactiva a un administrador: audita, revoca sesiones y las niega al instante (200)', async () => {
      testApp.prisma.$queryRaw.mockResolvedValue([{ available: true }]);
      testApp.prisma.supportSession.findMany.mockResolvedValue([
        { id: 'support-session-1' },
      ]);
      testApp.prisma.supportSession.updateMany.mockResolvedValue({ count: 1 });

      const response = await patch(TARGET_ID, {
        status: 'DISABLED',
        reason: 'Dejó el equipo',
      }).expect(200);

      expect(prismaCalls().updated).toHaveBeenCalledWith({
        where: { id: TARGET_ID },
        data: { status: 'DISABLED', role: 'SUPPORT' },
      });
      expect(prismaCalls().audited).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'PLATFORM_ADMIN_STATUS_CHANGED',
          entityId: TARGET_ID,
          actorPlatformAdminId: OWNER_ID,
          reason: 'Dejó el equipo',
        }),
      });
      expect(revokeForProfile).toHaveBeenCalledWith(
        testApp.prisma,
        'platform_admin',
        TARGET_ID,
        'ACCOUNT_DISABLED',
      );
      expect(testApp.prisma.supportSession.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['support-session-1'] }, endedAt: null },
        data: { endedAt: expect.any(Date), endReason: 'ADMIN_DISABLED' },
      });
      expect(deny).toHaveBeenCalledWith(['family-1', 'support-session-1']);
      expect(response.body).toMatchObject({
        id: TARGET_ID,
        status: 'DISABLED',
        email: 'soporte@sazono.cl',
      });
    });

    it('asciende a OWNER y audita el cambio de rol (200)', async () => {
      const response = await patch(TARGET_ID, { role: 'OWNER' }).expect(200);

      expect(prismaCalls().audited).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'PLATFORM_ADMIN_ROLE_CHANGED',
        }),
      });
      expect(revokeForProfile).not.toHaveBeenCalled();
      expect(response.body).toMatchObject({ role: 'OWNER' });
    });

    it('no deja cambiarse a si mismo (400 PLATFORM_ADMIN_SELF_CHANGE)', async () => {
      const response = await patch(OWNER_ID, { status: 'DISABLED' }).expect(
        400,
      );

      expect(response.body).toMatchObject({
        code: 'PLATFORM_ADMIN_SELF_CHANGE',
      });
    });

    it('responde 400 si el id no es un uuid', async () => {
      await patch('no-es-uuid', { status: 'DISABLED' }).expect(400);
    });

    it('responde 404 PLATFORM_ADMIN_NOT_FOUND si no existe', async () => {
      testApp.prisma.platformAdmin.findUnique.mockResolvedValue(null);

      const response = await patch(TARGET_ID, { status: 'DISABLED' }).expect(
        404,
      );

      expect(response.body).toMatchObject({ code: 'PLATFORM_ADMIN_NOT_FOUND' });
    });

    it('responde 409 PLATFORM_LAST_OWNER al quitar al ultimo propietario activo', async () => {
      testApp.prisma.platformAdmin.findUnique.mockResolvedValue(
        row({ role: PlatformRole.OWNER }),
      );
      testApp.prisma.platformAdmin.count.mockResolvedValue(1);

      const response = await patch(TARGET_ID, { role: 'SUPPORT' }).expect(409);

      expect(response.body).toMatchObject({ code: 'PLATFORM_LAST_OWNER' });
      expect(prismaCalls().updated).not.toHaveBeenCalled();
    });

    it.each([
      ['un estado INVITED', { status: 'INVITED' }],
      ['un rol desconocido', { role: 'ADMIN' }],
      ['propiedades desconocidas', { email: 'otro@sazono.cl' }],
    ])('rechaza %s con 400', async (_name, payload) => {
      const response = await patch(TARGET_ID, payload).expect(400);

      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(prismaCalls().updated).not.toHaveBeenCalled();
    });
  });
});
