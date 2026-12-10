export const TIMEOUT_FAILURE_REASON =
  'La sesion de pago expiro antes de que el cliente completara el pago.';
export const ABORTED_FAILURE_REASON =
  'El cliente cancelo el pago en la pasarela.';
export const UNKNOWN_TOKEN_FAILURE_REASON =
  'No encontramos un intento de pago pendiente asociado a este token.';
export const MISSING_ADAPTER_FAILURE_REASON =
  'La pasarela de pago de este intento ya no esta registrada.';
export const UNEXPECTED_REDIRECT_FAILURE_REASON =
  'La pasarela devolvio una respuesta inesperada al confirmar el pago.';
export const GENERIC_REJECTED_FAILURE_REASON =
  'El pago fue rechazado por el proveedor.';
export const UNRECONCILED_APPROVAL_FAILURE_REASON =
  'El pago fue aprobado por el proveedor pero no se pudo reconciliar automaticamente. Contacta a soporte.';
export const AUTO_REFUNDED_FAILURE_REASON =
  'No pudimos registrar tu pago porque la cuenta cambio mientras pagabas. El cobro fue devuelto automaticamente.';
export const NOT_FOUND_AT_PROVIDER_FAILURE_REASON =
  'La pasarela de pago no tiene un registro de esta transaccion. El intento se marca como fallido.';
export const MISSING_PROVIDER_REFERENCE_FAILURE_REASON =
  'El intento de pago no tiene una referencia de la pasarela para reconciliarlo.';
export const NETWORK_ERROR_FAILURE_REASON =
  'No pudimos comunicarnos con la pasarela de pago. Intenta nuevamente.';

export const CONFIRM_REDIRECT_FAILURE_CODES = [
  'PAYMENT_ABORTED',
  'PAYMENT_TIMEOUT',
  'PAYMENT_NOT_FOUND',
  'PAYMENT_REJECTED',
  'PAYMENT_APPROVED_UNRECONCILED',
  'GATEWAY_UNAVAILABLE',
] as const;

export type ConfirmRedirectFailureCode =
  (typeof CONFIRM_REDIRECT_FAILURE_CODES)[number];

const GATEWAY_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  NETWORK_ERROR_FAILURE_REASON,
  MISSING_ADAPTER_FAILURE_REASON,
  UNEXPECTED_REDIRECT_FAILURE_REASON,
  NOT_FOUND_AT_PROVIDER_FAILURE_REASON,
  MISSING_PROVIDER_REFERENCE_FAILURE_REASON,
]);

export function failureCodeFor(
  status: 'APPROVED' | 'REJECTED' | 'ABORTED' | 'TIMEOUT',
  failureReason?: string | null,
): ConfirmRedirectFailureCode | undefined {
  if (status === 'APPROVED') {
    return undefined;
  }

  if (status === 'ABORTED' || failureReason === ABORTED_FAILURE_REASON) {
    return 'PAYMENT_ABORTED';
  }

  if (status === 'TIMEOUT' || failureReason === TIMEOUT_FAILURE_REASON) {
    return 'PAYMENT_TIMEOUT';
  }

  if (failureReason === UNKNOWN_TOKEN_FAILURE_REASON) {
    return 'PAYMENT_NOT_FOUND';
  }

  if (failureReason === UNRECONCILED_APPROVAL_FAILURE_REASON) {
    return 'PAYMENT_APPROVED_UNRECONCILED';
  }

  if (failureReason && GATEWAY_UNAVAILABLE_REASONS.has(failureReason)) {
    return 'GATEWAY_UNAVAILABLE';
  }

  return 'PAYMENT_REJECTED';
}
