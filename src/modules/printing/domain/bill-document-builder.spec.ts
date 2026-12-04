import {
  buildPaymentReceiptDocument,
  buildPreBillDocument,
  buildRefundSlipDocument,
  buildZReportDocument,
  formatClp,
  paymentMethodLabel,
  refundReasonLabel,
  suggestedTip,
  type BillDocumentContext,
  type PaymentReceiptInput,
  type PreBillInput,
  type RefundSlipInput,
  type ZReportInput,
} from './bill-document-builder';
import type { ReceiptDocument } from './receipt-document';

const ctx: BillDocumentContext = {
  restaurant: {
    name: 'Belifest',
    legalName: 'Belifest SpA',
    taxId: '76.123.456-7',
  },
  branch: { name: 'Sucursal Centro', address: 'Av. Providencia 1234' },
  timezone: 'America/Santiago',
  now: new Date('2026-12-05T17:32:00.000Z'),
  placeLabel: 'MESA 7',
  staffLabel: 'PEREZ, JUANITA',
  customerLabel: null,
};

const lines = [
  { quantity: 2, description: 'Pizza', totalAmount: 18000 },
  { quantity: 1, description: 'Cafe', totalAmount: 2500 },
];

const preBill = (overrides: Partial<PreBillInput> = {}): PreBillInput => ({
  number: 675,
  lines,
  subtotal: 20500,
  discount: 0,
  tip: 0,
  total: 20500,
  remaining: 20500,
  tipDefaultPercent: 0,
  ...overrides,
});

const receipt = (
  overrides: Partial<PaymentReceiptInput> = {},
): PaymentReceiptInput => ({
  number: 675,
  lines,
  subtotal: 20500,
  discount: 0,
  tip: 0,
  total: 20500,
  remaining: 0,
  refunded: 0,
  vatIncluded: 3273,
  payments: [
    {
      method: 'CASH',
      amount: 20500,
      tipAmount: 0,
      paidAt: new Date('2026-12-05T17:40:00.000Z'),
    },
  ],
  taxDocuments: [],
  ...overrides,
});

const refundSlip = (
  overrides: Partial<RefundSlipInput> = {},
): RefundSlipInput => ({
  billNumber: 675,
  items: [{ name: 'Cafe', quantity: 1, amount: 2500 }],
  amount: 2750,
  tipAmount: 250,
  method: 'CASH_MANUAL',
  reasonCode: 'QUALITY_ISSUE',
  reasonText: 'Estaba frio',
  completedAt: new Date('2026-12-05T18:00:00.000Z'),
  creditNoteStatus: 'PENDING',
  creditNote: null,
  ...overrides,
});

const zInput = (overrides: Partial<ZReportInput> = {}): ZReportInput => ({
  date: '2026-12-05',
  businessDayStartHour: 4,
  cashierScoped: false,
  printedBy: 'Admin, Ana',
  sales: {
    documents: { count: 3, firstNumber: 10, lastNumber: 12 },
    partialCollections: { bills: 0, amount: '0' },
    netAmount: '30000',
    vatAmount: '5700',
    exemptAmount: '0',
    total: '35700',
    tipAmount: '3000',
    collected: '38700',
    discounts: '1000',
    discountCount: 1,
  },
  refunds: { count: 1, amount: '2750' },
  afterRefunds: { netAmount: '27700' },
  byMethod: [{ label: 'Efectivo', collected: '20000' }],
  byCategory: [{ category: 'Pizzas', amount: '35700' }],
  byItem: [{ name: 'Pizza', quantity: 3, amount: '35700' }],
  cashClosing: {
    rows: [
      {
        name: 'Cajero, Pedro',
        cashSales: '20000',
        cashIn: '0',
        cashOut: '0',
        refundOut: '-2750',
        otherMovements: '0',
        expectedCash: '17250',
      },
    ],
    expectedCash: '17250',
  },
  ...overrides,
});

const rowsOf = (doc: ReceiptDocument) =>
  (doc.bill?.sections ?? []).flatMap((section) =>
    section.rows.map((row) => [row.label, row.value] as const),
  );

const labelsOf = (doc: ReceiptDocument) => rowsOf(doc).map(([label]) => label);

const valueOf = (doc: ReceiptDocument, label: string) =>
  rowsOf(doc).find(([name]) => name === label)?.[1];

describe('formatClp', () => {
  it.each([
    [0, '$0'],
    [999, '$999'],
    [1000, '$1.000'],
    [12500, '$12.500'],
    [1234567, '$1.234.567'],
    [-1200, '-$1.200'],
    [1234.5, '$1.235'],
    [1234.49, '$1.234'],
    [-0.4, '$0'],
    ['12500.00', '$12.500'],
  ])('formats %p as %s', (value, expected) => {
    expect(formatClp(value)).toBe(expected);
  });

  it('treats a non numeric value as zero', () => {
    expect(formatClp('abc')).toBe('$0');
  });
});

describe('labels', () => {
  it('maps payment methods and falls back to Pago', () => {
    expect(paymentMethodLabel('CASH')).toBe('Efectivo');
    expect(paymentMethodLabel('CREDIT_CARD')).toBe('Tarjeta de crédito');
    expect(paymentMethodLabel('DEBIT_CARD')).toBe('Tarjeta de débito');
    expect(paymentMethodLabel('TRANSFER')).toBe('Transferencia');
    expect(paymentMethodLabel('MERCADO_PAGO')).toBe('Mercado Pago');
    expect(paymentMethodLabel('VOUCHER')).toBe('Vale');
    expect(paymentMethodLabel('MACH')).toBe('MACH');
    expect(paymentMethodLabel('OTHER')).toBe('Otro');
    expect(paymentMethodLabel(null)).toBe('Pago');
  });

  it('maps refund reasons', () => {
    expect(refundReasonLabel('CUSTOMER_COMPLAINT')).toBe('Reclamo del cliente');
    expect(refundReasonLabel('CASHIER_ERROR')).toBe('Error de caja');
    expect(refundReasonLabel('UNKNOWN')).toBe('Otro');
  });
});

describe('buildPreBillDocument', () => {
  it('builds the header, the title and the totals of an unpaid bill', () => {
    const doc = buildPreBillDocument(ctx, preBill());

    expect(doc).toMatchObject({
      v: 1,
      kind: 'PRECUENTA',
      copies: 1,
      header: { station: 'Belifest SpA', number: 'CUENTA #675' },
      meta: {
        printedAtLabel: '05/12/2026 14:32',
        placeLabel: 'MESA 7',
        staffLabel: 'PEREZ, JUANITA',
        customerLabel: null,
      },
      footer: { qrPayload: null },
    });
    expect(doc.lines).toEqual([]);
    expect(doc.bill?.headerLines).toEqual([
      'Belifest SpA',
      'RUT 76.123.456-7',
      'Sucursal Centro',
      'Av. Providencia 1234',
    ]);
    expect(doc.bill?.lines).toEqual([
      { label: '2 x Pizza', value: '$18.000' },
      { label: '1 x Cafe', value: '$2.500' },
    ]);
    expect(rowsOf(doc).slice(0, 3)).toEqual([
      ['Subtotal', '$20.500'],
      ['Total', '$20.500'],
      ['SALDO A PAGAR', '$20.500'],
    ]);
    expect(doc.bill?.notes).toEqual([
      'Propina sugerida y voluntaria.',
      'Este documento no es una boleta ni un comprobante de pago.',
    ]);
  });

  it('falls back to the trade name and skips missing tax id and address', () => {
    const doc = buildPreBillDocument(
      {
        ...ctx,
        restaurant: { name: 'Belifest', legalName: null, taxId: null },
        branch: { name: 'Centro', address: null },
      },
      preBill({ number: null }),
    );

    expect(doc.bill?.headerLines).toEqual(['Belifest', 'Centro']);
    expect(doc.header.number).toBe('CUENTA');
  });

  it('shows the discount as a negative row', () => {
    const doc = buildPreBillDocument(
      ctx,
      preBill({ discount: 1000, total: 19500, remaining: 19500 }),
    );

    expect(valueOf(doc, 'Descuento')).toBe('-$1.000');
  });

  it('shows what is already paid and the balance of a partial payment', () => {
    const doc = buildPreBillDocument(
      ctx,
      preBill({ total: 20500, remaining: 10500 }),
    );

    expect(labelsOf(doc).slice(0, 4)).toEqual([
      'Subtotal',
      'Total',
      'Pagado',
      'SALDO A PAGAR',
    ]);
    expect(valueOf(doc, 'Pagado')).toBe('-$10.000');
    expect(valueOf(doc, 'SALDO A PAGAR')).toBe('$10.500');
    expect(valueOf(doc, 'Propina sugerida 10%')).toBe('$1.050');
  });

  it('lists the registered tip before the total and does not suggest another', () => {
    const doc = buildPreBillDocument(
      ctx,
      preBill({ tip: 2000, total: 22500, remaining: 22500 }),
    );
    const labels = labelsOf(doc);

    expect(labels.indexOf('Propina')).toBeLessThan(labels.indexOf('Total'));
    expect(labels.some((label) => label.startsWith('Propina sugerida'))).toBe(
      false,
    );
    expect(doc.bill?.sections).toHaveLength(1);
  });

  it('suggests 10 percent of the balance, rounded half up', () => {
    const exact = buildPreBillDocument(
      ctx,
      preBill({ subtotal: 18000, total: 18000, remaining: 18000 }),
    );
    const half = buildPreBillDocument(
      ctx,
      preBill({ subtotal: 12345, total: 12345, remaining: 12345 }),
    );

    expect(valueOf(exact, 'Propina sugerida 10%')).toBe('$1.800');
    expect(valueOf(exact, 'Total con propina sugerida')).toBe('$19.800');
    expect(valueOf(half, 'Propina sugerida 10%')).toBe('$1.235');
    expect(valueOf(half, 'Total con propina sugerida')).toBe('$13.580');
  });

  it('uses the branch default tip percent when it is positive', () => {
    const doc = buildPreBillDocument(
      ctx,
      preBill({ tipDefaultPercent: 15, remaining: 20000 }),
    );

    expect(valueOf(doc, 'Propina sugerida 15%')).toBe('$3.000');
  });

  it('keeps the suggested tip in whole pesos', () => {
    expect(suggestedTip(12345, 10)).toBe(1235);
    expect(suggestedTip(18000, 10)).toBe(1800);
    expect(suggestedTip(1, 10)).toBe(0);
    expect(suggestedTip(5, 10)).toBe(1);
  });

  it('prints the first 300 lines and says so when there are more', () => {
    const many = Array.from({ length: 301 }, (_, index) => ({
      quantity: 1,
      description: `Item ${index}`,
      totalAmount: 100,
    }));
    const doc = buildPreBillDocument(ctx, preBill({ lines: many }));

    expect(doc.bill?.lines).toHaveLength(300);
    expect(doc.bill?.notes).toContain(
      'Se muestran los primeros 300 productos.',
    );
  });

  it('sanitizes user text without exposing control characters or emoji', () => {
    const doc = buildPreBillDocument(
      { ...ctx, customerLabel: 'Pedro\n😀 "X"' },
      preBill({
        lines: [
          { quantity: 1, description: '<script>\nCafé 😀', totalAmount: 100 },
          { quantity: 1, description: 'x'.repeat(300), totalAmount: 100 },
        ],
      }),
    );

    expect(doc.bill?.lines[0].label).toBe('1 x <script> Café ?');
    expect(doc.meta.customerLabel).toBe('Pedro ? "X"');
    expect(doc.bill?.lines[1].label).toBe(`1 x ${'x'.repeat(300)}`);
    expect(JSON.stringify(doc)).not.toMatch(/\n/);
  });
});

describe('buildPaymentReceiptDocument', () => {
  it('builds a fully paid receipt with the VAT line and the non tax note', () => {
    const doc = buildPaymentReceiptDocument(ctx, receipt());

    expect(doc.kind).toBe('RECEIPT');
    expect(doc.header.number).toBe('COMPROBANTE #675');
    expect(doc.meta.printedAtLabel).toBe('05/12/2026 14:40');
    expect(rowsOf(doc)).toEqual([
      ['Subtotal', '$20.500'],
      ['TOTAL', '$20.500'],
      ['IVA incluido', '$3.273'],
      ['Efectivo', '$20.500'],
    ]);
    expect(doc.bill?.sections[1].title).toBe('Pagos');
    expect(doc.bill?.notes).toEqual([
      'Comprobante de pago. No es documento tributario.',
    ]);
  });

  it('dates the receipt at the last payment and falls back to now', () => {
    const late = buildPaymentReceiptDocument(
      ctx,
      receipt({
        payments: [
          {
            method: 'CASH',
            amount: 10000,
            tipAmount: 0,
            paidAt: new Date('2026-12-05T18:30:00.000Z'),
          },
          {
            method: 'CASH',
            amount: 10500,
            tipAmount: 0,
            paidAt: new Date('2026-12-05T17:40:00.000Z'),
          },
        ],
      }),
    );
    const undated = buildPaymentReceiptDocument(
      ctx,
      receipt({
        payments: [
          { method: 'CASH', amount: 20500, tipAmount: 0, paidAt: null },
        ],
      }),
    );

    expect(late.meta.printedAtLabel).toBe('05/12/2026 15:30');
    expect(undated.meta.printedAtLabel).toBe('05/12/2026 14:32');
  });

  it('lists payments of different methods with the tip detail', () => {
    const doc = buildPaymentReceiptDocument(
      ctx,
      receipt({
        tip: 1000,
        total: 21500,
        payments: [
          {
            method: 'CASH',
            amount: 10000,
            tipAmount: 0,
            paidAt: new Date('2026-12-05T17:40:00.000Z'),
          },
          {
            method: 'CREDIT_CARD',
            amount: 11500,
            tipAmount: 1000,
            paidAt: new Date('2026-12-05T17:50:00.000Z'),
          },
        ],
      }),
    );

    expect(valueOf(doc, 'Propina')).toBe('$1.000');
    expect(valueOf(doc, 'TOTAL')).toBe('$21.500');
    expect(rowsOf(doc).slice(-3)).toEqual([
      ['Efectivo', '$10.000'],
      ['Tarjeta de crédito', '$11.500'],
      ['  incl. propina', '$1.000'],
    ]);
  });

  it('shows the discount, the refund and the net collected', () => {
    const doc = buildPaymentReceiptDocument(
      ctx,
      receipt({
        discount: 500,
        total: 20000,
        refunded: 2500,
        vatIncluded: 3193,
        payments: [
          { method: 'CASH', amount: 20000, tipAmount: 0, paidAt: null },
        ],
      }),
    );

    expect(valueOf(doc, 'Descuento')).toBe('-$500');
    expect(valueOf(doc, 'Reembolsado')).toBe('-$2.500');
    expect(valueOf(doc, 'Neto cobrado')).toBe('$17.500');
  });

  it('shows the pending balance and omits the VAT line while it is unpaid', () => {
    const doc = buildPaymentReceiptDocument(
      ctx,
      receipt({
        remaining: 10500,
        payments: [
          { method: 'CASH', amount: 10000, tipAmount: 0, paidAt: null },
        ],
      }),
    );

    expect(valueOf(doc, 'Saldo pendiente')).toBe('$10.500');
    expect(labelsOf(doc)).not.toContain('IVA incluido');
  });

  it.each([
    ['ISSUED', 1234, 'Boleta electrónica N° 1234'],
    ['PENDING', null, 'Boleta en emisión'],
    ['REJECTED', null, 'Boleta pendiente, consulta en caja'],
  ])('describes a %s boleta', (status, folio, text) => {
    const doc = buildPaymentReceiptDocument(
      ctx,
      receipt({
        taxDocuments: [{ type: 'BOLETA_AFECTA', status, folio }],
      }),
    );

    expect(doc.bill?.sections[2]).toEqual({
      title: 'Documento tributario',
      rows: [{ label: text, value: '' }],
    });
    expect(doc.bill?.notes).toEqual([]);
  });

  it('ignores voided documents and credit notes', () => {
    const doc = buildPaymentReceiptDocument(
      ctx,
      receipt({
        taxDocuments: [
          { type: 'BOLETA_AFECTA', status: 'VOIDED', folio: 9 },
          { type: 'NOTA_CREDITO', status: 'ISSUED', folio: 3 },
        ],
      }),
    );

    expect(doc.bill?.sections).toHaveLength(2);
    expect(doc.bill?.notes).toEqual([
      'Comprobante de pago. No es documento tributario.',
    ]);
  });

  it('caps the payment list and says so', () => {
    const payments = Array.from({ length: 51 }, () => ({
      method: 'CASH',
      amount: 100,
      tipAmount: 0,
      paidAt: null,
    }));
    const doc = buildPaymentReceiptDocument(ctx, receipt({ payments }));

    expect(doc.bill?.sections[1].rows).toHaveLength(50);
    expect(doc.bill?.notes).toContain('Se muestran los primeros 50 pagos.');
  });
});

describe('buildRefundSlipDocument', () => {
  it('prints the returned items, the totals and the details', () => {
    const doc = buildRefundSlipDocument(ctx, refundSlip());

    expect(doc.kind).toBe('CREDIT_NOTE');
    expect(doc.header.number).toBe('REEMBOLSO #675');
    expect(doc.meta.printedAtLabel).toBe('05/12/2026 15:00');
    expect(doc.bill?.lines).toEqual([{ label: '1 x Cafe', value: '$2.500' }]);
    expect(doc.bill?.sections[0].rows).toEqual([
      { label: 'Consumo devuelto', value: '$2.500' },
      { label: 'Propina devuelta', value: '$250' },
      { label: 'TOTAL REEMBOLSADO', value: '$2.750', strong: true },
    ]);
    expect(labelsOf(doc)).toContain('Motivo: Problema de calidad: Estaba frio');
    expect(labelsOf(doc)).toContain('Medio: Efectivo, entregar al cliente');
    expect(valueOf(doc, 'Fecha del reembolso')).toBe('05/12/2026 15:00');
    expect(doc.bill?.notes).toEqual([
      'Comprobante interno. No es documento tributario.',
    ]);
  });

  it('prints one amount row when the refund has no items', () => {
    const doc = buildRefundSlipDocument(
      ctx,
      refundSlip({ items: [], amount: 5000, tipAmount: 0 }),
    );

    expect(doc.bill?.lines).toEqual([
      { label: 'Reembolso por monto', value: '$5.000' },
    ]);
    expect(labelsOf(doc)).not.toContain('Propina devuelta');
  });

  it.each([
    ['GATEWAY', 'Medio: Medio de pago original'],
    ['MANUAL_EXTERNAL', 'Medio: Fuera de Sazono'],
  ])('labels the %s method', (method, label) => {
    expect(
      labelsOf(buildRefundSlipDocument(ctx, refundSlip({ method }))),
    ).toContain(label);
  });

  it('limits the reason text to 120 characters', () => {
    const doc = buildRefundSlipDocument(
      ctx,
      refundSlip({ reasonCode: 'OTHER', reasonText: 'y'.repeat(300) }),
    );
    const reason = labelsOf(doc).find((label) => label.startsWith('Motivo'));

    expect(reason).toBe(`Motivo: Otro: ${'y'.repeat(120)}`);
  });

  it.each([
    [
      { status: 'ISSUED', folio: 55, referenceFolio: 1234 },
      'PENDING',
      ['Nota de crédito N° 55', 'Ref. boleta N° 1234'],
    ],
    [
      { status: 'ISSUED', folio: 55, referenceFolio: null },
      'PENDING',
      ['Nota de crédito N° 55'],
    ],
    [
      { status: 'PENDING', folio: null, referenceFolio: null },
      'PENDING',
      ['Nota de crédito en emisión'],
    ],
    [
      { status: 'REJECTED', folio: null, referenceFolio: null },
      'PENDING',
      ['Nota de crédito rechazada, revisar en Facturación'],
    ],
    [
      { status: 'VOIDED', folio: 55, referenceFolio: null },
      'PENDING',
      ['Nota de crédito anulada'],
    ],
    [null, 'NOT_REQUIRED', ['No requiere nota de crédito']],
    [null, 'PENDING', ['Sin nota de crédito electrónica']],
  ])(
    'describes the credit note %p (%s)',
    (creditNote, creditNoteStatus, expected) => {
      const doc = buildRefundSlipDocument(
        ctx,
        refundSlip({ creditNote, creditNoteStatus }),
      );
      const section = doc.bill?.sections.find(
        (candidate) => candidate.title === 'Nota de crédito',
      );

      expect(section?.rows.map((row) => row.label)).toEqual(expected);
    },
  );
});

describe('buildZReportDocument', () => {
  it('builds the full report for a manager', () => {
    const doc = buildZReportDocument(
      { ...ctx, placeLabel: '', staffLabel: '' },
      zInput(),
    );
    const titles = doc.bill?.sections.map((section) => section.title);

    expect(doc.kind).toBe('Z_REPORT');
    expect(doc.header.number).toBe('Z DIARIO 2026-12-05');
    expect(doc.bill?.headerLines.at(-1)).toBe('Día de negocio desde las 04:00');
    expect(doc.bill?.lines).toEqual([]);
    expect(titles).toEqual([
      'Ventas',
      'Por medio de pago',
      'Por categoría',
      'Por producto',
      'Cierre de caja',
    ]);
    expect(valueOf(doc, 'Documentos #10-#12')).toBe('3');
    expect(valueOf(doc, 'Cobrado total')).toBe('$38.700');
    expect(valueOf(doc, 'Descuentos (1)')).toBe('$1.000');
    expect(valueOf(doc, 'Reembolsos (1)')).toBe('-$2.750');
    expect(valueOf(doc, 'Neto tras reembolsos')).toBe('$27.700');
    expect(labelsOf(doc)).not.toContain('Exento');
    expect(
      labelsOf(doc).some((label) => label.startsWith('Cobros parciales')),
    ).toBe(false);
    expect(valueOf(doc, 'Efectivo esperado total')).toBe('$17.250');
    expect(doc.bill?.notes).toEqual([
      'Monto repartido del total cobrado.',
      'Impreso por Admin, Ana 05/12/2026 14:32',
    ]);
  });

  it('adds the exempt amount and the partial collections when they exist', () => {
    const base = zInput();
    const doc = buildZReportDocument(
      ctx,
      zInput({
        sales: {
          ...base.sales!,
          exemptAmount: '500',
          partialCollections: { bills: 2, amount: '7000' },
        },
      }),
    );

    expect(valueOf(doc, 'Exento')).toBe('$500');
    expect(valueOf(doc, 'Cobros parciales (2)')).toBe('$7.000');
  });

  it('prints only the cash closing of a scoped cashier', () => {
    const doc = buildZReportDocument(
      ctx,
      zInput({
        cashierScoped: true,
        sales: null,
        refunds: null,
        afterRefunds: null,
        byMethod: [],
        byCategory: [],
        byItem: [],
        printedBy: 'Cajero, Pedro',
      }),
    );

    expect(doc.bill?.sections.map((section) => section.title)).toEqual([
      'Cierre de caja',
    ]);
    expect(JSON.stringify(doc)).not.toContain('Ventas"');
    expect(JSON.stringify(doc)).not.toContain('Por producto');
    expect(labelsOf(doc)).not.toContain('Efectivo esperado total');
    expect(doc.bill?.notes).toEqual([
      'Cierre de Cajero, Pedro',
      'Impreso por Cajero, Pedro 05/12/2026 14:32',
    ]);
  });

  it('omits the product section when there are no products', () => {
    const doc = buildZReportDocument(ctx, zInput({ byItem: [] }));

    expect(doc.bill?.sections.map((section) => section.title)).not.toContain(
      'Por producto',
    );
    expect(doc.bill?.notes).not.toContain('Monto repartido del total cobrado.');
  });

  it('prints the first 40 products and one row with the sum of the rest', () => {
    const byItem = Array.from({ length: 60 }, (_, index) => ({
      name: `P${index}`,
      quantity: 1,
      amount: String(1000 - index),
    }));
    const doc = buildZReportDocument(ctx, zInput({ byItem }));
    const section = doc.bill?.sections.find(
      (candidate) => candidate.title === 'Por producto',
    );
    const restSum = byItem
      .slice(40)
      .reduce((total, item) => total + Number(item.amount), 0);

    expect(section?.rows).toHaveLength(41);
    expect(section?.rows[0]).toEqual({ label: '1 x P0', value: '$1.000' });
    expect(section?.rows[40]).toEqual({
      label: 'Otros (20 productos)',
      value: formatClp(restSum),
    });
  });

  it('sanitizes names coming from the database', () => {
    const doc = buildZReportDocument(
      ctx,
      zInput({
        byCategory: [{ category: 'Café\n😀', amount: '100' }],
        printedBy: 'Ana\tSoto',
      }),
    );

    expect(labelsOf(doc)).toContain('Café ?');
    expect(doc.bill?.notes.at(-1)).toBe(
      'Impreso por Ana Soto 05/12/2026 14:32',
    );
  });
});
