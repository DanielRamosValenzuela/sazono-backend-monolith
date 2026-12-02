import { PaymentMethod, PaymentStatus, RefundMethod } from '@prisma/client';
import { businessDateKey } from '../../../common/time/restaurant-time';
import { MERCADOPAGO_PROVIDER_NAME } from './mercado-pago-status';
import { TRANSBANK_PROVIDER_NAME } from './transbank-status';

export type RefundModeDeniedCode =
  'REFUND_PAYMENT_NOT_PAID' | 'REFUND_ADMIN_ONLY' | 'REFUND_CASHIER_DAY_LIMIT';

export const REFUND_MODE_MESSAGES: Record<RefundModeDeniedCode, string> = {
  REFUND_PAYMENT_NOT_PAID: 'Solo se pueden reembolsar pagos cobrados.',
  REFUND_ADMIN_ONLY:
    'Solo un administrador puede registrar el reembolso de pagos que no son en efectivo.',
  REFUND_CASHIER_DAY_LIMIT:
    'El cajero solo puede reembolsar pagos en efectivo cobrados hoy. Pide a un administrador.',
};

export type RefundModeInput = {
  payment: {
    status: PaymentStatus;
    provider: string;
    method: PaymentMethod | null;
    paidAt: Date | null;
    createdAt: Date;
    providerReference?: string | null;
    gatewayMeta?: unknown;
  };
  registerAsManual?: boolean;
  isAdmin: boolean;
  now: Date;
  timeZone: string;
  businessDayStartHour?: number;
};

export type RefundModeResult =
  | { allowed: true; method: RefundMethod }
  | {
      allowed: false;
      code: RefundModeDeniedCode;
      message: string;
      method: RefundMethod | null;
    };

export function supportsGatewayRefund(payment: {
  provider: string;
  providerReference?: string | null;
  gatewayMeta?: unknown;
}): boolean {
  if (!payment.providerReference) {
    return false;
  }

  if (payment.provider === MERCADOPAGO_PROVIDER_NAME) {
    return true;
  }

  if (payment.provider !== TRANSBANK_PROVIDER_NAME) {
    return false;
  }

  const meta = payment.gatewayMeta;

  return (
    !!meta &&
    typeof meta === 'object' &&
    typeof (meta as Record<string, unknown>).buy_order === 'string' &&
    typeof (meta as Record<string, unknown>).childCommerceCode === 'string'
  );
}

export function resolveRefundMode(input: RefundModeInput): RefundModeResult {
  const { payment, isAdmin, now, timeZone } = input;
  const startHour = input.businessDayStartHour ?? 0;
  const deny = (
    code: RefundModeDeniedCode,
    method: RefundMethod | null,
  ): RefundModeResult => ({
    allowed: false,
    code,
    message: REFUND_MODE_MESSAGES[code],
    method,
  });

  if (payment.status !== PaymentStatus.PAID) {
    return deny('REFUND_PAYMENT_NOT_PAID', null);
  }

  const isCash =
    payment.provider === 'MANUAL' && payment.method === PaymentMethod.CASH;
  const method = isCash
    ? RefundMethod.CASH_MANUAL
    : !input.registerAsManual && supportsGatewayRefund(payment)
      ? RefundMethod.GATEWAY
      : RefundMethod.MANUAL_EXTERNAL;

  if (method !== RefundMethod.CASH_MANUAL && !isAdmin) {
    return deny('REFUND_ADMIN_ONLY', method);
  }

  if (
    method === RefundMethod.CASH_MANUAL &&
    !isAdmin &&
    businessDateKey(
      payment.paidAt ?? payment.createdAt,
      timeZone,
      startHour,
    ) !== businessDateKey(now, timeZone, startHour)
  ) {
    return deny('REFUND_CASHIER_DAY_LIMIT', method);
  }

  return { allowed: true, method };
}
