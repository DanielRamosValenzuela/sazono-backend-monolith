import type { ReceiptDocument } from '../domain/receipt-document';
import { layoutBillDocument } from './bill-layout';
import { layoutReceipt, type LayoutLine } from './receipt-layout';

export function layoutDocument(
  doc: ReceiptDocument,
  columns: number,
): LayoutLine[] {
  return doc.bill
    ? layoutBillDocument(doc, columns)
    : layoutReceipt(doc, columns);
}
