import { LoginProfileType } from '../../auth/dto/login.dto';
import type {
  PaymentReportRecord,
  PaymentStatusTotalRecord,
  ReportsPrismaRepository,
} from '../infrastructure/reports.prisma.repository';
import {
  GetPaymentsReportService,
  PAYMENTS_CSV_HEADERS,
  buildPaymentsReportRow,
  buildPaymentsReportTotals,
} from './get-payments-report.service';
import type { ReportScopeService } from './report-scope.service';
import { EN_CSV_HEADERS } from './report-text-en';
import { EMPTY_FILTERS, type ReportScope } from './report-types';

const BOM = String.fromCharCode(0xfeff);

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

const scope: ReportScope = {
  branchId: 'branch-1',
  timeZone: 'America/Santiago',
  businessDayStartHour: 0,
  from: '2026-07-14',
  to: '2026-07-15',
  start: new Date('2026-07-14T04:00:00.000Z'),
  end: new Date('2026-07-16T04:00:00.000Z'),
  cashierId: null,
  methods: [],
  cashierScoped: false,
  filters: EMPTY_FILTERS,
};

function record(extra: Partial<PaymentReportRecord> = {}): PaymentReportRecord {
  return {
    kind: 'PAYMENT',
    id: '11111111-1111-4111-8111-111111111111',
    created_at: new Date('2026-07-16T03:30:00.000Z'),
    paid_at: new Date('2026-07-16T03:30:00.000Z'),
    event_at: new Date('2026-07-16T03:30:00.000Z'),
    bill_id: '22222222-2222-4222-8222-222222222222',
    order_number: '7',
    table_name: 'Mesa 1',
    method: 'CASH',
    provider: 'MANUAL',
    provider_reference: 'manual-1',
    status: 'PAID',
    provider_status: null,
    provider_status_detail: null,
    failure_reason: null,
    amount: '10000.00',
    tip: '1000.00',
    source: 'CASHIER',
    staff_name: 'Caro Cajera',
    ...extra,
  };
}

describe('buildPaymentsReportRow', () => {
  it('keeps the sale amount and the tip separate and exposes the charged total', () => {
    const row = buildPaymentsReportRow(record());

    expect(row).toMatchObject({
      kind: 'PAYMENT',
      amount: '10000',
      tip: '1000',
      total: '11000',
      method: 'CASH',
      caja: 'Caro Cajera',
      refunded: '0',
      refundedTip: '0',
      refundStatus: 'NONE',
    });
  });

  it('exposes the refunded consumption of the range, the tip and the lifetime status', () => {
    const row = buildPaymentsReportRow(
      record({
        refunded: '3000',
        refunded_tip: '273',
        refund_status: 'PARTIAL',
      }),
    );

    expect(row).toMatchObject({
      amount: '10000',
      tip: '1000',
      total: '11000',
      refunded: '3000',
      refundedTip: '273',
      refundStatus: 'PARTIAL',
    });
  });

  it('shows failed attempts with provider status, failure reason and QR/Online caja', () => {
    const row = buildPaymentsReportRow(
      record({
        kind: 'ATTEMPT',
        method: null,
        provider: 'MERCADO_PAGO',
        status: 'FAILED',
        provider_status: 'rejected',
        provider_status_detail: 'cc_rejected_insufficient_amount',
        failure_reason: 'La tarjeta no tiene saldo suficiente.',
        paid_at: null,
        staff_name: null,
        source: null,
        tip: 0,
      }),
    );

    expect(row).toMatchObject({
      kind: 'ATTEMPT',
      status: 'FAILED',
      providerStatus: 'rejected',
      failureReason: 'La tarjeta no tiene saldo suficiente.',
      caja: 'QR/Online',
      paidAt: null,
    });
  });
});

describe('buildPaymentsReportTotals', () => {
  it('groups by status and by method, counting only paid payments in the method totals', () => {
    const records: PaymentStatusTotalRecord[] = [
      {
        kind: 'PAYMENT',
        status: 'PAID',
        method: 'CASH',
        count: 2,
        consumption: 8000,
        tip: 500,
      },
      {
        kind: 'PAYMENT',
        status: 'PAID',
        method: null,
        count: 1,
        consumption: 2000,
        tip: 0,
      },
      {
        kind: 'PAYMENT',
        status: 'PAID',
        method: 'CREDIT_CARD',
        count: 1,
        consumption: 5000,
        tip: 0,
      },
      {
        kind: 'ATTEMPT',
        status: 'FAILED',
        method: null,
        count: 3,
        consumption: 9000,
        tip: 0,
      },
      {
        kind: 'ATTEMPT',
        status: 'PENDING',
        method: null,
        count: 1,
        consumption: 1000,
        tip: 0,
      },
    ];

    const totals = buildPaymentsReportTotals(records);

    expect(totals.byStatus).toEqual([
      { status: 'PAID', count: 4, amount: '15000', tip: '500' },
      { status: 'FAILED', count: 3, amount: '9000', tip: '0' },
      { status: 'PENDING', count: 1, amount: '1000', tip: '0' },
    ]);
    expect(totals.byMethod).toEqual([
      {
        method: 'CASH',
        count: 2,
        amount: '8000',
        tip: '500',
        refunded: '0',
        refundedTip: '0',
        net: '8000',
      },
      {
        method: 'SIN_CLASIFICAR',
        count: 1,
        amount: '2000',
        tip: '0',
        refunded: '0',
        refundedTip: '0',
        net: '2000',
      },
      {
        method: 'CREDIT_CARD',
        count: 1,
        amount: '5000',
        tip: '0',
        refunded: '0',
        refundedTip: '0',
        net: '5000',
      },
    ]);
    expect(totals.otherPeriod).toEqual({
      included: false,
      refunded: '0',
      tipRefunded: '0',
      byMethod: [],
    });
  });

  it('nets the refunds of the rows by method and shows the rest as other period', () => {
    const records: PaymentStatusTotalRecord[] = [
      {
        kind: 'PAYMENT',
        status: 'PAID',
        method: 'CASH',
        count: 1,
        consumption: 10000,
        tip: 1000,
        refunded: 3000,
        refunded_tip: 200,
      },
      {
        kind: 'ATTEMPT',
        status: 'FAILED',
        method: null,
        count: 1,
        consumption: 500,
        tip: 0,
        refunded: 0,
        refunded_tip: 0,
      },
    ];

    const totals = buildPaymentsReportTotals(records, [
      { method: 'CASH', refunds: 2, consumption: 3500, tip: 200 },
      { method: 'MERCADO_PAGO', refunds: 1, consumption: 2000, tip: 0 },
    ]);

    expect(totals.byMethod).toEqual([
      {
        method: 'CASH',
        count: 1,
        amount: '10000',
        tip: '1000',
        refunded: '3000',
        refundedTip: '200',
        net: '7000',
      },
    ]);
    expect(totals.otherPeriod).toEqual({
      included: true,
      refunded: '2500',
      tipRefunded: '0',
      byMethod: [
        { method: 'CASH', refunded: '500', tipRefunded: '0' },
        { method: 'MERCADO_PAGO', refunded: '2000', tipRefunded: '0' },
      ],
    });
    const netSum = totals.byMethod.reduce(
      (sum, entry) => sum + Number(entry.net),
      0,
    );
    expect(netSum + Number(totals.otherPeriod.refunded)).toBe(
      10000 - 3000 + 2500,
    );
  });
});

describe('GetPaymentsReportService', () => {
  const resolveMock = jest.fn();
  const findPaymentsPageMock = jest.fn();
  const findPaymentStatusTotalsMock = jest.fn();
  const findRefundsByMethodMock = jest.fn();
  const service = new GetPaymentsReportService(
    { resolve: resolveMock } as unknown as ReportScopeService,
    {
      findPaymentsPage: findPaymentsPageMock,
      findPaymentStatusTotals: findPaymentStatusTotalsMock,
      findRefundsByMethod: findRefundsByMethodMock,
    } as unknown as ReportsPrismaRepository,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    resolveMock.mockResolvedValue(scope);
    findPaymentStatusTotalsMock.mockResolvedValue([]);
    findRefundsByMethodMock.mockResolvedValue([]);
  });

  it('includes other period with the payment level filters', async () => {
    findPaymentsPageMock.mockResolvedValue([]);
    resolveMock.mockResolvedValue({
      ...scope,
      cashierId: 'staff-1',
      methods: ['CASH'],
      filters: { ...EMPTY_FILTERS, sources: ['CASHIER'], zoneId: 'zone-1' },
    });

    const result = await service.execute(authUser, 'branch-1', {
      provider: 'MANUAL',
    });

    expect(findRefundsByMethodMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cashierId: 'staff-1',
        methods: ['CASH'],
        sources: ['CASHIER'],
        zoneId: 'zone-1',
        provider: 'MANUAL',
        branchId: 'branch-1',
      }),
    );
    expect(result.totals.otherPeriod.included).toBe(true);
  });

  it.each([
    ['kind attempt', { kind: 'attempt' as const }, {}],
    ['a payment status', { paymentStatus: 'PAID' }, {}],
    ['a search', {}, { q: 'mesa' }],
    ['a time window', {}, { timeFromMinute: 600 }],
    ['weekdays', {}, { weekdays: [1] }],
    ['a tip filter', {}, { hasTip: true }],
    ['a min tip', {}, { minTip: 100 }],
    ['an amount filter', {}, { minAmount: 1000 }],
  ])(
    'does not include other period with %s',
    async (_label, query, filters) => {
      findPaymentsPageMock.mockResolvedValue([]);
      resolveMock.mockResolvedValue({
        ...scope,
        filters: { ...EMPTY_FILTERS, ...filters },
      });

      const result = await service.execute(authUser, 'branch-1', query);

      expect(findRefundsByMethodMock).not.toHaveBeenCalled();
      expect(result.totals.otherPeriod).toMatchObject({
        included: false,
        refunded: '0',
      });
    },
  );

  it('keeps the dashboard invariant: net by method plus other period is the net of the range', async () => {
    findPaymentsPageMock.mockResolvedValue([]);
    findPaymentStatusTotalsMock.mockResolvedValue([
      {
        kind: 'PAYMENT',
        status: 'PAID',
        method: 'CASH',
        count: 1,
        consumption: 10000,
        tip: 1000,
        refunded: 3000,
        refunded_tip: 0,
      },
    ]);
    findRefundsByMethodMock.mockResolvedValue([
      { method: 'CASH', refunds: 1, consumption: 3000, tip: 0 },
      { method: 'MERCADO_PAGO', refunds: 1, consumption: 2000, tip: 0 },
    ]);

    const result = await service.execute(authUser, 'branch-1', {});
    const dashboardNet = 10000 - (3000 + 2000);
    const netByMethod = result.totals.byMethod.reduce(
      (sum, entry) => sum + Number(entry.net),
      0,
    );

    expect(netByMethod - Number(result.totals.otherPeriod.refunded)).toBe(
      dashboardNet,
    );
  });

  it('forwards filters and paginates with a cursor built from the last visible row', async () => {
    findPaymentsPageMock.mockResolvedValue([
      record({ id: '11111111-1111-4111-8111-111111111111' }),
      record({
        id: '33333333-3333-4333-8333-333333333333',
        event_at: new Date('2026-07-15T12:00:00.000Z'),
      }),
    ]);

    const result = await service.execute(authUser, 'branch-1', {
      from: '2026-07-14',
      to: '2026-07-15',
      kind: 'payment',
      provider: 'MANUAL',
      paymentStatus: 'PAID',
      limit: 1,
    });

    expect(findPaymentsPageMock.mock.calls[0][0]).toMatchObject({
      kind: 'payment',
      provider: 'MANUAL',
      status: 'PAID',
      branchId: 'branch-1',
    });
    expect(findPaymentsPageMock.mock.calls[0][2]).toBe(2);
    expect(result.rows).toHaveLength(1);
    expect(result.nextCursor).not.toBeNull();
  });

  it('defaults to every kind of record', async () => {
    findPaymentsPageMock.mockResolvedValue([]);

    await service.execute(authUser, 'branch-1', {});

    expect(findPaymentsPageMock.mock.calls[0][0]).toMatchObject({
      kind: 'all',
      provider: null,
      status: null,
    });
  });

  it('exports a CSV with BOM, ; separator and Spanish headers', async () => {
    findPaymentsPageMock.mockResolvedValueOnce([record()]);

    const download = await service.executeCsv(authUser, 'branch-1', {
      from: '2026-07-14',
      to: '2026-07-15',
    });
    let text = '';

    for await (const chunk of download.stream) {
      text += String(chunk);
    }

    const lines = text.split('\r\n').filter((line) => line.length > 0);

    expect(download.filename).toBe('pagos_branch-1_2026-07-14_2026-07-15.csv');
    expect(lines[0]).toBe(BOM + PAYMENTS_CSV_HEADERS.join(';'));
    expect(lines[1]).toBe(
      '15-07-2026 23:30;15-07-2026 23:30;Pago;7;Mesa 1;Efectivo;MANUAL;manual-1;Pagado;;;;10000;1000;11000;Caro Cajera;Caro Cajera;Cajero;0;0',
    );
  });

  it('exports the same CSV in English with translated headers, type, method, status and source', async () => {
    findPaymentsPageMock.mockResolvedValue([record()]);
    const read = async (locale?: string) => {
      const download = await service.executeCsv(authUser, 'branch-1', {
        from: '2026-07-14',
        to: '2026-07-15',
        locale,
      });
      let text = '';

      for await (const chunk of download.stream) {
        text += String(chunk);
      }

      return text.split('\r\n').filter((line) => line.length > 0);
    };

    expect(await read('es')).toEqual(await read());

    const en = await read('en');

    expect(en[0]).toBe(BOM + EN_CSV_HEADERS.payments.join(';'));
    expect(en[1]).toBe(
      '15-07-2026 23:30;15-07-2026 23:30;Payment;7;Mesa 1;Cash;MANUAL;manual-1;Paid;;;;10000;1000;11000;Caro Cajera;Caro Cajera;Cashier;0;0',
    );
  });
});
