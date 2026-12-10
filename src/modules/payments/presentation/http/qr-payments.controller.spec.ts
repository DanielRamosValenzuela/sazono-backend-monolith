import {
  BadRequestException,
  ValidationPipe,
  type ArgumentMetadata,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  HEADERS_METADATA,
  HTTP_CODE_METADATA,
} from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TRACKER,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { Request } from 'express';
import { qrTokenThrottleTracker } from '../../../../common/http/qr-token-throttle-tracker';
import { validationExceptionFactory } from '../../../../common/http/validation-exception.factory';
import type { CancelBillSplitService } from '../../application/cancel-bill-split.service';
import type { CreateDinerBillSplitService } from '../../application/create-diner-bill-split.service';
import type { GetBillSplitParticipantService } from '../../application/get-bill-split-participant.service';
import type { GetQrBillService } from '../../application/get-qr-bill.service';
import type { GetQrBillSplitService } from '../../application/get-qr-bill-split.service';
import type { GetQrOrderPaymentStatusService } from '../../application/get-qr-order-payment-status.service';
import type { GetQrPaymentConfigService } from '../../application/get-qr-payment-config.service';
import type { PayBillSplitParticipantService } from '../../application/pay-bill-split-participant.service';
import type { PayQrBillService } from '../../application/pay-qr-bill.service';
import type { PayQrOrderService } from '../../application/pay-qr-order.service';
import type { StartRedirectPaymentService } from '../../application/start-redirect-payment.service';
import { CreateDinerBillSplitDto } from './dto/diner-split.dto';
import { QrPaymentsController } from './qr-payments.controller';

const QR = 'qr-token-1';
const ITEM = '33333333-3333-4333-8333-333333333333';

const handler = (name: keyof QrPaymentsController): object =>
  Reflect.get(QrPaymentsController.prototype, name) as object;

describe('QrPaymentsController diner split routes', () => {
  const getItems = jest.fn().mockResolvedValue({ items: [] });
  const getCurrent = jest.fn().mockResolvedValue(null);
  const createSplit = jest.fn().mockResolvedValue({ billSplitId: 'split-1' });
  const cancelSplit = jest.fn().mockResolvedValue({ billSplitId: 'split-1' });
  const controller = new QrPaymentsController(
    {} as PayQrOrderService,
    {} as PayQrBillService,
    {} as GetQrBillService,
    {} as GetQrOrderPaymentStatusService,
    {} as GetQrPaymentConfigService,
    {} as PayBillSplitParticipantService,
    {} as GetBillSplitParticipantService,
    {} as StartRedirectPaymentService,
    {
      executeItems: getItems,
      executeCurrent: getCurrent,
    } as unknown as GetQrBillSplitService,
    { execute: createSplit } as unknown as CreateDinerBillSplitService,
    { executeForDiner: cancelSplit } as unknown as CancelBillSplitService,
  );
  const request = {
    ip: '203.0.113.7',
    headers: { 'user-agent': 'jest' },
  } as unknown as Request;
  const dto = { mode: 'EQUAL', people: 3 } as CreateDinerBillSplitDto;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    'getQrBillItems',
    'getQrCurrentSplit',
    'createQrSplit',
    'cancelQrSplit',
  ] as const)('keeps %s public without any guard', (name) => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, QrPaymentsController),
    ).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, handler(name))).toBeUndefined();
  });

  it.each([
    ['getQrBillItems', 60],
    ['getQrCurrentSplit', 120],
    ['createQrSplit', 10],
    ['cancelQrSplit', 10],
  ] as const)('limits %s to %s requests per minute', (name, limit) => {
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler(name)),
    ).toBe(limit);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler(name))).toBe(
      60_000,
    );
  });

  it.each([
    'getQrBillItems',
    'getQrCurrentSplit',
    'createQrSplit',
    'cancelQrSplit',
  ] as const)('answers %s with Cache-Control private, no-store', (name) => {
    expect(Reflect.getMetadata(HEADERS_METADATA, handler(name))).toEqual([
      { name: 'Cache-Control', value: 'private, no-store' },
    ]);
  });

  it('answers cancel with 200 and keeps the default 201 for create', () => {
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, handler('cancelQrSplit')),
    ).toBe(200);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, handler('createQrSplit')),
    ).toBeUndefined();
  });

  it('delegates the two reads to the split reader', async () => {
    await controller.getQrBillItems(QR);
    await controller.getQrCurrentSplit(QR);

    expect(getItems).toHaveBeenCalledWith(QR);
    expect(getCurrent).toHaveBeenCalledWith(QR);
  });

  it('creates without an Idempotency-Key and passes the request meta', async () => {
    await controller.createQrSplit(QR, dto, request);

    expect(createSplit).toHaveBeenCalledWith(QR, dto, undefined, {
      ip: '203.0.113.7',
      userAgent: 'jest',
    });
  });

  it('forwards a valid Idempotency-Key', async () => {
    await controller.createQrSplit(QR, dto, request, 'split-0123456789');

    expect(createSplit).toHaveBeenCalledWith(
      QR,
      dto,
      'split-0123456789',
      expect.anything(),
    );
  });

  it.each(['short', 'has spaces in it', 'x'.repeat(101), ''])(
    'rejects the malformed Idempotency-Key "%s"',
    (key) => {
      let thrown: unknown;

      try {
        void controller.createQrSplit(QR, dto, request, key);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(BadRequestException);
      expect(
        (thrown as BadRequestException).getResponse() as { code: string },
      ).toMatchObject({ code: 'SPLIT_IDEMPOTENCY_KEY_INVALID' });
      expect(createSplit).not.toHaveBeenCalled();
    },
  );

  it('cancels through the diner flow with the request meta', async () => {
    await controller.cancelQrSplit(QR, request);

    expect(cancelSplit).toHaveBeenCalledWith(QR, {
      ip: '203.0.113.7',
      userAgent: 'jest',
    });
  });
});

describe('CreateDinerBillSplitDto validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    exceptionFactory: validationExceptionFactory,
    transformOptions: { enableImplicitConversion: true },
  });
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: CreateDinerBillSplitDto,
  };
  const run = (value: unknown) =>
    pipe.transform(value, metadata) as Promise<CreateDinerBillSplitDto>;

  it('accepts partes iguales and mis productos bodies', async () => {
    await expect(run({ mode: 'EQUAL', people: 3 })).resolves.toMatchObject({
      mode: 'EQUAL',
      people: 3,
    });
    await expect(
      run({
        mode: 'ITEMS',
        items: [{ billItemId: ITEM, quantity: 2 }],
        replaceActive: true,
      }),
    ).resolves.toMatchObject({ mode: 'ITEMS', replaceActive: true });
  });

  it.each([
    ['people below 2', { mode: 'EQUAL', people: 1 }],
    ['people above 10', { mode: 'EQUAL', people: 11 }],
    ['people as a JSON string', { mode: 'EQUAL', people: '3' }],
    ['people as a decimal', { mode: 'EQUAL', people: 2.5 }],
    ['people missing', { mode: 'EQUAL' }],
    ['unknown mode', { mode: 'X', people: 3 }],
    ['empty body', {}],
    [
      'replaceActive as a JSON string',
      {
        mode: 'EQUAL',
        people: 3,
        replaceActive: 'false',
      },
    ],
    ['unknown field', { mode: 'EQUAL', people: 3, extra: 1 }],
    ['empty items', { mode: 'ITEMS', items: [] }],
    ['items missing', { mode: 'ITEMS' }],
    [
      'quantity zero',
      { mode: 'ITEMS', items: [{ billItemId: ITEM, quantity: 0 }] },
    ],
    [
      'quantity above 99',
      { mode: 'ITEMS', items: [{ billItemId: ITEM, quantity: 100 }] },
    ],
    [
      'quantity as a JSON string',
      {
        mode: 'ITEMS',
        items: [{ billItemId: ITEM, quantity: '1' }],
      },
    ],
    [
      'invalid uuid',
      { mode: 'ITEMS', items: [{ billItemId: 'abc', quantity: 1 }] },
    ],
    [
      'more than 50 items',
      {
        mode: 'ITEMS',
        items: Array.from({ length: 51 }, () => ({
          billItemId: ITEM,
          quantity: 1,
        })),
      },
    ],
  ])('rejects %s with VALIDATION_FAILED', async (_label, body) => {
    const error = await run(body).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(
      (error as BadRequestException).getResponse() as { code: string },
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('QrPaymentsController diner payment routes', () => {
  const payOrder = jest.fn().mockResolvedValue({ paymentId: 'p-1' });
  const payBill = jest.fn().mockResolvedValue({ paymentId: 'p-2' });
  const payParticipant = jest.fn().mockResolvedValue({ paymentId: 'p-3' });
  const controller = new QrPaymentsController(
    { execute: payOrder } as unknown as PayQrOrderService,
    { execute: payBill } as unknown as PayQrBillService,
    {} as GetQrBillService,
    {} as GetQrOrderPaymentStatusService,
    {} as GetQrPaymentConfigService,
    { execute: payParticipant } as unknown as PayBillSplitParticipantService,
    {} as GetBillSplitParticipantService,
    {} as StartRedirectPaymentService,
    {} as GetQrBillSplitService,
    {} as CreateDinerBillSplitService,
    {} as CancelBillSplitService,
  );
  const ORDER = '44444444-4444-4444-8444-444444444444';
  const KEY = 'intent-0123456789';
  const calls = {
    order: (key?: string) =>
      controller.payQrOrder(QR, ORDER, { tipAmount: '0' }, key),
    bill: (key?: string) => controller.payQrBill(QR, { amount: '1000' }, key),
    participant: (key?: string) =>
      controller.payBillSplitParticipant('part-token', {}, key),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('forwards a valid Idempotency-Key to the three payment services', async () => {
    await calls.order(KEY);
    await calls.bill(KEY);
    await calls.participant(KEY);

    expect(payOrder).toHaveBeenCalledWith(QR, ORDER, expect.anything(), KEY);
    expect(payBill).toHaveBeenCalledWith(QR, expect.anything(), KEY);
    expect(payParticipant).toHaveBeenCalledWith(
      'part-token',
      expect.anything(),
      KEY,
    );
  });

  it('passes undefined to the services when the header is missing', async () => {
    await calls.order();
    await calls.bill();
    await calls.participant();

    expect(payOrder.mock.calls[0][3]).toBeUndefined();
    expect(payBill.mock.calls[0][2]).toBeUndefined();
    expect(payParticipant.mock.calls[0][2]).toBeUndefined();
  });

  it.each(['order', 'bill', 'participant'] as const)(
    'rejects a malformed Idempotency-Key on the %s route with PAYMENT_IDEMPOTENCY_KEY_INVALID',
    (route) => {
      for (const key of ['short', 'has spaces in it', 'x'.repeat(101), '']) {
        let thrown: unknown;

        try {
          void calls[route](key);
        } catch (error) {
          thrown = error;
        }

        expect(thrown).toBeInstanceOf(BadRequestException);
        expect(
          (thrown as BadRequestException).getResponse() as { code: string },
        ).toMatchObject({ code: 'PAYMENT_IDEMPOTENCY_KEY_INVALID' });
      }

      expect(payOrder).not.toHaveBeenCalled();
      expect(payBill).not.toHaveBeenCalled();
      expect(payParticipant).not.toHaveBeenCalled();
    },
  );
});

describe('QrPaymentsController pay routes throttling', () => {
  const payRoutes = [
    'payQrOrder',
    'startQrOrderRedirectPayment',
    'payQrBill',
    'startQrBillRedirectPayment',
    'payBillSplitParticipant',
    'startSplitParticipantRedirectPayment',
  ] as const;

  it.each(payRoutes)('limits %s to 10 requests per minute', (name) => {
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler(name)),
    ).toBe(10);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler(name))).toBe(
      60_000,
    );
  });

  it.each(payRoutes)(
    'counts %s per client and per QR or participant token, not per client only',
    (name) => {
      const tracker = Reflect.getMetadata(
        THROTTLER_TRACKER + 'default',
        handler(name),
      ) as (req: unknown) => string;

      expect(tracker).toBe(qrTokenThrottleTracker);
      expect(
        tracker({ ip: '203.0.113.7', params: { qrToken: 'table-a' } }),
      ).not.toBe(
        tracker({ ip: '203.0.113.7', params: { qrToken: 'table-b' } }),
      );
    },
  );

  it.each(payRoutes)('keeps %s public without any guard', (name) => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler(name))).toBeUndefined();
  });
});
