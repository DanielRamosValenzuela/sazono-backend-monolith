import { Injectable, NotFoundException } from '@nestjs/common';
import {
  BillItemStatus,
  PaymentMethod,
  PaymentStatus,
  TaxDocumentStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type {
  QrReceiptResponseDto,
  QrReceiptPaymentCategory,
} from '../presentation/http/dto/qr-receipt.dto';
import { taxIdLabel } from '../../restaurants/domain/country';
import { TaxDocumentsService } from './tax-documents.service';

const RECEIPT_DOCUMENT_STATUSES = [
  TaxDocumentStatus.PENDING,
  TaxDocumentStatus.ISSUED,
  TaxDocumentStatus.REJECTED,
];

export function paymentCategory(
  method: PaymentMethod | null,
): QrReceiptPaymentCategory {
  switch (method) {
    case PaymentMethod.CASH:
      return 'CASH';
    case PaymentMethod.CREDIT_CARD:
    case PaymentMethod.DEBIT_CARD:
      return 'CARD';
    case PaymentMethod.MERCADO_PAGO:
    case PaymentMethod.MACH:
    case PaymentMethod.TRANSFER:
      return 'ONLINE';
    default:
      return 'OTHER';
  }
}

@Injectable()
export class QrReceiptService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documents: TaxDocumentsService,
  ) {}

  async getReceipt(
    qrToken: string,
    billId: string,
  ): Promise<QrReceiptResponseDto> {
    const bill = await this.findPaidBill(qrToken, billId);
    const paidAt = bill.payments.reduce<Date | null>(
      (latest, payment) =>
        payment.paidAt && (!latest || payment.paidAt > latest)
          ? payment.paidAt
          : latest,
      null,
    );

    return {
      billId: bill.id,
      status: bill.status,
      restaurantName: bill.branch.restaurant.name,
      restaurantTaxId: bill.branch.restaurant.taxId,
      restaurantTaxIdLabel: taxIdLabel(bill.branch.restaurant.country),
      branchName: bill.branch.name,
      billNumber: bill.number,
      paidAt: paidAt?.toISOString() ?? null,
      lines: bill.billItems.map((item) => ({
        name: item.description,
        quantity: item.quantity,
        totalPrice: item.totalPrice.toString(),
      })),
      subtotalAmount: bill.subtotalAmount.toString(),
      discountAmount: bill.discountAmount.toString(),
      tipAmount: bill.tipAmount.toString(),
      totalAmount: bill.totalAmount.toString(),
      remainingAmount: bill.remainingAmount.toString(),
      payments: bill.payments.map((payment) => ({
        method: paymentCategory(payment.method),
        amount: payment.amount.toString(),
      })),
      documents: bill.taxDocuments.map((doc) => ({
        id: doc.id,
        type: doc.type,
        folio: doc.folio,
        status: doc.status,
        hasPdf:
          doc.status === TaxDocumentStatus.ISSUED && Boolean(doc.providerDocId),
      })),
    };
  }

  async getPdf(
    qrToken: string,
    billId: string,
    documentId: string,
  ): Promise<{ data: Buffer; fileName: string }> {
    await this.findPaidBill(qrToken, billId);

    const doc = await this.prisma.taxDocument.findFirst({
      where: {
        id: documentId,
        billId,
        status: TaxDocumentStatus.ISSUED,
        providerDocId: { not: null },
      },
    });

    if (!doc) {
      throw new NotFoundException({
        message: 'El documento no esta disponible para esta cuenta.',
        code: 'TAX_DOCUMENT_NOT_FOUND',
      });
    }

    return this.documents.downloadIssuedPdf(doc);
  }

  private async findPaidBill(qrToken: string, billId: string) {
    const table = await this.prisma.table.findUnique({
      where: { qrToken },
      select: { id: true, isVirtual: true },
    });

    if (!table || table.isVirtual) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const bill = await this.prisma.bill.findFirst({
      where: {
        id: billId,
        tableSession: { tableId: table.id },
        payments: { some: { status: PaymentStatus.PAID } },
      },
      select: {
        id: true,
        status: true,
        number: true,
        subtotalAmount: true,
        discountAmount: true,
        tipAmount: true,
        totalAmount: true,
        remainingAmount: true,
        branch: {
          select: {
            name: true,
            restaurant: {
              select: { name: true, taxId: true, country: true },
            },
          },
        },
        billItems: {
          where: { status: BillItemStatus.OPEN },
          orderBy: { createdAt: 'asc' },
          select: { description: true, quantity: true, totalPrice: true },
        },
        payments: {
          where: { status: PaymentStatus.PAID },
          orderBy: { paidAt: 'asc' },
          select: { amount: true, method: true, paidAt: true },
        },
        taxDocuments: {
          where: { status: { in: RECEIPT_DOCUMENT_STATUSES } },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            type: true,
            folio: true,
            status: true,
            providerDocId: true,
          },
        },
      },
    });

    if (!bill) {
      throw new NotFoundException({
        message: 'El comprobante aun no esta disponible.',
        code: 'QR_RECEIPT_NOT_FOUND',
      });
    }

    return bill;
  }
}
