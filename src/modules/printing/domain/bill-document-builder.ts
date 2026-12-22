import { DEFAULT_COUNTRY, taxIdLabel } from '../../restaurants/domain/country';
import { formatLocalDateTime } from './business-day';
import { sanitizeText } from './receipt-builder';
import type {
  BillRow,
  BillSection,
  ReceiptDocument,
  ReceiptKind,
} from './receipt-document';

export const MAX_BILL_LINES = 300;
export const MAX_BILL_PAYMENTS = 50;
export const MAX_Z_ITEMS = 40;
export const DEFAULT_SUGGESTED_TIP_PERCENT = 10;
export const MAX_REASON_LENGTH = 120;

export type BillDocumentContext = {
  restaurant: {
    name: string;
    legalName: string | null;
    taxId: string | null;
    country?: string;
  };
  branch: { name: string; address: string | null };
  timezone: string;
  now: Date;
  placeLabel: string;
  staffLabel: string;
  customerLabel: string | null;
};

export type BillLineInput = {
  quantity: number;
  description: string;
  totalAmount: number;
};

export type PreBillInput = {
  number: number | null;
  lines: BillLineInput[];
  subtotal: number;
  discount: number;
  tip: number;
  total: number;
  remaining: number;
  tipDefaultPercent: number;
};

export type PaymentInput = {
  method: string | null;
  amount: number;
  tipAmount: number;
  paidAt: Date | null;
};

export type TaxDocumentInput = {
  type: string;
  status: string;
  folio: number | null;
};

export type PaymentReceiptInput = {
  number: number | null;
  lines: BillLineInput[];
  subtotal: number;
  discount: number;
  tip: number;
  total: number;
  remaining: number;
  refunded: number;
  vatIncluded: number;
  payments: PaymentInput[];
  taxDocuments: TaxDocumentInput[];
};

export type RefundSlipInput = {
  billNumber: number | null;
  items: Array<{ name: string; quantity: number; amount: number }>;
  amount: number;
  tipAmount: number;
  method: string;
  reasonCode: string;
  reasonText: string;
  completedAt: Date | null;
  creditNoteStatus: string;
  creditNote: {
    status: string;
    folio: number | null;
    referenceFolio: number | null;
  } | null;
};

export type ZCashRowInput = {
  name: string | null;
  cashSales: string;
  cashIn: string;
  cashOut: string;
  refundOut: string;
  otherMovements: string;
  expectedCash: string;
};

export type ZReportInput = {
  date: string;
  businessDayStartHour: number;
  cashierScoped: boolean;
  printedBy: string;
  sales: {
    documents: {
      count: number;
      firstNumber: number | null;
      lastNumber: number | null;
    };
    partialCollections: { bills: number; amount: string };
    netAmount: string;
    vatAmount: string;
    exemptAmount: string;
    total: string;
    tipAmount: string;
    collected: string;
    discounts: string;
    discountCount: number;
  } | null;
  refunds: { count: number; amount: string } | null;
  afterRefunds: { netAmount: string } | null;
  byMethod: Array<{ label: string; collected: string }>;
  byCategory: Array<{ category: string; amount: string }>;
  byItem: Array<{ name: string; quantity: number; amount: string }>;
  cashClosing: { rows: ZCashRowInput[]; expectedCash: string };
};

type DocumentBody = {
  lines: BillRow[];
  sections: BillSection[];
  notes: string[];
};

const METHOD_LABELS: Record<string, string> = {
  CASH: 'Efectivo',
  CREDIT_CARD: 'Tarjeta de crédito',
  DEBIT_CARD: 'Tarjeta de débito',
  TRANSFER: 'Transferencia',
  MERCADO_PAGO: 'Mercado Pago',
  VOUCHER: 'Vale',
  MACH: 'MACH',
  OTHER: 'Otro',
};

const REFUND_REASON_LABELS: Record<string, string> = {
  CUSTOMER_COMPLAINT: 'Reclamo del cliente',
  WRONG_ORDER: 'Pedido equivocado',
  DISH_UNAVAILABLE: 'Plato no disponible',
  QUALITY_ISSUE: 'Problema de calidad',
  DUPLICATE_CHARGE: 'Cobro duplicado',
  CASHIER_ERROR: 'Error de caja',
  OTHER: 'Otro',
};

const REFUND_METHOD_LABELS: Record<string, string> = {
  CASH_MANUAL: 'Efectivo, entregar al cliente',
  GATEWAY: 'Medio de pago original',
  MANUAL_EXTERNAL: 'Fuera de Sazono',
};

const BOLETA_TYPES = ['BOLETA_AFECTA', 'BOLETA_EXENTA'];

export function formatClp(value: number | string | { toString(): string }) {
  const parsed = Number(value.toString());
  const amount = Number.isFinite(parsed) ? parsed : 0;
  const rounded = Math.round(Math.abs(amount));
  const digits = String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

  return `${amount < 0 && rounded > 0 ? '-' : ''}$${digits}`;
}

export function paymentMethodLabel(method: string | null): string {
  return (method && METHOD_LABELS[method]) || 'Pago';
}

export function refundReasonLabel(code: string): string {
  return REFUND_REASON_LABELS[code] ?? REFUND_REASON_LABELS.OTHER;
}

const row = (label: string, value = '', strong = false): BillRow =>
  strong ? { label, value, strong: true } : { label, value };

const money = (label: string, value: number, strong = false): BillRow =>
  row(label, formatClp(value), strong);

function headerLinesOf(ctx: BillDocumentContext): string[] {
  const lines = [businessNameOf(ctx)];
  const taxId = sanitizeText(ctx.restaurant.taxId ?? '');
  const address = sanitizeText(ctx.branch.address ?? '');

  if (taxId.length > 0) {
    lines.push(
      `${taxIdLabel(ctx.restaurant.country ?? DEFAULT_COUNTRY)} ${taxId}`,
    );
  }

  lines.push(sanitizeText(ctx.branch.name));

  if (address.length > 0) {
    lines.push(address);
  }

  return lines.filter((line) => line.length > 0);
}

function businessNameOf(ctx: BillDocumentContext): string {
  return sanitizeText(ctx.restaurant.legalName || ctx.restaurant.name);
}

function titleWithNumber(prefix: string, number: number | null): string {
  return number === null ? prefix : `${prefix} #${number}`;
}

function assemble(
  kind: ReceiptKind,
  ctx: BillDocumentContext,
  title: string,
  printedAt: Date,
  body: DocumentBody,
  extraHeaderLines: string[] = [],
): ReceiptDocument {
  const customer = ctx.customerLabel ? sanitizeText(ctx.customerLabel) : '';

  return {
    v: 1,
    kind,
    copies: 1,
    header: { station: businessNameOf(ctx), number: title },
    meta: {
      printedAtLabel: formatLocalDateTime(printedAt, ctx.timezone),
      createdAtIso: ctx.now.toISOString(),
      placeLabel: sanitizeText(ctx.placeLabel),
      staffLabel: sanitizeText(ctx.staffLabel),
      customerLabel: customer.length > 0 ? customer : null,
      orderNotes: null,
    },
    banners: [],
    lines: [],
    footer: { qrPayload: null },
    bill: {
      headerLines: [...headerLinesOf(ctx), ...extraHeaderLines],
      lines: body.lines,
      sections: body.sections,
      notes: body.notes,
    },
  };
}

function lineRows(lines: BillLineInput[], notes: string[]): BillRow[] {
  if (lines.length > MAX_BILL_LINES) {
    notes.push(`Se muestran los primeros ${MAX_BILL_LINES} productos.`);
  }

  return lines
    .slice(0, MAX_BILL_LINES)
    .map((line) =>
      money(
        `${line.quantity} x ${sanitizeText(line.description)}`,
        line.totalAmount,
      ),
    );
}

export function suggestedTip(remaining: number, percent: number): number {
  return Math.floor((remaining * percent + 50) / 100);
}

export function buildPreBillDocument(
  ctx: BillDocumentContext,
  input: PreBillInput,
): ReceiptDocument {
  const notes: string[] = [];
  const lines = lineRows(input.lines, notes);
  const totals: BillRow[] = [money('Subtotal', input.subtotal)];

  if (input.discount > 0) {
    totals.push(money('Descuento', -input.discount));
  }

  if (input.tip > 0) {
    totals.push(money('Propina', input.tip));
  }

  totals.push(money('Total', input.total));

  const paid = input.total - input.remaining;

  if (paid > 0) {
    totals.push(money('Pagado', -paid));
  }

  totals.push(money('SALDO A PAGAR', input.remaining, true));

  const sections: BillSection[] = [{ title: null, rows: totals }];

  if (input.tip <= 0 && input.remaining > 0) {
    const percent =
      input.tipDefaultPercent > 0
        ? input.tipDefaultPercent
        : DEFAULT_SUGGESTED_TIP_PERCENT;
    const tip = suggestedTip(input.remaining, percent);

    sections.push({
      title: 'Propina sugerida',
      rows: [
        money(`Propina sugerida ${percent}%`, tip),
        money('Total con propina sugerida', input.remaining + tip, true),
      ],
    });
  }

  notes.unshift(
    'Propina sugerida y voluntaria.',
    'Este documento no es una boleta ni un comprobante de pago.',
  );

  return assemble(
    'PRECUENTA',
    ctx,
    titleWithNumber('CUENTA', input.number),
    ctx.now,
    { lines, sections, notes },
  );
}

function taxDocumentRows(documents: TaxDocumentInput[]): BillRow[] {
  return documents
    .filter((doc) => BOLETA_TYPES.includes(doc.type) && doc.status !== 'VOIDED')
    .map((doc) => {
      if (doc.status === 'ISSUED' && doc.folio !== null) {
        return row(`Boleta electrónica N° ${doc.folio}`);
      }

      if (doc.status === 'REJECTED') {
        return row('Boleta pendiente, consulta en caja');
      }

      return row('Boleta en emisión');
    });
}

export function buildPaymentReceiptDocument(
  ctx: BillDocumentContext,
  input: PaymentReceiptInput,
): ReceiptDocument {
  const notes: string[] = [];
  const lines = lineRows(input.lines, notes);
  const paidAt = input.payments
    .map((payment) => payment.paidAt)
    .filter((date): date is Date => date !== null)
    .reduce<Date | null>(
      (latest, date) => (latest && latest > date ? latest : date),
      null,
    );
  const totals: BillRow[] = [money('Subtotal', input.subtotal)];

  if (input.discount > 0) {
    totals.push(money('Descuento', -input.discount));
  }

  if (input.tip > 0) {
    totals.push(money('Propina', input.tip));
  }

  totals.push(money('TOTAL', input.total, true));

  if (input.remaining <= 0) {
    totals.push(money('IVA incluido', input.vatIncluded));
  }

  const shown = input.payments.slice(0, MAX_BILL_PAYMENTS);
  const paymentRows: BillRow[] = [];

  for (const payment of shown) {
    paymentRows.push(money(paymentMethodLabel(payment.method), payment.amount));

    if (payment.tipAmount > 0) {
      paymentRows.push(money('  incl. propina', payment.tipAmount));
    }
  }

  if (input.payments.length > MAX_BILL_PAYMENTS) {
    notes.push(`Se muestran los primeros ${MAX_BILL_PAYMENTS} pagos.`);
  }

  const collected = input.total - input.remaining;

  if (input.refunded > 0) {
    paymentRows.push(money('Reembolsado', -input.refunded));
    paymentRows.push(money('Neto cobrado', collected - input.refunded, true));
  }

  if (input.remaining > 0) {
    paymentRows.push(money('Saldo pendiente', input.remaining, true));
  }

  const sections: BillSection[] = [
    { title: null, rows: totals },
    { title: 'Pagos', rows: paymentRows },
  ];
  const documents = taxDocumentRows(input.taxDocuments);

  if (documents.length > 0) {
    sections.push({ title: 'Documento tributario', rows: documents });
  } else {
    notes.push('Comprobante de pago. No es documento tributario.');
  }

  return assemble(
    'RECEIPT',
    ctx,
    titleWithNumber('COMPROBANTE', input.number),
    paidAt ?? ctx.now,
    { lines, sections, notes },
  );
}

function creditNoteRows(input: RefundSlipInput): BillRow[] {
  const note = input.creditNote;

  if (!note) {
    return [
      row(
        input.creditNoteStatus === 'NOT_REQUIRED'
          ? 'No requiere nota de crédito'
          : 'Sin nota de crédito electrónica',
      ),
    ];
  }

  if (note.status === 'ISSUED' && note.folio !== null) {
    const rows = [row(`Nota de crédito N° ${note.folio}`)];

    if (note.referenceFolio !== null) {
      rows.push(row(`Ref. boleta N° ${note.referenceFolio}`));
    }

    return rows;
  }

  if (note.status === 'REJECTED') {
    return [row('Nota de crédito rechazada, revisar en Facturación')];
  }

  if (note.status === 'VOIDED') {
    return [row('Nota de crédito anulada')];
  }

  return [row('Nota de crédito en emisión')];
}

export function buildRefundSlipDocument(
  ctx: BillDocumentContext,
  input: RefundSlipInput,
): ReceiptDocument {
  const consumption = input.amount - input.tipAmount;
  const lines: BillRow[] =
    input.items.length > 0
      ? input.items.map((item) =>
          money(`${item.quantity} x ${sanitizeText(item.name)}`, item.amount),
        )
      : [money('Reembolso por monto', consumption)];
  const totals: BillRow[] = [money('Consumo devuelto', consumption)];

  if (input.tipAmount > 0) {
    totals.push(money('Propina devuelta', input.tipAmount));
  }

  totals.push(money('TOTAL REEMBOLSADO', input.amount, true));

  const reasonText = sanitizeText(input.reasonText).slice(0, MAX_REASON_LENGTH);
  const reason = [refundReasonLabel(input.reasonCode), reasonText]
    .filter((part) => part.length > 0)
    .join(': ');
  const details: BillRow[] = [
    row(`Medio: ${REFUND_METHOD_LABELS[input.method] ?? 'Otro'}`),
    row(`Motivo: ${reason}`),
  ];

  if (input.completedAt) {
    details.push(
      row(
        'Fecha del reembolso',
        formatLocalDateTime(input.completedAt, ctx.timezone),
      ),
    );
  }

  return assemble(
    'CREDIT_NOTE',
    ctx,
    titleWithNumber('REEMBOLSO', input.billNumber),
    input.completedAt ?? ctx.now,
    {
      lines,
      sections: [
        { title: null, rows: totals },
        { title: null, rows: details },
        { title: 'Nota de crédito', rows: creditNoteRows(input) },
      ],
      notes: ['Comprobante interno. No es documento tributario.'],
    },
  );
}

function zSalesRows(
  sales: NonNullable<ZReportInput['sales']>,
  input: ZReportInput,
) {
  const { documents } = sales;
  const range =
    documents.firstNumber !== null && documents.lastNumber !== null
      ? ` #${documents.firstNumber}-#${documents.lastNumber}`
      : '';
  const rows: BillRow[] = [
    row(`Documentos${range}`, String(documents.count)),
    money('Neto', Number(sales.netAmount)),
    money('IVA', Number(sales.vatAmount)),
  ];

  if (Number(sales.exemptAmount) > 0) {
    rows.push(money('Exento', Number(sales.exemptAmount)));
  }

  rows.push(
    money('Total ventas', Number(sales.total)),
    money('Propinas', Number(sales.tipAmount)),
    money('Cobrado total', Number(sales.collected), true),
    money(`Descuentos (${sales.discountCount})`, Number(sales.discounts)),
  );

  if (sales.partialCollections.bills > 0) {
    rows.push(
      money(
        `Cobros parciales (${sales.partialCollections.bills})`,
        Number(sales.partialCollections.amount),
      ),
    );
  }

  if (input.refunds && input.refunds.count > 0) {
    rows.push(
      money(
        `Reembolsos (${input.refunds.count})`,
        -Number(input.refunds.amount),
      ),
    );
  }

  if (input.afterRefunds) {
    rows.push(
      money('Neto tras reembolsos', Number(input.afterRefunds.netAmount), true),
    );
  }

  return rows;
}

function zItemRows(items: ZReportInput['byItem']): BillRow[] {
  const shown = items.slice(0, MAX_Z_ITEMS);
  const rest = items.slice(MAX_Z_ITEMS);
  const rows = shown.map((item) =>
    money(`${item.quantity} x ${sanitizeText(item.name)}`, Number(item.amount)),
  );

  if (rest.length > 0) {
    rows.push(
      money(
        `Otros (${rest.length} productos)`,
        rest.reduce((total, item) => total + Number(item.amount), 0),
      ),
    );
  }

  return rows;
}

function zCashRows(input: ZReportInput): BillRow[] {
  const rows: BillRow[] = [];

  for (const cashier of input.cashClosing.rows) {
    const name =
      cashier.name ?? (input.cashierScoped ? input.printedBy : 'Sin asignar');

    rows.push(row(sanitizeText(name), '', true));
    rows.push(money('Ventas en efectivo', Number(cashier.cashSales)));
    rows.push(money('Ingresos', Number(cashier.cashIn)));
    rows.push(money('Egresos', Number(cashier.cashOut)));
    rows.push(money('Reembolsos', Number(cashier.refundOut)));
    rows.push(money('Otros movimientos', Number(cashier.otherMovements)));
    rows.push(money('Efectivo esperado', Number(cashier.expectedCash), true));
  }

  if (!input.cashierScoped) {
    rows.push(
      money(
        'Efectivo esperado total',
        Number(input.cashClosing.expectedCash),
        true,
      ),
    );
  }

  return rows;
}

export function buildZReportDocument(
  ctx: BillDocumentContext,
  input: ZReportInput,
): ReceiptDocument {
  const printedBy = sanitizeText(input.printedBy);
  const sections: BillSection[] = [];
  const notes: string[] = [];

  if (input.sales) {
    sections.push({
      title: 'Ventas',
      rows: zSalesRows(input.sales, input),
    });
  }

  if (input.byMethod.length > 0) {
    sections.push({
      title: 'Por medio de pago',
      rows: input.byMethod.map((method) =>
        money(sanitizeText(method.label), Number(method.collected)),
      ),
    });
  }

  if (input.byCategory.length > 0) {
    sections.push({
      title: 'Por categoría',
      rows: input.byCategory.map((category) =>
        money(sanitizeText(category.category), Number(category.amount)),
      ),
    });
  }

  if (input.byItem.length > 0) {
    sections.push({ title: 'Por producto', rows: zItemRows(input.byItem) });
    notes.push('Monto repartido del total cobrado.');
  }

  sections.push({ title: 'Cierre de caja', rows: zCashRows(input) });

  if (input.cashierScoped) {
    notes.push(`Cierre de ${printedBy}`);
  }

  notes.push(
    `Impreso por ${printedBy} ${formatLocalDateTime(ctx.now, ctx.timezone)}`,
  );

  return assemble(
    'Z_REPORT',
    ctx,
    `Z DIARIO ${input.date}`,
    ctx.now,
    { lines: [], sections, notes },
    [
      `Día de negocio desde las ${String(input.businessDayStartHour).padStart(2, '0')}:00`,
    ],
  );
}
