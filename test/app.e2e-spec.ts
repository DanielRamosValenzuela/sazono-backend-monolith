import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import type { App } from 'supertest/types';
import { BranchStatus, RestaurantStatus, Role } from '@prisma/client';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import { createTestApp, type TestApp } from './create-test-app';

const BRANCH_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const BILL_ID = '0f6c1f6e-3b1d-4d57-9a55-6f0d1d6b6a10';
const REFUND_ITEMS_URL = `/api/v1/branches/${BRANCH_ID}/bills/${BILL_ID}/refunds/items`;
const QR_PAY_URL = '/api/v1/qr/tables/unknown-qr-token/bill/payments';

const ACTIVE_RESTAURANT = {
  status: RestaurantStatus.ACTIVE,
  _count: { branches: 1 },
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
      testApp.prisma.platformAdmin.findFirst.mockResolvedValue({
        id: 'admin-1',
      });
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
