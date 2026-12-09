import { BillStatus, Prisma, TableSessionStatus } from '@prisma/client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { LoginProfileType } from '../src/modules/auth/dto/login.dto';
import { createTestApp, type TestApp } from './create-test-app';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const BRANCH_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
const TABLE_SESSION_ID = '5b9ce2c8-7584-4bf0-83ce-1d587c9db787';
const SESSION_ID = '30000000-0000-4000-8000-000000000002';
const URL = `/api/v1/billing/table-sessions/${TABLE_SESSION_ID}/current-bill`;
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

const lowerFirst = (value: string) =>
  value.charAt(0).toLowerCase() + value.slice(1);

describe('Ver como: cuenta actual de una mesa', () => {
  let testApp: TestApp;
  let server: App;
  let writeSpies: jest.Mock[];
  let rawWrite: jest.Mock;
  let auth: string;

  const writeCalls = () =>
    writeSpies.reduce((total, spy) => total + spy.mock.calls.length, 0) +
    rawWrite.mock.calls.length;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer() as App;

    const { prisma } = testApp;

    writeSpies = Object.keys(Prisma.ModelName).flatMap((model) =>
      WRITE_METHODS.map((method) => prisma[lowerFirst(model)][method]),
    );
    rawWrite = jest.fn().mockResolvedValue([]);
    Reflect.set(prisma, '$executeRaw', rawWrite);
    Reflect.set(prisma, '$executeRawUnsafe', rawWrite);
    Reflect.set(prisma, '$queryRaw', rawWrite);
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
        branches: [{ id: BRANCH_ID, name: 'Centro', status: 'ACTIVE' }],
      },
    });
    auth = `Bearer ${testApp.tokenFor({
      profileType: LoginProfileType.STAFF,
      profileId: SESSION_ID,
      restaurantId: RESTAURANT_ID,
      sid: SESSION_ID,
      imp: { sessionId: SESSION_ID, platformAdminId: 'admin-1' },
    })}`;
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(() => {
    for (const spy of writeSpies) {
      spy.mockClear();
    }

    rawWrite.mockClear();
  });

  it('responde 400 sin crear la cuenta cuando la sesion abierta no tiene una', async () => {
    testApp.prisma.tableSession.findUnique.mockResolvedValue({
      id: TABLE_SESSION_ID,
      branchId: BRANCH_ID,
      status: TableSessionStatus.OPEN,
      bill: null,
    });

    const response = await request(server)
      .get(URL)
      .set('Authorization', auth)
      .expect(400);

    expect((response.body as { code?: string }).code).toBe(
      'BILL_NOT_AVAILABLE',
    );
    expect(writeCalls()).toBe(0);
  });

  it('entrega la cuenta existente con el avance del pago dividido', async () => {
    testApp.prisma.tableSession.findUnique.mockResolvedValue({
      id: TABLE_SESSION_ID,
      branchId: BRANCH_ID,
      status: TableSessionStatus.OPEN,
      bill: {
        id: '6cadf3d9-8695-4c01-94df-2e698dac0898',
        tableSessionId: TABLE_SESSION_ID,
        branchId: BRANCH_ID,
        status: BillStatus.PARTIALLY_PAID,
        subtotalAmount: new Prisma.Decimal('10000'),
        taxAmount: new Prisma.Decimal('1597'),
        tipAmount: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('10000'),
        remainingAmount: new Prisma.Decimal('4000'),
        discountAmount: new Prisma.Decimal('0'),
        openedAt: new Date('2026-12-09T12:00:00.000Z'),
        closedAt: null,
        closeReason: null,
        billSplits: [
          {
            id: '7dbe04ea-96a6-4d12-85e0-3f7a9ebd1909',
            status: 'PARTIALLY_PAID',
            splitMode: 'EQUAL',
            createdBySource: 'STAFF',
            participants: [{ status: 'PAID' }, { status: 'PENDING' }],
          },
        ],
      },
    });

    const response = await request(server)
      .get(URL)
      .set('Authorization', auth)
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'PARTIALLY_PAID',
      remainingAmount: '4000',
      taxAmount: '1597',
      activeSplit: { participantCount: 2, paidCount: 1 },
    });
    expect(writeCalls()).toBe(0);
  });
});
