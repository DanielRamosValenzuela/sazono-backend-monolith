export type ReceiptKind =
  | 'COMANDA'
  | 'VOID'
  | 'TEST'
  | 'PRECUENTA'
  | 'RECEIPT'
  | 'CREDIT_NOTE'
  | 'Z_REPORT';

export type ReceiptLine = {
  qty: number;
  name: string;
  options: string[];
  note: string | null;
  allergens?: string[];
};

export const ALLERGY_BANNER = '** ALERGIA **';

export type BillRow = { label: string; value: string; strong?: boolean };

export type BillSection = { title: string | null; rows: BillRow[] };

export type BillBody = {
  headerLines: string[];
  lines: BillRow[];
  sections: BillSection[];
  notes: string[];
};

export type ReceiptDocument = {
  v: 1;
  kind: ReceiptKind;
  copies: number;
  header: { station: string; number: string };
  meta: {
    printedAtLabel: string;
    createdAtIso: string;
    placeLabel: string;
    staffLabel: string;
    customerLabel: string | null;
    orderNotes: string | null;
  };
  banners: string[];
  lines: ReceiptLine[];
  footer: { qrPayload: string | null };
  bill?: BillBody;
};

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isBillRow = (value: unknown): boolean => {
  const row = value as Partial<BillRow> | null;

  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.label === 'string' &&
    typeof row.value === 'string'
  );
};

const isBillSection = (value: unknown): boolean => {
  const section = value as Partial<BillSection> | null;

  return (
    !!section &&
    typeof section === 'object' &&
    Array.isArray(section.rows) &&
    section.rows.every(isBillRow)
  );
};

function isBillBody(value: unknown): value is BillBody {
  const bill = value as Partial<BillBody> | null;

  return (
    !!bill &&
    typeof bill === 'object' &&
    isStringArray(bill.headerLines) &&
    isStringArray(bill.notes) &&
    Array.isArray(bill.lines) &&
    bill.lines.every(isBillRow) &&
    Array.isArray(bill.sections) &&
    bill.sections.every(isBillSection)
  );
}

export function isReceiptDocument(value: unknown): value is ReceiptDocument {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const doc = value as Partial<ReceiptDocument>;

  return (
    doc.v === 1 &&
    typeof doc.kind === 'string' &&
    !!doc.header &&
    typeof doc.header.station === 'string' &&
    typeof doc.header.number === 'string' &&
    !!doc.meta &&
    Array.isArray(doc.lines) &&
    Array.isArray(doc.banners) &&
    (doc.bill === undefined || isBillBody(doc.bill))
  );
}
