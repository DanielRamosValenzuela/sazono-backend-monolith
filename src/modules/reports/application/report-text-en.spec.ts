import { PaymentMethod } from '@prisma/client';
import { REFUND_REASON_LABELS } from './get-refunds-report.service';
import { CASH_SESSIONS_CSV_HEADERS } from './get-cash-sessions-report.service';
import { OPEN_TABS_CSV_HEADERS } from './get-open-tabs.service';
import { PAYMENTS_CSV_HEADERS } from './get-payments-report.service';
import { REFUNDS_CSV_HEADERS } from './get-refunds-report.service';
import { SALES_BY_HIERARCHY_CSV_HEADERS } from './get-sales-by-hierarchy.service';
import { SALES_BY_METHOD_CSV_HEADERS } from './get-sales-by-method.service';
import {
  RECEIPT_LABELS,
  SALES_BY_ORDER_CSV_HEADERS,
  salesByOrderCsvHeaders,
} from './get-sales-by-order.service';
import { SALES_BY_STAFF_CSV_HEADERS } from './get-sales-by-staff.service';
import {
  SALES_BY_TIME_CSV_HEADERS,
  WEEKDAY_LABELS,
} from './get-sales-by-time.service';
import {
  KPI_LABELS,
  SUMMARY_KPIS_CSV_HEADERS,
} from './get-summary-kpis.service';
import { TIPS_CSV_HEADERS } from './get-tips-report.service';
import {
  CLOSE_REASON_LABELS,
  CREDIT_NOTE_STATUS_LABELS,
  NO_LABEL,
  PAYMENT_SOURCE_LABELS,
  PAYMENT_STATUS_LABELS,
  REFUND_STATUS_LABELS,
  ROLE_LABELS,
  TAB_STATUS_LABELS,
  TIP_PAYOUT_STATUS_LABELS,
  YES_LABEL,
} from './report-labels';
import {
  EN_BILL_PAYMENT_STATUS_LABELS,
  EN_CLOSE_REASON_LABELS,
  EN_CREDIT_NOTE_STATUS_LABELS,
  EN_CSV_HEADERS,
  EN_KPI_LABELS,
  EN_LITERALS,
  EN_METHOD_LABELS,
  EN_PAYMENT_SOURCE_LABELS,
  EN_PAYMENT_STATUS_LABELS,
  EN_RECEIPT_LABELS,
  EN_REFUND_REASON_LABELS,
  EN_REFUND_STATUS_LABELS,
  EN_ROLE_LABELS,
  EN_TAB_STATUS_LABELS,
  EN_TIP_PAYOUT_STATUS_LABELS,
  EN_WEEKDAY_LABELS,
  ES_LITERALS,
  localizeCaja,
  normalizeReportLocale,
  reportLiterals,
  translateExact,
} from './report-text-en';
import { METHOD_LABELS } from './report-types';
import { OPEN_TABS_TRUNCATED_ROW } from './get-open-tabs.service';

const sortedKeys = (value: Record<string, string>) => Object.keys(value).sort();

describe('normalizeReportLocale', () => {
  it('keeps en and falls back to es for anything else', () => {
    expect(normalizeReportLocale('en')).toBe('en');
    expect(normalizeReportLocale('es')).toBe('es');
    expect(normalizeReportLocale('fr')).toBe('es');
    expect(normalizeReportLocale(undefined)).toBe('es');
    expect(normalizeReportLocale(null)).toBe('es');
  });
});

describe('English CSV catalog parity with the Spanish one', () => {
  it('has the same number of non-empty columns for every report', () => {
    const pairs: Array<[string[], string[]]> = [
      [SALES_BY_ORDER_CSV_HEADERS, salesByOrderCsvHeaders('en')],
      [PAYMENTS_CSV_HEADERS, EN_CSV_HEADERS.payments],
      [REFUNDS_CSV_HEADERS, EN_CSV_HEADERS.refunds],
      [SALES_BY_HIERARCHY_CSV_HEADERS, EN_CSV_HEADERS.hierarchy],
      [SALES_BY_METHOD_CSV_HEADERS, EN_CSV_HEADERS.byMethod],
      [SALES_BY_STAFF_CSV_HEADERS, EN_CSV_HEADERS.byStaff],
      [SALES_BY_TIME_CSV_HEADERS, EN_CSV_HEADERS.byTime],
      [SUMMARY_KPIS_CSV_HEADERS, EN_CSV_HEADERS.kpis],
      [TIPS_CSV_HEADERS, EN_CSV_HEADERS.tips],
      [OPEN_TABS_CSV_HEADERS, EN_CSV_HEADERS.openTabs],
      [CASH_SESSIONS_CSV_HEADERS, EN_CSV_HEADERS.cashSessions],
    ];

    for (const [es, en] of pairs) {
      expect(en).toHaveLength(es.length);
      expect(en.every((header) => header.trim().length > 0)).toBe(true);
    }
  });

  it('keeps the sales by order fixed part at 23 columns and appends the English method names', () => {
    expect(EN_CSV_HEADERS.salesByOrder).toHaveLength(23);
    expect(salesByOrderCsvHeaders('en').slice(23)).toEqual(
      Object.keys(METHOD_LABELS).map((key) => EN_METHOD_LABELS[key]),
    );
  });

  it('translates exactly the same keys as the Spanish maps', () => {
    const maps: Array<[Record<string, string>, Record<string, string>]> = [
      [METHOD_LABELS, EN_METHOD_LABELS],
      [TAB_STATUS_LABELS, EN_TAB_STATUS_LABELS],
      [CLOSE_REASON_LABELS, EN_CLOSE_REASON_LABELS],
      [TIP_PAYOUT_STATUS_LABELS, EN_TIP_PAYOUT_STATUS_LABELS],
      [PAYMENT_STATUS_LABELS, EN_PAYMENT_STATUS_LABELS],
      [PAYMENT_SOURCE_LABELS, EN_PAYMENT_SOURCE_LABELS],
      [REFUND_STATUS_LABELS, EN_REFUND_STATUS_LABELS],
      [CREDIT_NOTE_STATUS_LABELS, EN_CREDIT_NOTE_STATUS_LABELS],
      [ROLE_LABELS, EN_ROLE_LABELS],
      [REFUND_REASON_LABELS, EN_REFUND_REASON_LABELS],
    ];

    for (const [es, en] of maps) {
      expect(sortedKeys(en)).toEqual(sortedKeys(es));
    }

    expect(sortedKeys(EN_RECEIPT_LABELS)).toEqual(
      Object.values(RECEIPT_LABELS).sort(),
    );
    expect(sortedKeys(EN_KPI_LABELS)).toEqual(sortedKeys(KPI_LABELS));
    expect(EN_WEEKDAY_LABELS).toHaveLength(WEEKDAY_LABELS.length);
    expect(sortedKeys(EN_BILL_PAYMENT_STATUS_LABELS)).toEqual([
      'Abandonada con pago',
      'Mixto',
      'Pagado',
      'Parcial',
    ]);
    expect(Object.keys(EN_METHOD_LABELS)).toEqual(
      expect.arrayContaining(Object.values(PaymentMethod)),
    );
  });

  it('keeps the Spanish literals identical to the strings the services used before', () => {
    expect(ES_LITERALS.truncated).toBe(OPEN_TABS_TRUNCATED_ROW);
    expect(ES_LITERALS.yes).toBe(YES_LABEL);
    expect(ES_LITERALS.no).toBe(NO_LABEL);
    expect(Object.keys(EN_LITERALS)).toEqual(Object.keys(ES_LITERALS));
    expect(Object.values(EN_LITERALS).every((text) => text.length > 0)).toBe(
      true,
    );
    expect(reportLiterals('es')).toBe(ES_LITERALS);
    expect(reportLiterals('en')).toBe(EN_LITERALS);
  });
});

describe('translateExact and localizeCaja', () => {
  it('only translate in English and only exact values', () => {
    expect(translateExact('es', EN_BILL_PAYMENT_STATUS_LABELS, 'Pagado')).toBe(
      'Pagado',
    );
    expect(translateExact('en', EN_BILL_PAYMENT_STATUS_LABELS, 'Pagado')).toBe(
      'Paid',
    );
    expect(
      translateExact('en', EN_BILL_PAYMENT_STATUS_LABELS, 'Pagado tarde'),
    ).toBe('Pagado tarde');
    expect(
      translateExact('en', EN_BILL_PAYMENT_STATUS_LABELS, null),
    ).toBeNull();
  });

  it('translates the unassigned part of a register list and keeps names', () => {
    expect(localizeCaja('en', 'Ana, Sin asignar, QR/Online')).toBe(
      'Ana, Unassigned, QR/Online',
    );
    expect(localizeCaja('en', 'Barra')).toBe('Barra');
    expect(localizeCaja('es', 'Sin asignar')).toBe('Sin asignar');
    expect(localizeCaja('en', null)).toBeNull();
  });
});
