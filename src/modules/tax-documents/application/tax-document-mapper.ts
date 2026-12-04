import {
  TaxDocumentStatus,
  type Prisma,
  type TaxDocument,
} from '@prisma/client';
import type { TaxDocumentResponseDto } from '../presentation/http/dto/tax-documents.dto';

export const TAX_DOCUMENT_PDF_PATH = (id: string) =>
  `/v1/tax-documents/${id}/pdf`;

export function isManualRetryNeeded(
  doc: Pick<TaxDocument, 'status' | 'nextAttemptAt'>,
): boolean {
  return doc.status === TaxDocumentStatus.PENDING && doc.nextAttemptAt === null;
}

export function isRetryable(
  doc: Pick<TaxDocument, 'status' | 'nextAttemptAt' | 'providerDocId'>,
): boolean {
  return (
    isManualRetryNeeded(doc) ||
    (doc.status === TaxDocumentStatus.REJECTED && !doc.providerDocId)
  );
}

type BillLabelSession = {
  isCounter: boolean;
  ticketNumber: number | null;
  table: { name: string };
};

export const TAX_DOCUMENT_BILL_LABEL_INCLUDE = {
  bill: {
    select: {
      tableSession: {
        select: {
          isCounter: true,
          ticketNumber: true,
          table: { select: { name: true } },
        },
      },
    },
  },
} as const;

export const TAX_DOCUMENT_ROW_SELECT = {
  id: true,
  type: true,
  status: true,
  billId: true,
  branchId: true,
  refundId: true,
  referenceDocumentId: true,
  referenceCode: true,
  folio: true,
  issuedAt: true,
  netAmount: true,
  vatAmount: true,
  tipAmount: true,
  totalAmount: true,
  provider: true,
  providerDocId: true,
  providerStatus: true,
  attempts: true,
  nextAttemptAt: true,
  lastAttemptAt: true,
  lastError: true,
  reason: true,
  createdAt: true,
} as const satisfies Prisma.TaxDocumentSelect;

export type TaxDocumentRow = Pick<
  TaxDocument,
  keyof typeof TAX_DOCUMENT_ROW_SELECT
>;

export const TAX_DOCUMENT_LIST_SELECT = {
  ...TAX_DOCUMENT_ROW_SELECT,
  ...TAX_DOCUMENT_BILL_LABEL_INCLUDE,
} as const;

export function billLabelOf(
  session: BillLabelSession | null | undefined,
): string | null {
  if (!session) {
    return null;
  }

  if (session.isCounter) {
    return session.ticketNumber === null
      ? 'Mesa virtual'
      : `Ticket #${session.ticketNumber}`;
  }

  return session.table.name || null;
}

export function mapTaxDocument(
  doc: TaxDocumentRow,
  billLabel: string | null = null,
): TaxDocumentResponseDto {
  const hasPdf =
    doc.status === TaxDocumentStatus.ISSUED && Boolean(doc.providerDocId);

  return {
    id: doc.id,
    type: doc.type,
    status: doc.status,
    billId: doc.billId,
    billLabel,
    branchId: doc.branchId,
    refundId: doc.refundId,
    referenceDocumentId: doc.referenceDocumentId,
    referenceCode: doc.referenceCode,
    folio: doc.folio,
    issuedAt: doc.issuedAt?.toISOString() ?? null,
    netAmount: doc.netAmount.toString(),
    vatAmount: doc.vatAmount.toString(),
    tipAmount: doc.tipAmount.toString(),
    totalAmount: doc.totalAmount.toString(),
    provider: doc.provider,
    providerStatus: doc.providerStatus,
    attempts: doc.attempts,
    nextAttemptAt: doc.nextAttemptAt?.toISOString() ?? null,
    lastAttemptAt: doc.lastAttemptAt?.toISOString() ?? null,
    lastError: doc.lastError,
    needsManualRetry: isManualRetryNeeded(doc),
    canRetry: isRetryable(doc),
    hasPdf,
    pdfUrl: hasPdf ? TAX_DOCUMENT_PDF_PATH(doc.id) : null,
    reason: doc.reason,
    createdAt: doc.createdAt.toISOString(),
  };
}
