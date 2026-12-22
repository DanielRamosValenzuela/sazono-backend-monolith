import { NotFoundException } from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  TaxDocumentStatus,
  TaxDocumentType,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { QrReceiptService, paymentCategory } from './qr-receipt.service';
import type { TaxDocumentsService } from './tax-documents.service';

const d = (value: number) => new Prisma.Decimal(value);

function billRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bill-1',
    status: BillStatus.PAID,
    number: 41,
    subtotalAmount: d(20000),
    discountAmount: d(0),
    tipAmount: d(2000),
    totalAmount: d(22000),
    remainingAmount: d(0),
    branch: {
      name: 'Casa Matriz',
      restaurant: { name: 'Belifest', taxId: '76.795.561-8', country: 'CL' },
    },
    billItems: [
      { description: 'Pisco sour', quantity: 2, totalPrice: d(12000) },
      { description: 'Empanada', quantity: 1, totalPrice: d(8000) },
    ],
    payments: [
      {
        amount: d(10000),
        method: PaymentMethod.CASH,
        paidAt: new Date('2026-11-19T20:00:00Z'),
      },
      {
        amount: d(12000),
        method: PaymentMethod.CREDIT_CARD,
        paidAt: new Date('2026-11-19T20:10:00Z'),
      },
    ],
    taxDocuments: [
      {
        id: 'td-1',
        type: TaxDocumentType.BOLETA_AFECTA,
        folio: 734085,
        status: TaxDocumentStatus.ISSUED,
        providerDocId: 'tok1',
      },
      {
        id: 'td-2',
        type: TaxDocumentType.BOLETA_AFECTA,
        folio: null,
        status: TaxDocumentStatus.PENDING,
        providerDocId: null,
      },
    ],
    ...overrides,
  };
}

function build(
  options: {
    table?: Record<string, unknown> | null;
    bill?: ReturnType<typeof billRow> | null;
    document?: Record<string, unknown> | null;
  } = {},
) {
  const prisma = {
    table: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          options.table === undefined
            ? { id: 'table-1', isVirtual: false }
            : options.table,
        ),
    },
    bill: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.bill === undefined ? billRow() : options.bill,
        ),
    },
    taxDocument: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.document === undefined
            ? { id: 'td-1', status: TaxDocumentStatus.ISSUED }
            : options.document,
        ),
    },
  };
  const documents = {
    downloadIssuedPdf: jest
      .fn()
      .mockResolvedValue({ data: Buffer.from('%PDF'), fileName: 'b-1.pdf' }),
  };
  const service = new QrReceiptService(
    prisma as unknown as PrismaService,
    documents as unknown as TaxDocumentsService,
  );

  return { service, prisma, documents };
}

describe('QrReceiptService.getReceipt', () => {
  it('returns lines, totals, tip, payments and documents of a paid bill of the table', async () => {
    const ctx = build();

    const receipt = await ctx.service.getReceipt('qr-1', 'bill-1');

    expect(ctx.prisma.bill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'bill-1',
          tableSession: { tableId: 'table-1' },
          payments: { some: { status: PaymentStatus.PAID } },
        },
      }),
    );
    expect(receipt).toEqual({
      billId: 'bill-1',
      status: BillStatus.PAID,
      restaurantName: 'Belifest',
      restaurantTaxId: '76.795.561-8',
      restaurantTaxIdLabel: 'RUT',
      branchName: 'Casa Matriz',
      billNumber: 41,
      paidAt: '2026-11-19T20:10:00.000Z',
      lines: [
        { name: 'Pisco sour', quantity: 2, totalPrice: '12000' },
        { name: 'Empanada', quantity: 1, totalPrice: '8000' },
      ],
      subtotalAmount: '20000',
      discountAmount: '0',
      tipAmount: '2000',
      totalAmount: '22000',
      remainingAmount: '0',
      payments: [
        { method: 'CASH', amount: '10000' },
        { method: 'CARD', amount: '12000' },
      ],
      documents: [
        {
          id: 'td-1',
          type: 'BOLETA_AFECTA',
          folio: 734085,
          status: 'ISSUED',
          hasPdf: true,
        },
        {
          id: 'td-2',
          type: 'BOLETA_AFECTA',
          folio: null,
          status: 'PENDING',
          hasPdf: false,
        },
      ],
    });
  });

  it('only reads open lines, paid payments and non voided documents', async () => {
    const ctx = build();

    await ctx.service.getReceipt('qr-1', 'bill-1');

    const select = (
      ctx.prisma.bill.findFirst.mock.calls[0] as [
        {
          select: {
            billItems: { where: unknown };
            payments: { where: unknown };
            taxDocuments: { where: unknown };
          };
        },
      ]
    )[0].select;
    expect(select.billItems.where).toEqual({ status: BillItemStatus.OPEN });
    expect(select.payments.where).toEqual({ status: PaymentStatus.PAID });
    expect(select.taxDocuments.where).toEqual({
      status: {
        in: [
          TaxDocumentStatus.PENDING,
          TaxDocumentStatus.ISSUED,
          TaxDocumentStatus.REJECTED,
        ],
      },
    });
  });

  it('never exposes staff, provider or internal ids', async () => {
    const ctx = build();

    const text = JSON.stringify(await ctx.service.getReceipt('qr-1', 'bill-1'));

    expect(text).not.toContain('tok1');
    expect(text).not.toMatch(/staff|providerDocId|table-1|branchId/i);
  });

  it('answers 404 for an unknown or virtual table', async () => {
    for (const table of [null, { id: 'table-1', isVirtual: true }]) {
      const ctx = build({ table });

      await expect(
        ctx.service.getReceipt('qr-1', 'bill-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.bill.findFirst).not.toHaveBeenCalled();
    }
  });

  it('answers 404 QR_RECEIPT_NOT_FOUND for a bill of another table or without a paid payment', async () => {
    const ctx = build({ bill: null });

    await expect(
      ctx.service.getReceipt('qr-1', 'bill-1'),
    ).rejects.toMatchObject({
      response: { code: 'QR_RECEIPT_NOT_FOUND' },
    });
  });
});

describe('QrReceiptService.getPdf', () => {
  it('downloads the pdf of an issued document of the bill', async () => {
    const ctx = build();

    const result = await ctx.service.getPdf('qr-1', 'bill-1', 'td-1');

    expect(ctx.prisma.taxDocument.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'td-1',
        billId: 'bill-1',
        status: TaxDocumentStatus.ISSUED,
        providerDocId: { not: null },
      },
    });
    expect(ctx.documents.downloadIssuedPdf).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'td-1' }),
    );
    expect(result.fileName).toBe('b-1.pdf');
  });

  it('answers 404 for a document of another bill or one that is not issued', async () => {
    const ctx = build({ document: null });

    await expect(
      ctx.service.getPdf('qr-1', 'bill-1', 'td-9'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.documents.downloadIssuedPdf).not.toHaveBeenCalled();
  });

  it('answers 404 before touching documents when the bill does not belong to the table', async () => {
    const ctx = build({ bill: null });

    await expect(
      ctx.service.getPdf('qr-1', 'bill-1', 'td-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.prisma.taxDocument.findFirst).not.toHaveBeenCalled();
    expect(ctx.documents.downloadIssuedPdf).not.toHaveBeenCalled();
  });
});

describe('paymentCategory', () => {
  it('groups payment methods into the diner-facing categories', () => {
    expect(paymentCategory(PaymentMethod.CASH)).toBe('CASH');
    expect(paymentCategory(PaymentMethod.DEBIT_CARD)).toBe('CARD');
    expect(paymentCategory(PaymentMethod.MERCADO_PAGO)).toBe('ONLINE');
    expect(paymentCategory(PaymentMethod.VOUCHER)).toBe('OTHER');
    expect(paymentCategory(null)).toBe('OTHER');
  });
});
