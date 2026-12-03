import { Prisma } from '@prisma/client';
import { OfflinePaymentRecorderAdapter } from './offline-payment-recorder.adapter';

describe('OfflinePaymentRecorderAdapter', () => {
  const adapter = new OfflinePaymentRecorderAdapter();
  const input = {
    amount: new Prisma.Decimal(5000),
    currency: 'CLP',
    description: 'Pago en caja',
  };

  it('se identifica como proveedor MANUAL', () => {
    expect(adapter.providerName).toBe('MANUAL');
  });

  it('genera una referencia manual unica por pago', async () => {
    const first = await adapter.record(input);
    const second = await adapter.record(input);

    expect(first.providerReference).toMatch(/^manual-[0-9a-f-]{36}$/);
    expect(second.providerReference).not.toBe(first.providerReference);
  });
});
