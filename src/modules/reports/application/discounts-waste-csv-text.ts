import { DISCOUNT_REASON_LABELS } from './report-labels';

export type CsvLocale = 'es' | 'en';

export function normalizeCsvLocale(value?: string): CsvLocale {
  return value === 'en' ? 'en' : 'es';
}

type DiscountsCsvText = {
  headers: string[];
  percent: string;
  fixed: string;
  active: string;
  voided: string;
  yes: string;
  no: string;
  truncated: string;
  reasons: Record<string, string>;
};

type WasteCsvText = {
  headers: string[];
  total: string;
};

export const DISCOUNTS_CSV_TEXT: Record<CsvLocale, DiscountsCsvText> = {
  es: {
    headers: [
      'Fecha',
      'Comanda',
      'Mesa',
      'Línea',
      'Tipo',
      'Valor',
      'Monto',
      'Motivo',
      'Detalle del motivo',
      'Aplicado por',
      'Aprobado por',
      'Estado',
      'Motivo de anulación',
      'Alerta',
    ],
    percent: 'Porcentaje',
    fixed: 'Monto fijo',
    active: 'Vigente',
    voided: 'Anulado',
    yes: 'Sí',
    no: 'No',
    truncated: 'RESULTADO TRUNCADO: refina el rango o los filtros',
    reasons: DISCOUNT_REASON_LABELS,
  },
  en: {
    headers: [
      'Date',
      'Order',
      'Table',
      'Line',
      'Type',
      'Value',
      'Amount',
      'Reason',
      'Reason detail',
      'Applied by',
      'Approved by',
      'Status',
      'Void reason',
      'Alert',
    ],
    percent: 'Percent',
    fixed: 'Fixed amount',
    active: 'Active',
    voided: 'Voided',
    yes: 'Yes',
    no: 'No',
    truncated: 'TRUNCATED RESULT: narrow the range or the filters',
    reasons: {
      COURTESY: 'Courtesy',
      CUSTOMER_COMPLAINT: 'Customer complaint',
      STAFF_MEAL: 'Staff meal',
      PROMOTION: 'Promotion',
      LOYALTY: 'Loyalty',
      PRICE_ERROR: 'Price error',
      OTHER: 'Other',
    },
  },
};

export const WASTE_CSV_TEXT: Record<CsvLocale, WasteCsvText> = {
  es: {
    headers: ['Producto', 'Estación', 'Cantidad', 'Monto', 'Reembolsos'],
    total: 'TOTAL',
  },
  en: {
    headers: ['Product', 'Station', 'Quantity', 'Amount', 'Refunds'],
    total: 'TOTAL',
  },
};
