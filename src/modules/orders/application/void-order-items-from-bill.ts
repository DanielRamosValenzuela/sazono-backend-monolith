import { ConflictException } from '@nestjs/common';
import { BillItemStatus, BillStatus, Prisma } from '@prisma/client';
import { refreshBillDiscounts } from '../../billing/application/refresh-bill-discounts';
import { computeBillTotals } from '../../billing/domain/tax-policy';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';

export const REFUND_REQUIRED_CODE = 'REFUND_REQUIRED';

export const refundRequiredBody = (billId: string) => ({
  message:
    'Esta orden ya está pagada y no se puede anular desde aquí. Un administrador o cajero debe reembolsar el pago desde el detalle de la cuenta (Reportes, Pagos); después de reembolsar toda la orden puedes anularla para que cocina deje de prepararla.',
  code: REFUND_REQUIRED_CODE,
  billId,
});

export type BillTotalsSnapshot = {
  totalAmount: string;
  remainingAmount: string;
};

export async function voidOrderItemsFromBill(
  tx: Prisma.TransactionClient,
  billId: string,
  orderItemIds: string[],
): Promise<{ before: BillTotalsSnapshot; after: BillTotalsSnapshot }> {
  const refundedLines = await tx.billItem.count({
    where: {
      billId,
      orderItemId: { in: orderItemIds },
      refundedQuantity: { gt: 0 },
    },
  });

  if (refundedLines > 0) {
    throw new ConflictException({
      message: 'La orden tiene productos reembolsados y no se puede anular.',
      code: 'ORDER_HAS_REFUNDED_ITEMS',
    });
  }

  await tx.billItem.updateMany({
    where: {
      billId,
      orderItemId: {
        in: orderItemIds,
      },
      status: BillItemStatus.OPEN,
    },
    data: {
      status: BillItemStatus.VOID,
    },
  });

  const bill = await tx.bill.findUniqueOrThrow({
    where: {
      id: billId,
    },
  });

  const openBillItems = await tx.billItem.findMany({
    where: {
      billId,
      status: BillItemStatus.OPEN,
    },
    select: {
      totalPrice: true,
    },
  });

  const subtotalAmount = openBillItems.reduce(
    (total, item) => total.add(item.totalPrice),
    new Prisma.Decimal(0),
  );
  const discountAmount = await refreshBillDiscounts(tx, bill.id);
  const { taxAmount, totalAmount } = computeBillTotals(
    subtotalAmount,
    bill.tipAmount,
    discountAmount,
  );
  const paidAmount = bill.totalAmount.sub(bill.remainingAmount);
  const remainingAmount = totalAmount.sub(paidAmount);

  if (remainingAmount.lt(0)) {
    throw new ConflictException(refundRequiredBody(billId));
  }

  const keepsStatus =
    bill.status === BillStatus.ABANDONED || bill.status === BillStatus.VOID;
  const status = keepsStatus
    ? bill.status
    : paidAmount.lte(0)
      ? BillStatus.OPEN
      : remainingAmount.lte(0)
        ? BillStatus.PAID
        : BillStatus.PARTIALLY_PAID;

  await tx.bill.update({
    where: {
      id: bill.id,
    },
    data: {
      subtotalAmount,
      discountAmount,
      taxAmount,
      totalAmount,
      remainingAmount,
      status,
    },
  });

  await reconcileBillSplit(tx, bill.id);

  return {
    before: {
      totalAmount: bill.totalAmount.toString(),
      remainingAmount: bill.remainingAmount.toString(),
    },
    after: {
      totalAmount: totalAmount.toString(),
      remainingAmount: remainingAmount.toString(),
    },
  };
}
