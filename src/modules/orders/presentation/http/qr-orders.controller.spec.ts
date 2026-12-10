import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TRACKER,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { qrTokenThrottleTracker } from '../../../../common/http/qr-token-throttle-tracker';
import type { CancelQrOrderService } from '../../application/cancel-qr-order.service';
import type { CreateQrOrderService } from '../../application/create-qr-order.service';
import type { ListQrSessionOrdersService } from '../../application/list-qr-session-orders.service';
import { QrOrdersController } from './qr-orders.controller';

const handler = (name: keyof QrOrdersController): object =>
  Reflect.get(QrOrdersController.prototype, name);

describe('QrOrdersController order creation', () => {
  const executeMock = jest.fn().mockResolvedValue({ orderId: 'order-1' });
  const controller = new QrOrdersController(
    { execute: executeMock } as unknown as CreateQrOrderService,
    {} as ListQrSessionOrdersService,
    {} as CancelQrOrderService,
  );

  it('limits order creation to 10 requests per minute', () => {
    expect(
      Reflect.getMetadata(
        THROTTLER_LIMIT + 'default',
        handler('createQrOrder'),
      ),
    ).toBe(10);
    expect(
      Reflect.getMetadata(THROTTLER_TTL + 'default', handler('createQrOrder')),
    ).toBe(60_000);
  });

  it('counts per client and per QR token so a busy table does not lock out the others', () => {
    const tracker = Reflect.getMetadata(
      THROTTLER_TRACKER + 'default',
      handler('createQrOrder'),
    ) as (req: unknown) => string;

    expect(tracker).toBe(qrTokenThrottleTracker);
    expect(
      tracker({ ip: '203.0.113.7', params: { qrToken: 'table-a' } }),
    ).not.toBe(tracker({ ip: '203.0.113.7', params: { qrToken: 'table-b' } }));
  });

  it('keeps the route public without any guard', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, handler('createQrOrder')),
    ).toBeUndefined();
  });

  it('still delegates to the service with the parsed idempotency key', async () => {
    const dto = { items: [{ menuItemId: 'item-1', quantity: 1 }] };

    await controller.createQrOrder('qr-token-1', dto, undefined);

    expect(executeMock).toHaveBeenCalledWith('qr-token-1', dto, undefined);
  });
});
