import { ConflictException } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';
import { computeBillTotals } from '../domain/tax-policy';
import type { BillContext } from './lock-bill-context';

export type MergeBillsInput = {
  source: BillContext;
  target: BillContext;
  targetSessionId: string;
  actorStaffUserId: string | null;
  closeReason: string;
  now: Date;
};

export type MergeBillsResult = {
  mergedOrderCount: number;
  mergedItemCount: number;
  mergedAmount: Prisma.Decimal;
  newTotal: Prisma.Decimal;
  newRemaining: Prisma.Decimal;
  newStatus: BillStatus;
};

export function deriveBillStatus(
  paid: Prisma.Decimal,
  remaining: Prisma.Decimal,
): BillStatus {
  if (paid.lte(0)) {
    return BillStatus.OPEN;
  }

  return remaining.lte(0) ? BillStatus.PAID : BillStatus.PARTIALLY_PAID;
}

export async function mergeBillInto(
  tx: Prisma.TransactionClient,
  input: MergeBillsInput,
): Promise<MergeBillsResult> {
  const { source, target } = input;
  const bills = await tx.bill.findMany({
    where: { id: { in: [source.id, target.id] } },
    select: { id: true, subtotalAmount: true, discountAmount: true },
  });
  const sourceBill = bills.find((bill) => bill.id === source.id);
  const targetBill = bills.find((bill) => bill.id === target.id);

  if (!sourceBill || !targetBill) {
    throw new ConflictException({
      message: 'Una de las mesas no tiene cuenta.',
      code: 'MERGE_SESSION_WITHOUT_BILL',
    });
  }

  if (
    !sourceBill.discountAmount.isZero() ||
    !targetBill.discountAmount.isZero()
  ) {
    throw new ConflictException({
      message:
        'Una de las cuentas tiene un descuento activo. Anúlalo antes de unirlas.',
      code: 'MERGE_BILL_HAS_DISCOUNT',
    });
  }

  const { count: mergedOrderCount } = await tx.order.updateMany({
    where: { billId: source.id },
    data: { billId: target.id, tableSessionId: input.targetSessionId },
  });
  const { count: mergedItemCount } = await tx.billItem.updateMany({
    where: { billId: source.id },
    data: { billId: target.id },
  });

  await tx.paymentAttempt.updateMany({
    where: { billId: source.id },
    data: { billId: target.id },
  });
  await tx.payment.updateMany({
    where: { billId: source.id },
    data: { billId: target.id },
  });

  const mergedAmount = sourceBill.subtotalAmount;
  const subtotalAmount = targetBill.subtotalAmount.add(mergedAmount);
  const { taxAmount, totalAmount } = computeBillTotals(
    subtotalAmount,
    target.tipAmount,
    new Prisma.Decimal(0),
  );
  const paidAmount = target.totalAmount.sub(target.remainingAmount);
  const remainingAmount = totalAmount.sub(paidAmount);
  const status = deriveBillStatus(paidAmount, remainingAmount);

  await tx.bill.update({
    where: { id: target.id },
    data: { subtotalAmount, taxAmount, totalAmount, remainingAmount, status },
  });
  await tx.bill.update({
    where: { id: source.id },
    data: {
      status: BillStatus.VOID,
      subtotalAmount: 0,
      taxAmount: 0,
      totalAmount: 0,
      remainingAmount: 0,
      discountAmount: 0,
      closeReason: input.closeReason,
      closedAt: input.now,
      resolvedByStaffUserId: input.actorStaffUserId,
    },
  });

  return {
    mergedOrderCount,
    mergedItemCount,
    mergedAmount,
    newTotal: totalAmount,
    newRemaining: remainingAmount,
    newStatus: status,
  };
}
