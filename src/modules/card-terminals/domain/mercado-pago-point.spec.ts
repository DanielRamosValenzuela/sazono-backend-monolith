import { PaymentMethod } from '@prisma/client';
import {
  buildPointOrderBody,
  mapPointOrder,
  pointExpirationTime,
} from './mercado-pago-point';

describe('mercado-pago-point', () => {
  it('arma la orden con monto entero y terminal', () => {
    const body = buildPointOrderBody({
      chargeId: 'abc',
      totalAmount: 3100,
      terminalId: 'NEWLAND_N950__SBX0000001',
      timeoutMs: 120_000,
      printOnTerminal: 'no_ticket',
    });

    expect(body).toEqual({
      type: 'point',
      external_reference: 'abc',
      expiration_time: 'PT2M',
      transactions: { payments: [{ amount: '3100' }] },
      config: {
        point: {
          terminal_id: 'NEWLAND_N950__SBX0000001',
          print_on_terminal: 'no_ticket',
        },
      },
    });
  });

  it('la expiracion nunca baja de un minuto', () => {
    expect(pointExpirationTime(20_000)).toBe('PT1M');
    expect(pointExpirationTime(61_000)).toBe('PT2M');
  });

  it('mapea processed a aprobado con el medio de pago', () => {
    const result = mapPointOrder({
      id: 'ORD1',
      status: 'processed',
      transactions: {
        payments: [
          {
            reference_id: '999',
            payment_method: { id: 'visa', type: 'debit_card' },
          },
        ],
      },
    });

    expect(result).toEqual({
      kind: 'APPROVED',
      approval: {
        providerReference: 'ORD1',
        authorizationCode: '999',
        cardBrand: 'Visa',
        cardLast4: null,
        paymentMethod: PaymentMethod.DEBIT_CARD,
      },
    });
  });

  it.each([
    ['failed', 'DECLINED'],
    ['canceled', 'CANCELLED'],
    ['expired', 'CANCELLED'],
    ['created', 'WAITING'],
    ['at_terminal', 'WAITING'],
    ['action_required', 'WAITING'],
  ])('mapea %s a %s', (status, kind) => {
    expect(mapPointOrder({ id: 'ORD1', status }).kind).toBe(kind);
  });
});
