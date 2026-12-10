import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { LoginAttemptsService } from '../src/modules/auth/application/login-attempts.service';
import { RefreshSessionService } from '../src/modules/auth/application/refresh-session.service';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import { SupabaseAuthProvider } from '../src/modules/auth/infrastructure/providers/supabase-auth.provider';
import { MailService } from '../src/modules/mail/application/mail.service';
import { createTestApp, type TestApp } from './create-test-app';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const STAFF_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const URL = `/api/v1/restaurants/${RESTAURANT_ID}/staff/${STAFF_ID}/password-reset`;
const REASON = 'La admin perdió su correo; verificada por videollamada.';
const BODY = { reason: REASON, confirmEmail: ' Ana@Resto.cl ' };

const ACCESS: Record<
  string,
  { status: PlatformAdminStatus; role: PlatformRole }
> = {
  'support-1': {
    status: PlatformAdminStatus.ACTIVE,
    role: PlatformRole.SUPPORT,
  },
  'disabled-owner-1': {
    status: PlatformAdminStatus.DISABLED,
    role: PlatformRole.OWNER,
  },
};

describe('Reinicio de acceso de emergencia (sin base de datos real)', () => {
  let testApp: TestApp;
  let server: App;
  let getUserById: jest.SpyInstance;
  let updatePassword: jest.SpyInstance;
  let revokeAll: jest.SpyInstance;
  let clearAttempts: jest.SpyInstance;
  let enqueue: jest.SpyInstance;
  let owners = 0;

  const bearer = (profileId: string) =>
    `Bearer ${testApp.tokenFor({
      profileType: LoginProfileType.PLATFORM_ADMIN,
      profileId,
      restaurantId: undefined,
    })}`;
  const freshOwner = () => {
    owners += 1;

    const id = `owner-${owners}`;

    ACCESS[id] = {
      status: PlatformAdminStatus.ACTIVE,
      role: PlatformRole.OWNER,
    };

    return id;
  };
  const writes = () => ({
    password: updatePassword.mock.calls.length,
    revoke: revokeAll.mock.calls.length,
    audit: testApp.prisma.auditLog.create.mock.calls.length,
    mail: enqueue.mock.calls.length,
  });
  const nothingWritten = () =>
    expect(writes()).toEqual({ password: 0, revoke: 0, audit: 0, mail: 0 });

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer() as App;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    const { platformAdmin, staffUser, auditLog } = testApp.prisma;

    for (const mock of [
      platformAdmin.findFirst,
      platformAdmin.count,
      staffUser.findFirst,
      staffUser.count,
      auditLog.create,
    ]) {
      mock.mockReset();
    }

    platformAdmin.findFirst.mockImplementation(
      ({ where }: { where: { id?: string } }) =>
        Promise.resolve((where.id && ACCESS[where.id]) || null),
    );
    platformAdmin.count.mockResolvedValue(0);
    staffUser.findFirst.mockResolvedValue({
      id: STAFF_ID,
      authUserId: 'auth-staff-1',
      status: 'ACTIVE',
    });
    staffUser.count.mockResolvedValue(0);
    auditLog.create.mockResolvedValue({});
    testApp.prisma.$queryRaw.mockResolvedValue([]);

    getUserById = jest
      .spyOn(SupabaseAuthProvider.prototype, 'getUserById')
      .mockResolvedValue({ authUserId: 'auth-staff-1', email: 'ana@resto.cl' });
    updatePassword = jest
      .spyOn(SupabaseAuthProvider.prototype, 'updatePassword')
      .mockResolvedValue(undefined);
    jest
      .spyOn(RefreshSessionService.prototype, 'isAvailable')
      .mockResolvedValue(true);
    revokeAll = jest
      .spyOn(RefreshSessionService.prototype, 'revokeAllForAuthUser')
      .mockResolvedValue(2);
    clearAttempts = jest
      .spyOn(LoginAttemptsService.prototype, 'clear')
      .mockResolvedValue(undefined);
    enqueue = jest
      .spyOn(MailService.prototype, 'enqueue')
      .mockResolvedValue({ queued: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('autenticacion y autorizacion', () => {
    it('sin token o con un token basura responde 401 sin escribir nada', async () => {
      await request(server).post(URL).send(BODY).expect(401);
      await request(server)
        .post(URL)
        .set('Authorization', 'Bearer no-es-un-jwt')
        .send(BODY)
        .expect(401);

      nothingWritten();
    });

    it('un perfil de staff recibe 403 y no llega a la base', async () => {
      await request(server)
        .post(URL)
        .set('Authorization', `Bearer ${testApp.tokenFor({})}`)
        .send(BODY)
        .expect(403);

      expect(testApp.prisma.staffUser.findFirst).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('SUPPORT recibe 403 PLATFORM_OWNER_REQUIRED y no se toca nada', async () => {
      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer('support-1'))
        .send(BODY)
        .expect(403);

      expect(response.body).toMatchObject({
        statusCode: 403,
        code: 'PLATFORM_OWNER_REQUIRED',
      });
      expect(testApp.prisma.staffUser.findFirst).not.toHaveBeenCalled();
      expect(getUserById).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('un propietario desactivado recibe 403 PLATFORM_OWNER_REQUIRED', async () => {
      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer('disabled-owner-1'))
        .send(BODY)
        .expect(403);

      expect(response.body).toMatchObject({ code: 'PLATFORM_OWNER_REQUIRED' });
      nothingWritten();
    });
  });

  describe('POST /restaurants/:restaurantId/staff/:staffUserId/password-reset', () => {
    it('restablece, no se cachea, cierra sesiones, audita sin la clave y avisa al correo (200)', async () => {
      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(200)
        .expect('Cache-Control', 'no-store');

      const body = response.body as {
        staffUserId: string;
        email: string;
        temporaryPassword: string;
      };

      expect(Object.keys(body).sort()).toEqual([
        'email',
        'staffUserId',
        'temporaryPassword',
      ]);
      expect(body).toMatchObject({
        staffUserId: STAFF_ID,
        email: 'ana@resto.cl',
      });
      expect(body.temporaryPassword).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
      expect(updatePassword).toHaveBeenCalledWith(
        'auth-staff-1',
        body.temporaryPassword,
      );
      expect(revokeAll).toHaveBeenCalledWith('auth-staff-1', 'PASSWORD_RESET');
      expect(clearAttempts).toHaveBeenCalledWith('ana@resto.cl');
      expect(testApp.prisma.staffUser.findFirst).toHaveBeenCalledWith({
        where: { id: STAFF_ID, restaurantId: RESTAURANT_ID },
        select: { id: true, authUserId: true, status: true },
      });

      const { auditLog } = testApp.prisma;

      expect(auditLog.create).toHaveBeenCalledTimes(1);
      expect(auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          restaurantId: RESTAURANT_ID,
          branchId: null,
          actorStaffUserId: null,
          actorPlatformAdminId: expect.stringMatching(/^owner-/) as string,
          action: 'PLATFORM_STAFF_PASSWORD_RESET',
          entityType: 'StaffUser',
          entityId: STAFF_ID,
          reason: REASON,
        }) as unknown,
      });

      const audited = JSON.stringify(auditLog.create.mock.calls);

      expect(audited).not.toContain(body.temporaryPassword);
      expect(audited).not.toContain('resto.cl');

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(enqueue.mock.calls)).not.toContain(
        body.temporaryPassword,
      );
      expect(enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          template: 'PLATFORM_PASSWORD_RESET_NOTICE',
          to: 'ana@resto.cl',
        }),
      );
    });

    it('sigue respondiendo 200 si el aviso al correo falla', async () => {
      enqueue.mockRejectedValue(new Error('proveedor caido'));

      await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(200);

      expect(updatePassword).toHaveBeenCalledTimes(1);
    });

    it('responde 404 STAFF_USER_NOT_FOUND si el empleado no es de ese restaurante', async () => {
      testApp.prisma.staffUser.findFirst.mockResolvedValue(null);

      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(404);

      expect(response.body).toMatchObject({ code: 'STAFF_USER_NOT_FOUND' });
      nothingWritten();
    });

    it('responde 409 STAFF_RESET_USER_INACTIVE si el empleado no esta activo', async () => {
      testApp.prisma.staffUser.findFirst.mockResolvedValue({
        id: STAFF_ID,
        authUserId: 'auth-staff-1',
        status: 'DISABLED',
      });

      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(409);

      expect(response.body).toMatchObject({
        code: 'STAFF_RESET_USER_INACTIVE',
      });
      nothingWritten();
    });

    it.each([
      ['otro restaurante', 'staffUser'],
      ['una cuenta de plataforma', 'platformAdmin'],
    ])(
      'responde 409 STAFF_IDENTITY_SHARED si la identidad tambien es de %s',
      async (_, table) => {
        testApp.prisma[table].count.mockResolvedValue(1);

        const response = await request(server)
          .post(URL)
          .set('Authorization', bearer(freshOwner()))
          .send(BODY)
          .expect(409);

        expect(response.body).toMatchObject({ code: 'STAFF_IDENTITY_SHARED' });
        expect(getUserById).not.toHaveBeenCalled();
        nothingWritten();
      },
    );

    it('responde 400 STAFF_RESET_EMAIL_MISMATCH si el correo no coincide, sin revelar el real', async () => {
      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send({ ...BODY, confirmEmail: 'otra@resto.cl' })
        .expect(400);

      expect(response.body).toMatchObject({
        code: 'STAFF_RESET_EMAIL_MISMATCH',
      });
      expect(JSON.stringify(response.body)).not.toContain('ana@resto.cl');
      nothingWritten();
    });

    it.each([
      ['un motivo de 9 caracteres', { reason: 'x'.repeat(9) }],
      ['un motivo de 501 caracteres', { reason: 'x'.repeat(501) }],
      ['sin correo de confirmacion', { confirmEmail: undefined }],
      ['una clave elegida por quien llama', { newPassword: 'Elegida-2026!' }],
    ])('responde 400 VALIDATION_FAILED con %s', async (_, override) => {
      const response = await request(server)
        .post(URL)
        .set('Authorization', bearer(freshOwner()))
        .send({ ...BODY, ...override })
        .expect(400);

      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(testApp.prisma.staffUser.findFirst).not.toHaveBeenCalled();
      nothingWritten();
    });

    it('responde 400 si un id de la ruta no es uuid', async () => {
      await request(server)
        .post(`/api/v1/restaurants/no-es-uuid/staff/${STAFF_ID}/password-reset`)
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(400);
      await request(server)
        .post(
          `/api/v1/restaurants/${RESTAURANT_ID}/staff/no-es-uuid/password-reset`,
        )
        .set('Authorization', bearer(freshOwner()))
        .send(BODY)
        .expect(400);

      nothingWritten();
    });

    it('limita a 5 por minuto por administrador', async () => {
      const auth = bearer(freshOwner());
      const call = () =>
        request(server)
          .post(URL)
          .set('Authorization', auth)
          .send({ ...BODY, confirmEmail: 'otra@resto.cl' });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await call().expect(400);
      }

      await call().expect(429);
      nothingWritten();
    });
  });
});
