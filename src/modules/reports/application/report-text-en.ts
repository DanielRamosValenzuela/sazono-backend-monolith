export type ReportLocale = 'es' | 'en';

export function normalizeReportLocale(value?: string | null): ReportLocale {
  return value === 'en' ? 'en' : 'es';
}

export const EN_CSV_HEADERS = {
  salesByOrder: [
    'Closing date',
    'Order',
    'Register',
    'Table',
    'Zone',
    'Waiter',
    'Cashier',
    'Guests',
    'Payment',
    'Total',
    'Discounts',
    'To pay',
    'Tip',
    'No. of payments',
    'Receipt',
    'Receipt no.',
    'Refunded',
    'Tip refunded',
    'Net',
    'Net excl. VAT',
    'Exempt',
    'VAT',
    'Bill no.',
  ],
  payments: [
    'Date',
    'Payment date',
    'Type',
    'Order',
    'Table',
    'Payment method',
    'Provider',
    'Reference',
    'Status',
    'Provider status',
    'Provider detail',
    'Failure reason',
    'Amount',
    'Tip',
    'Total charged',
    'Register',
    'Cashier',
    'Source',
    'Refunded',
    'Tip refunded',
  ],
  refunds: [
    'Date',
    'Order',
    'Table',
    'Payment method',
    'Provider',
    'Amount',
    'Consumption',
    'Tip',
    'Net',
    'VAT',
    'Reason',
    'Detail',
    'Recorded by',
    'Role',
    'Approved by',
    'Cashier',
    'Refund method',
    'Status',
    'Credit note',
    'Credit note number',
  ],
  hierarchy: [
    'Hierarchy',
    'Type',
    'Level',
    'Amount',
    'Quantity',
    'Share (%)',
    'Cancelled',
    'Average price',
  ],
  byMethod: [
    'Payment method',
    'No. of payments',
    'Amount',
    'Tip',
    'Refunded',
    'Net',
    'Share %',
  ],
  byStaff: [
    'Name',
    'Bills',
    'Guests',
    'Amount',
    'Refunded',
    'Net',
    'Average ticket',
    'Tip',
    'Tip per bill',
  ],
  byTime: [
    'Period',
    'Bills',
    'Guests',
    'Amount',
    'Refunded',
    'Net',
    'Average ticket',
    'Tip',
  ],
  kpis: ['Indicator', 'Current', 'Previous', 'Change', 'Change %'],
  tips: [
    'Waiter',
    'Bills',
    'Sales',
    'Tip',
    '% of sales',
    'Returned',
    'Tip payable',
    'Cash tip',
    'Card tip',
    'Other methods tip',
    'Card within term',
    'Card overdue',
    'Oldest card',
    'Due',
    'Days outstanding',
    'Status',
  ],
  openTabs: [
    'Order',
    'Table',
    'Zone',
    'Waiter',
    'Customer',
    'Guests',
    'Status',
    'Opened',
    'Closed',
    'Minutes',
    'Total',
    'Paid',
    'Pending',
    'Alert',
    'Reason',
    'Cancelled orders',
    'Cancelled amount',
  ],
  cashSessions: [
    'Register',
    'Cashier',
    'Status',
    'Opened',
    'Closed',
    'Opening float',
    'Cash sales',
    'Movements',
    'Expected',
    'Counted',
    'Difference',
    'Forced',
    'Note',
  ],
};

export const EN_METHOD_LABELS: Record<string, string> = {
  CASH: 'Cash',
  CREDIT_CARD: 'Credit card',
  DEBIT_CARD: 'Debit card',
  TRANSFER: 'Bank transfer',
  MERCADO_PAGO: 'Mercado Pago',
  VOUCHER: 'Voucher',
  MACH: 'MACH',
  OTHER: 'Other',
  SIN_CLASIFICAR: 'Unclassified',
};

export const EN_TAB_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  PARTIALLY_PAID: 'Partially paid',
  PAID: 'Paid',
  PAYMENT_COMPLETED: 'Payment completed',
  CLOSED: 'Closed',
  ABANDONED: 'Abandoned',
  VOID: 'Voided',
};

export const EN_CLOSE_REASON_LABELS: Record<string, string> = {
  'auto-expired': 'Automatic close due to inactivity',
};

export const EN_TIP_PAYOUT_STATUS_LABELS: Record<string, string> = {
  NO_CARD_TIPS: 'No card tips',
  PENDING: 'Within term',
  OVERDUE: 'Overdue',
  DELIVERED: 'Delivered',
};

export const EN_PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  AUTHORIZED: 'Authorized',
  PAID: 'Paid',
  FAILED: 'Failed',
  REFUNDED: 'Refunded',
  CANCELLED: 'Cancelled',
};

export const EN_PAYMENT_SOURCE_LABELS: Record<string, string> = {
  WEB_QR: 'QR/Online',
  CASHIER: 'Cashier',
  WAITER: 'Waiter',
};

export const EN_REFUND_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  SUCCEEDED: 'Completed',
  FAILED: 'Failed',
  REQUIRES_MANUAL_REVIEW: 'Needs manual review',
};

export const EN_CREDIT_NOTE_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  ISSUED: 'Issued',
  REJECTED: 'Rejected',
  VOIDED: 'Voided',
};

export const EN_ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Administrator',
  SUPERVISOR: 'Supervisor',
  CASHIER: 'Cashier',
  WAITER: 'Waiter',
  KITCHEN: 'Kitchen',
  BAR: 'Bar',
};

export const EN_REFUND_REASON_LABELS: Record<string, string> = {
  CUSTOMER_COMPLAINT: 'Customer complaint',
  WRONG_ORDER: 'Wrong order',
  DISH_UNAVAILABLE: 'Dish unavailable',
  QUALITY_ISSUE: 'Quality issue',
  DUPLICATE_CHARGE: 'Duplicate charge',
  CASHIER_ERROR: 'Cashier error',
  OTHER: 'Other',
};

export const EN_REFUND_METHOD_LABELS: Record<string, string> = {
  CASH_MANUAL: 'Manual cash',
  GATEWAY: 'Payment gateway',
  MANUAL_EXTERNAL: 'Manual external',
};

export const EN_RECEIPT_LABELS: Record<string, string> = {
  'Boleta afecta': 'Taxable receipt',
  'Boleta exenta': 'Exempt receipt',
};

export const EN_BILL_PAYMENT_STATUS_LABELS: Record<string, string> = {
  Pagado: 'Paid',
  Mixto: 'Mixed',
  Parcial: 'Partial',
  'Abandonada con pago': 'Abandoned with payment',
};

export const EN_WEEKDAY_LABELS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export const EN_KPI_LABELS: Record<string, string> = {
  grossSales: 'Gross sales',
  refunded: 'Refunded',
  netSales: 'Net sales',
  tips: 'Tips',
  bills: 'Bills',
  averageTicket: 'Average ticket',
  guests: 'Guests',
  tablesTurnover: 'Table turnover per day',
};

export const ES_LITERALS = {
  total: 'TOTAL',
  otherPeriod: 'REEMBOLSOS DE OTROS PERIODOS',
  discountOnly: 'CUENTAS CERRADAS 100% CON DESCUENTO SIN COBRO',
  refundsNotAssigned: 'REEMBOLSOS (no asignados a productos)',
  truncated: 'RESULTADO TRUNCADO: refina el rango o los filtros',
  payment: 'Pago',
  attempt: 'Intento',
  station: 'Estacion',
  product: 'Producto',
  category: 'Categoria',
  sessionOpen: 'ABIERTA',
  sessionClosed: 'CERRADA',
  forcedYes: 'SI',
  forcedNo: 'NO',
  yes: 'Sí',
  no: 'No',
  unassigned: 'Sin asignar',
};

export type ReportLiteralKey = keyof typeof ES_LITERALS;

export const EN_LITERALS: Record<ReportLiteralKey, string> = {
  total: 'TOTAL',
  otherPeriod: 'REFUNDS FROM OTHER PERIODS',
  discountOnly: 'BILLS CLOSED 100% DISCOUNTED WITHOUT PAYMENT',
  refundsNotAssigned: 'REFUNDS (not assigned to products)',
  truncated: 'TRUNCATED RESULT: narrow the range or the filters',
  payment: 'Payment',
  attempt: 'Attempt',
  station: 'Station',
  product: 'Product',
  category: 'Category',
  sessionOpen: 'OPEN',
  sessionClosed: 'CLOSED',
  forcedYes: 'YES',
  forcedNo: 'NO',
  yes: 'Yes',
  no: 'No',
  unassigned: 'Unassigned',
};

export function reportLiterals(
  locale: ReportLocale,
): Record<ReportLiteralKey, string> {
  return locale === 'en' ? EN_LITERALS : ES_LITERALS;
}

export function translateExact(
  locale: ReportLocale,
  catalog: Record<string, string>,
  value: string | null | undefined,
): string | null | undefined {
  if (locale !== 'en' || value === null || value === undefined) {
    return value;
  }

  return catalog[value] ?? value;
}

const EN_CAJA_LABELS: Record<string, string> = {
  [ES_LITERALS.unassigned]: EN_LITERALS.unassigned,
};

export function localizeCaja(
  locale: ReportLocale,
  caja: string | null | undefined,
): string | null | undefined {
  if (locale !== 'en' || !caja) {
    return caja;
  }

  return caja
    .split(', ')
    .map((part) => EN_CAJA_LABELS[part] ?? part)
    .join(', ');
}
