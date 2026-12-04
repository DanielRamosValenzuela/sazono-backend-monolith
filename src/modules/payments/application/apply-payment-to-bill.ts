import { ConflictException, Logger } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';
import {
  type LockedBill,
  lockAndReadBill,
} from '../../billing/application/lock-bill';
import { computeBillTotals } from '../../billing/domain/tax-policy';
import {
  billNotPayableException,
  isResolvedBillStatus,
} from './bill-not-payable';
import { settleBillIfFullyPaid } from './settle-bill-if-fully-paid';

export const PAYMENT_ON_RESOLVED_BILL_ACTION = 'PAYMENT_ON_RESOLVED_BILL';

const logger = new Logger('ApplyPaymentToBill');

export type BillAfterPayment = {
  billId: string;
  status: BillStatus;
  subtotalAmount: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
  tipAmount: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  remainingAmount: Prisma.Decimal;
};
export async function applyPaymentToBill(
  tx: Prisma.TransactionClient,
  billId: string,
  paidAmount: Prisma.Decimal,
  tipDelta: Prisma.Decimal,
  lockedBill?: LockedBill,
  options?: { allowResolvedBill?: boolean },
): Promise<BillAfterPayment> {
  const bill = lockedBill ?? (await lockAndReadBill(tx, billId));
  const resolved = isResolvedBillStatus(bill.status);

  if (resolved && !options?.allowResolvedBill) {
    throw billNotPayableException(
      'La cuenta ya no admite pagos: fue abandonada o anulada.',
    );
  }

  const tipAmount = bill.tipAmount.add(tipDelta);
  const { taxAmount, totalAmount } = computeBillTotals(
    bill.subtotalAmount,
    tipAmount,
    bill.discountAmount,
  );

  const alreadyPaid = bill.totalAmount.sub(bill.remainingAmount);
  const remainingAmount = totalAmount.sub(alreadyPaid).sub(paidAmount);

  if (resolved) {
    const floored = Prisma.Decimal.max(remainingAmount, 0);
    const ids = await tx.bill.update({
      where: { id: bill.id },
      data: { tipAmount, taxAmount, totalAmount, remainingAmount: floored },
      select: { branchId: true, branch: { select: { restaurantId: true } } },
    });

    await tx.auditLog.create({
      data: {
        restaurantId: ids.branch.restaurantId,
        branchId: ids.branchId,
        action: PAYMENT_ON_RESOLVED_BILL_ACTION,
        entityType: 'Bill',
        entityId: bill.id,
        before: {
          status: bill.status,
          remainingAmount: bill.remainingAmount.toString(),
        },
        after: {
          status: bill.status,
          remainingAmount: floored.toString(),
          paidAmount: paidAmount.toString(),
          tipDelta: tipDelta.toString(),
        },
      },
    });
    logger.warn(
      `Pago de ${paidAmount.toString()} registrado sobre la cuenta ${bill.id} en estado ${bill.status}.`,
    );

    return {
      billId: bill.id,
      status: bill.status,
      subtotalAmount: bill.subtotalAmount,
      discountAmount: bill.discountAmount,
      tipAmount,
      totalAmount,
      remainingAmount: floored,
    };
  }

  if (remainingAmount.lt(0)) {
    throw new ConflictException({
      message: 'El monto pagado supera el saldo pendiente de la cuenta.',
      code: 'PAYMENT_EXCEEDS_REMAINING',
      remainingAmount: bill.remainingAmount.toString(),
    });
  }

  const status = remainingAmount.lte(0)
    ? BillStatus.PAID
    : BillStatus.PARTIALLY_PAID;

  await tx.bill.update({
    where: {
      id: bill.id,
    },
    data: {
      tipAmount,
      taxAmount,
      totalAmount,
      remainingAmount,
      status,
    },
  });

  if (remainingAmount.lte(0)) {
    await settleBillIfFullyPaid(tx, bill);
  }

  return {
    billId: bill.id,
    status,
    subtotalAmount: bill.subtotalAmount,
    discountAmount: bill.discountAmount,
    tipAmount,
    totalAmount,
    remainingAmount,
  };
}
