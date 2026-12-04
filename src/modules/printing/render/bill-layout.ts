import type { ReceiptDocument } from '../domain/receipt-document';
import {
  CUT_LABEL,
  fitsDouble,
  justify,
  wrapText,
  type LayoutLine,
} from './receipt-layout';

const MIN_LABEL_WIDTH = 8;

const plain = (text: string, bold = false): LayoutLine => ({
  text,
  align: 'left',
  bold,
  size: 1,
  kind: 'text',
});

const centered = (text: string, size: 1 | 2, bold: boolean): LayoutLine => ({
  text,
  align: 'center',
  bold,
  size,
  kind: 'text',
});

export function rowLines(
  label: string,
  value: string,
  columns: number,
): string[] {
  const indent = label.length - label.trimStart().length;
  const text = label.trim();

  if (value.length === 0) {
    return wrapText(text, columns, indent, indent);
  }

  if (label.length + 1 + value.length <= columns) {
    return [label + ' '.repeat(columns - label.length - value.length) + value];
  }

  const width = columns - value.length - 1;

  if (width < MIN_LABEL_WIDTH) {
    return [
      ...wrapText(text, columns, indent, indent),
      ' '.repeat(Math.max(columns - value.length, 0)) + value,
    ];
  }

  const rows = wrapText(text, width, indent, indent);
  const last = rows.length - 1;

  rows[last] = rows[last].padEnd(columns - value.length) + value;

  return rows;
}

export function layoutBillDocument(
  doc: ReceiptDocument,
  columns: number,
): LayoutLine[] {
  const bill = doc.bill ?? {
    headerLines: [],
    lines: [],
    sections: [],
    notes: [],
  };
  const out: LayoutLine[] = [];
  const separator = plain('.'.repeat(columns));
  const title = doc.header.number;

  bill.headerLines.forEach((line, index) => {
    for (const row of wrapText(line, columns, 0, 0)) {
      out.push(centered(row.trim(), 1, index === 0));
    }
  });

  out.push(centered(title, fitsDouble(title, columns) ? 2 : 1, true));

  for (const banner of doc.banners) {
    for (const row of wrapText(banner, columns, 0, 0)) {
      out.push(centered(row.trim(), 1, true));
    }
  }

  for (const row of justify(
    doc.meta.printedAtLabel,
    doc.meta.placeLabel,
    columns,
  )) {
    out.push(plain(row));
  }

  const customer = doc.meta.customerLabel
    ? `Cliente: ${doc.meta.customerLabel}`
    : '';
  const staff = doc.meta.staffLabel;

  if (columns >= 42 && staff.length + 1 + customer.length <= columns) {
    if (staff.length > 0 || customer.length > 0) {
      for (const row of justify(staff, customer, columns)) {
        out.push(plain(row));
      }
    }
  } else {
    if (staff.length > 0) {
      for (const row of wrapText(staff, columns, 0, 0)) {
        out.push(plain(row));
      }
    }

    if (customer.length > 0) {
      for (const row of wrapText(customer, columns, 0, 5)) {
        out.push(plain(row));
      }
    }
  }

  out.push(separator);

  if (bill.lines.length > 0) {
    for (const line of bill.lines) {
      for (const row of rowLines(line.label, line.value, columns)) {
        out.push(plain(row, line.strong === true));
      }
    }

    out.push(separator);
  }

  bill.sections.forEach((section, index) => {
    if (index > 0) {
      out.push(plain(''));
    }

    if (section.title) {
      out.push(plain(section.title, true));
    }

    for (const line of section.rows) {
      for (const row of rowLines(line.label, line.value, columns)) {
        out.push(plain(row, line.strong === true));
      }
    }
  });

  out.push(separator);

  for (const note of bill.notes) {
    for (const row of wrapText(note, columns, 0, 0)) {
      out.push(centered(row.trim(), 1, false));
    }
  }

  out.push({
    text: CUT_LABEL,
    align: 'left',
    bold: false,
    size: 1,
    kind: 'cut',
  });

  return out;
}
