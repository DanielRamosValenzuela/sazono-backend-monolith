import type { Printer } from '@prisma/client';
import {
  buildPaymentReceiptDocument,
  buildPreBillDocument,
  buildRefundSlipDocument,
  buildZReportDocument,
  type BillDocumentContext,
} from '../domain/bill-document-builder';
import { buildReceiptDocument } from '../domain/receipt-builder';
import type { ReceiptDocument } from '../domain/receipt-document';
import {
  renderPrinterBytes,
  renderPrinterHtml,
} from '../application/render-job';
import { rowLines, layoutBillDocument } from './bill-layout';
import { encodeText } from './codepages';
import { renderEscPos, toHex } from './escpos.renderer';
import { layoutDocument } from './layout-document';
import { layoutReceipt } from './receipt-layout';
import { renderText } from './text.renderer';

const ctx: BillDocumentContext = {
  restaurant: {
    name: 'Belifest',
    legalName: 'Belifest SpA',
    taxId: '76.123.456-7',
  },
  branch: {
    name: 'Sucursal Centro',
    address: 'Av. Providencia 1234, Santiago',
  },
  timezone: 'America/Santiago',
  now: new Date('2026-12-05T17:32:00.000Z'),
  placeLabel: 'MESA 7',
  staffLabel: 'PEREZ, JUANITA',
  customerLabel: 'Pedro',
};

const lines = [
  {
    quantity: 2,
    description: 'Pizza 3 quesos con extra de aceitunas y albahaca fresca',
    totalAmount: 18000,
  },
  { quantity: 1, description: 'Café', totalAmount: 2500 },
];

const preBill = () =>
  buildPreBillDocument(ctx, {
    number: 675,
    lines,
    subtotal: 20500,
    discount: 1000,
    tip: 0,
    total: 19500,
    remaining: 19500,
    tipDefaultPercent: 0,
  });

const receipt = () =>
  buildPaymentReceiptDocument(ctx, {
    number: 675,
    lines,
    subtotal: 20500,
    discount: 1000,
    tip: 1950,
    total: 21450,
    remaining: 0,
    refunded: 2500,
    vatIncluded: 3125,
    payments: [
      {
        method: 'CASH',
        amount: 10000,
        tipAmount: 0,
        paidAt: new Date('2026-12-05T17:40:00.000Z'),
      },
      {
        method: 'CREDIT_CARD',
        amount: 11450,
        tipAmount: 1950,
        paidAt: new Date('2026-12-05T17:50:00.000Z'),
      },
    ],
    taxDocuments: [{ type: 'BOLETA_AFECTA', status: 'ISSUED', folio: 1234 }],
  });

const refundSlip = () =>
  buildRefundSlipDocument(ctx, {
    billNumber: 675,
    items: [{ name: 'Café', quantity: 1, amount: 2500 }],
    amount: 2750,
    tipAmount: 250,
    method: 'CASH_MANUAL',
    reasonCode: 'QUALITY_ISSUE',
    reasonText: 'Estaba frío',
    completedAt: new Date('2026-12-05T18:00:00.000Z'),
    creditNoteStatus: 'PENDING',
    creditNote: { status: 'ISSUED', folio: 55, referenceFolio: 1234 },
  });

const zReport = () =>
  buildZReportDocument(
    { ...ctx, placeLabel: '', staffLabel: '', customerLabel: null },
    {
      date: '2026-12-05',
      businessDayStartHour: 4,
      cashierScoped: false,
      printedBy: 'Admin, Ana',
      sales: {
        documents: { count: 3, firstNumber: 10, lastNumber: 12 },
        partialCollections: { bills: 1, amount: '5000' },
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
      byCategory: [{ category: 'Pizzas', amount: '30000' }],
      byItem: [{ name: 'Pizza', quantity: 3, amount: '30000' }],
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
    },
  );

const comanda = () =>
  buildReceiptDocument({
    stationName: 'pizza',
    displayNumber: '#01-023',
    sentAt: new Date('2026-11-25T17:32:00.000Z'),
    timezone: 'America/Santiago',
    isCounter: false,
    ticketNumber: null,
    tableCode: '7',
    customerLabel: 'Pedro',
    orderNotes: null,
    isQrOrder: false,
    staff: { firstName: 'Juanita', lastName: 'Cajero' },
    items: [{ quantity: 1, name: 'Pizza', notes: null, options: [] }],
  });

const rowsAt = (doc: ReceiptDocument, columns: number) =>
  renderText(doc, columns)
    .split('\n')
    .map((row) => row.padEnd(columns));

const PRE_BILL_32 = [
  '          Belifest SpA          ',
  '        RUT 76.123.456-7        ',
  '        Sucursal Centro         ',
  ' Av. Providencia 1234, Santiago ',
  '          CUENTA #675           ',
  '05/12/2026 14:32          MESA 7',
  'PEREZ, JUANITA                  ',
  'Cliente: Pedro                  ',
  '................................',
  '2 x Pizza 3 quesos con          ',
  'extra de aceitunas y            ',
  'albahaca fresca          $18.000',
  '1 x Café                  $2.500',
  '................................',
  'Subtotal                 $20.500',
  'Descuento                -$1.000',
  'Total                    $19.500',
  'SALDO A PAGAR            $19.500',
  '                                ',
  'Propina sugerida                ',
  'Propina sugerida 10%      $1.950',
  'Total con propina               ',
  'sugerida                 $21.450',
  '................................',
  ' Propina sugerida y voluntaria. ',
  'Este documento no es una boleta ',
  '   ni un comprobante de pago.   ',
  '(corte)                         ',
];

const PRE_BILL_48 = [
  '                  Belifest SpA                  ',
  '                RUT 76.123.456-7                ',
  '                Sucursal Centro                 ',
  '         Av. Providencia 1234, Santiago         ',
  '                  CUENTA #675                   ',
  '05/12/2026 14:32                          MESA 7',
  'PEREZ, JUANITA                    Cliente: Pedro',
  '................................................',
  '2 x Pizza 3 quesos con extra de                 ',
  'aceitunas y albahaca fresca              $18.000',
  '1 x Café                                  $2.500',
  '................................................',
  'Subtotal                                 $20.500',
  'Descuento                                -$1.000',
  'Total                                    $19.500',
  'SALDO A PAGAR                            $19.500',
  '                                                ',
  'Propina sugerida                                ',
  'Propina sugerida 10%                      $1.950',
  'Total con propina sugerida               $21.450',
  '................................................',
  '         Propina sugerida y voluntaria.         ',
  '     Este documento no es una boleta ni un      ',
  '              comprobante de pago.              ',
  '(corte)                                         ',
];

const RECEIPT_32 = [
  '          Belifest SpA          ',
  '        RUT 76.123.456-7        ',
  '        Sucursal Centro         ',
  ' Av. Providencia 1234, Santiago ',
  '        COMPROBANTE #675        ',
  '05/12/2026 14:50          MESA 7',
  'PEREZ, JUANITA                  ',
  'Cliente: Pedro                  ',
  '................................',
  '2 x Pizza 3 quesos con          ',
  'extra de aceitunas y            ',
  'albahaca fresca          $18.000',
  '1 x Café                  $2.500',
  '................................',
  'Subtotal                 $20.500',
  'Descuento                -$1.000',
  'Propina                   $1.950',
  'TOTAL                    $21.450',
  'IVA incluido              $3.125',
  '                                ',
  'Pagos                           ',
  'Efectivo                 $10.000',
  'Tarjeta de crédito       $11.450',
  '  incl. propina           $1.950',
  'Reembolsado              -$2.500',
  'Neto cobrado             $18.950',
  '                                ',
  'Documento tributario            ',
  'Boleta electrónica N° 1234      ',
  '................................',
  '(corte)                         ',
];

describe('layoutBillDocument', () => {
  it.each([
    ['pre-bill', preBill, 32, PRE_BILL_32],
    ['pre-bill', preBill, 48, PRE_BILL_48],
    ['receipt', receipt, 32, RECEIPT_32],
  ])(
    'renders the %s golden text at %i columns',
    (_name, build, columns, art) => {
      expect(rowsAt(build(), columns)).toEqual(art);
    },
  );

  it.each([32, 42, 48])(
    'never exceeds %i columns for any document',
    (columns) => {
      for (const doc of [preBill(), receipt(), refundSlip(), zReport()]) {
        for (const line of layoutBillDocument(doc, columns)) {
          expect(line.text.length).toBeLessThanOrEqual(columns);
        }
      }
    },
  );

  it('splits a long item name without losing the amount aligned to the right', () => {
    const doc = buildPreBillDocument(ctx, {
      number: 1,
      lines: [{ quantity: 1, description: 'N'.repeat(60), totalAmount: 12500 }],
      subtotal: 12500,
      discount: 0,
      tip: 0,
      total: 12500,
      remaining: 12500,
      tipDefaultPercent: 0,
    });
    const rows = rowsAt(doc, 32);
    const start = rows.findIndex((row) => row.startsWith('1 x'));
    const last = rows.findIndex((row) => row.endsWith('$12.500'));

    expect(last).toBeGreaterThan(start);
    expect(rows[last].length).toBe(32);
    expect(
      rows
        .slice(start, last + 1)
        .join('')
        .split('N').length - 1,
    ).toBe(60);
    rows.forEach((row) => expect(row.length).toBe(32));
  });

  it('prints the title doubled only when it fits', () => {
    const short = layoutBillDocument(preBill(), 32).find(
      (line) => line.text === 'CUENTA #675',
    );
    const long = layoutBillDocument(zReport(), 32).find((line) =>
      line.text.startsWith('Z DIARIO'),
    );
    const longWide = layoutBillDocument(zReport(), 48).find((line) =>
      line.text.startsWith('Z DIARIO'),
    );

    expect(short?.size).toBe(2);
    expect(long?.size).toBe(1);
    expect(long?.bold).toBe(true);
    expect(longWide?.size).toBe(2);
  });

  it('puts the business name in bold and the strong rows in bold', () => {
    const layout = layoutBillDocument(preBill(), 32);

    expect(layout[0]).toMatchObject({ text: 'Belifest SpA', bold: true });
    expect(layout[1].bold).toBe(false);
    expect(layout.find((line) => line.text.startsWith('SALDO'))?.bold).toBe(
      true,
    );
    expect(layout.find((line) => line.text.startsWith('Subtotal'))?.bold).toBe(
      false,
    );
    expect(layout.some((line) => line.kind === 'qr')).toBe(false);
    expect(layout.at(-1)?.kind).toBe('cut');
  });

  it('prints the refund slip and the Z report on the narrow paper', () => {
    const slip = renderText(refundSlip(), 32);
    const z = renderText(zReport(), 32);

    expect(slip).toContain('TOTAL REEMBOLSADO         $2.750');
    expect(slip).toContain('Nota de crédito N° 55');
    expect(slip).toContain('Ref. boleta N° 1234');
    expect(z).toContain('Cobrado total            $38.700');
    expect(z).toContain('Efectivo esperado total  $17.250');
  });

  it('dispatches by the presence of the bill body', () => {
    const station = comanda();

    expect(layoutDocument(station, 32)).toEqual(layoutReceipt(station, 32));
    expect(layoutDocument(preBill(), 32)).toEqual(
      layoutBillDocument(preBill(), 32),
    );
  });
});

describe('rowLines', () => {
  it('justifies a row that fits', () => {
    expect(rowLines('Total', '$100', 16)).toEqual(['Total       $100']);
  });

  it('wraps the label and keeps the value on the last row', () => {
    expect(rowLines('Total con propina sugerida', '$21.450', 24)).toEqual([
      'Total con',
      'propina sugerida $21.450',
    ]);
  });

  it('wraps a label without a value', () => {
    expect(rowLines('Medio: Efectivo, entregar al cliente', '', 20)).toEqual([
      'Medio: Efectivo,',
      'entregar al cliente',
    ]);
  });

  it('keeps the indent of a detail row', () => {
    expect(rowLines('  incl. propina', '$250', 32)).toEqual([
      '  incl. propina             $250',
    ]);
  });

  it('puts the value on its own row when no room is left for the label', () => {
    expect(rowLines('Algo muy largo', '$1.234.567.890', 20)).toEqual([
      'Algo muy largo',
      '      $1.234.567.890',
    ]);
  });
});

describe('bill documents in the renderers', () => {
  const options = { columns: 32, codepage: 'cp858' };
  const drawerPulse = '1b 70 00 19 fa';

  it('never sends the cash drawer pulse for a bill document', () => {
    const bill = toHex(
      renderEscPos(preBill(), { ...options, cashDrawer: true }),
    );
    const station = toHex(
      renderEscPos(comanda(), { ...options, cashDrawer: true }),
    );

    expect(bill).not.toContain(drawerPulse);
    expect(station).toContain(drawerPulse);
  });

  it('emits one copy of a bill document even when the printer has two', () => {
    const printer = {
      columns: 32,
      paperWidthMm: 58,
      codepage: 'cp858',
      escTCodepageId: null,
      autoCut: true,
      cashDrawer: true,
      copies: 2,
    } as unknown as Printer;
    const cuts = (bytes: Uint8Array) =>
      toHex(bytes).split('1b 64 02 1d 56 42 00').length - 1;
    const receipts = (html: string) => html.split('class="receipt"').length - 1;

    expect(cuts(renderPrinterBytes(preBill(), printer))).toBe(1);
    expect(cuts(renderPrinterBytes(comanda(), printer))).toBe(2);
    expect(receipts(renderPrinterHtml(preBill(), printer))).toBe(1);
    expect(receipts(renderPrinterHtml(comanda(), printer))).toBe(2);
    expect(toHex(renderPrinterBytes(preBill(), printer))).not.toContain(
      drawerPulse,
    );
  });

  it('encodes accents, enie and the degree sign in cp858 and windows1252', () => {
    const text = 'Tarjeta de crédito Piña N° ¿Sí?';

    expect(Array.from(encodeText(text, 'cp858'))).toEqual(
      expect.arrayContaining([0x82, 0xa4, 0xf8, 0xa8, 0xa1]),
    );
    expect(Array.from(encodeText(text, 'windows1252'))).toEqual(
      expect.arrayContaining([0xe9, 0xf1, 0xb0, 0xbf, 0xed]),
    );
    expect(
      toHex(renderEscPos(receipt(), { ...options, codepage: 'windows1252' })),
    ).toContain('e9');
  });

  it('escapes html coming from an item name in the preview', () => {
    const doc = buildPreBillDocument(ctx, {
      number: 1,
      lines: [
        {
          quantity: 1,
          description: '<script>alert("x")</script> & \'q\'',
          totalAmount: 100,
        },
      ],
      subtotal: 100,
      discount: 0,
      tip: 0,
      total: 100,
      remaining: 100,
      tipDefaultPercent: 0,
    });
    const printer = {
      columns: 48,
      paperWidthMm: 80,
      copies: 1,
    } as unknown as Printer;
    const html = renderPrinterHtml(doc, printer, true);

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)');
    expect(html).toContain('&amp;');
  });

  it('keeps the existing comanda rendering identical', () => {
    const station = comanda();

    expect(renderText(station, 32)).toBe(
      layoutReceipt(station, 32)
        .map((line) =>
          line.align === 'center'
            ? ' '.repeat(Math.max(Math.floor((32 - line.text.length) / 2), 0)) +
              line.text
            : line.text,
        )
        .map((row) => row.trimEnd())
        .join('\n'),
    );
  });
});
