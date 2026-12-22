export function labelOf(
  labels: Record<string, string>,
  key: string | null | undefined,
): string | null {
  if (key === null || key === undefined || key === '') {
    return null;
  }

  return labels[key] ?? key;
}

export const TAB_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Abierta',
  PARTIALLY_PAID: 'Pago parcial',
  PAID: 'Pagada',
  PAYMENT_COMPLETED: 'Pago completado',
  CLOSED: 'Cerrada',
  ABANDONED: 'Abandonada',
  VOID: 'Anulada',
};

export const CLOSE_REASON_LABELS: Record<string, string> = {
  'auto-expired': 'Cierre automático por inactividad',
};

export const TIP_PAYOUT_STATUS_LABELS: Record<string, string> = {
  NO_CARD_TIPS: 'Sin propinas con tarjeta',
  PENDING: 'En plazo',
  OVERDUE: 'Vencida',
  DELIVERED: 'Entregada',
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente',
  AUTHORIZED: 'Autorizado',
  PAID: 'Pagado',
  FAILED: 'Fallido',
  REFUNDED: 'Reembolsado',
  CANCELLED: 'Cancelado',
};

export const PAYMENT_SOURCE_LABELS: Record<string, string> = {
  WEB_QR: 'QR/Online',
  CASHIER: 'Cajero',
  WAITER: 'Mesero',
};

export const REFUND_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente',
  SUCCEEDED: 'Realizado',
  FAILED: 'Fallido',
  REQUIRES_MANUAL_REVIEW: 'Requiere revisión manual',
};

export const CREDIT_NOTE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente',
  ISSUED: 'Emitida',
  REJECTED: 'Rechazada',
  VOIDED: 'Anulada',
};

export const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Administrador',
  SUPERVISOR: 'Supervisor',
  CASHIER: 'Cajero',
  WAITER: 'Mesero',
  KITCHEN: 'Cocina',
  BAR: 'Barra',
};

export const DISCOUNT_REASON_LABELS: Record<string, string> = {
  COURTESY: 'Cortesía',
  CUSTOMER_COMPLAINT: 'Reclamo del cliente',
  STAFF_MEAL: 'Comida del personal',
  PROMOTION: 'Promoción',
  LOYALTY: 'Fidelización',
  PRICE_ERROR: 'Error de precio',
  OTHER: 'Otro',
};

export const TIME_BUCKET_FILE_SLUGS: Record<string, string> = {
  hour: 'hora',
  weekday: 'dia-semana',
  day: 'dia',
  month: 'mes',
};

export const OPEN_TAB_KIND_FILE_SLUGS: Record<string, string> = {
  open: 'abiertas',
  abandoned: 'abandonadas',
  cancelled: 'anuladas',
};

export const YES_LABEL = 'Sí';
export const NO_LABEL = 'No';
