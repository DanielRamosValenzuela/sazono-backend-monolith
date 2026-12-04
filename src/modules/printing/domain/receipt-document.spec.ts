import { buildTestDocument } from './receipt-builder';
import { isReceiptDocument } from './receipt-document';

const base = () =>
  buildTestDocument({
    printerName: 'Caja',
    now: new Date('2026-12-05T12:00:00Z'),
    timezone: 'America/Santiago',
  });

const billBody = () => ({
  headerLines: ['Belifest'],
  lines: [{ label: '1 x Cafe', value: '$2.500' }],
  sections: [
    { title: null, rows: [{ label: 'Total', value: '$2.500', strong: true }] },
  ],
  notes: ['Gracias'],
});

describe('isReceiptDocument', () => {
  it('accepts station documents without a bill body', () => {
    expect(isReceiptDocument(base())).toBe(true);
  });

  it('accepts a document with a well formed bill body', () => {
    expect(
      isReceiptDocument({ ...base(), kind: 'PRECUENTA', bill: billBody() }),
    ).toBe(true);
  });

  it('rejects a bill body whose sections is not an array', () => {
    expect(
      isReceiptDocument({ ...base(), bill: { ...billBody(), sections: {} } }),
    ).toBe(false);
  });

  it('rejects a bill body with malformed rows or notes', () => {
    expect(
      isReceiptDocument({
        ...base(),
        bill: { ...billBody(), lines: [{ label: 'x', value: 5 }] },
      }),
    ).toBe(false);
    expect(
      isReceiptDocument({
        ...base(),
        bill: { ...billBody(), sections: [{ title: null, rows: 'x' }] },
      }),
    ).toBe(false);
    expect(
      isReceiptDocument({ ...base(), bill: { ...billBody(), notes: [1] } }),
    ).toBe(false);
    expect(
      isReceiptDocument({
        ...base(),
        bill: { ...billBody(), headerLines: 'x' },
      }),
    ).toBe(false);
    expect(isReceiptDocument({ ...base(), bill: null })).toBe(false);
  });

  it('rejects non documents', () => {
    expect(isReceiptDocument(null)).toBe(false);
    expect(isReceiptDocument({ v: 1 })).toBe(false);
  });
});
