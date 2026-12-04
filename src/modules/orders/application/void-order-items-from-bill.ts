import { ConflictException } from '@nestjs/common';
import {
  type BillDiscount,
  BillItemStatus,
  BillStatus,
  Prisma,
} from '@prisma/client';
import type { BillContext } from '../../billing/application/lock-bill-context';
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

export type BillLineRow = {
  id: string;
  orderItemId: string | null;
  status: BillItemStatus;
  quantity: number;
  refundedQuantity: number;
  totalPrice: Prisma.Decimal;
  discountAmount: Prisma.Decimal;
};

export type VoidPreloaded = { bill?: BillContext; lines?: BillLineRow[] };

type VoidableBill = Pick<
  BillContext,
  'id' | 'status' | 'tipAmount' | 'totalAmount' | 'remainingAmount'
> & { hasActiveSplit?: boolean };

export function readBillLines(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<BillLineRow[]> {
  return tx.billItem.findMany({
    where: { billId },
    select: {
      id: true,
      orderItemId: true,
      status: true,
      quantity: true,
      refundedQuantity: true,
      totalPrice: true,
      discountAmount: true,
    },
  });
}

async function readVoidableBill(
  tx: Prisma.TransactionClient,
  billId: string,
  preloaded: BillContext | undefined,
): Promise<{ bill: VoidableBill; active: BillDiscount[] }> {
  if (preloaded) {
    return {
      bill: preloaded,
      active: preloaded.hasActiveDiscounts
        ? await tx.billDiscount.findMany({
            where: { billId, voidedAt: null },
            orderBy: { createdAt: 'asc' },
          })
        : [],
    };
  }

  const { discounts, ...bill } = await tx.bill.findUniqueOrThrow({
    relationLoadStrategy: 'join',
    where: { id: billId },
    include: {
      discounts: { where: { voidedAt: null }, orderBy: { createdAt: 'asc' } },
    },
  });

  return { bill, active: discounts };
}

export async function voidOrderItemsFromBill(
  tx: Prisma.TransactionClient,
  billId: string,
  orderItemIds: string[],
  preloaded: VoidPreloaded = {},
): Promise<{ before: BillTotalsSnapshot; after: BillTotalsSnapshot }> {
  const lines = preloaded.lines ?? (await readBillLines(tx, billId));
  const targetIds = new Set(orderItemIds);
  const isTarget = (line: BillLineRow) =>
    line.orderItemId !== null && targetIds.has(line.orderItemId);

  if (lines.some((line) => isTarget(line) && line.refundedQuantity > 0)) {
    throw new ConflictException({
      message: 'La orden tiene productos reembolsados y no se puede anular.',
      code: 'ORDER_HAS_REFUNDED_ITEMS',
    });
  }

  const voidedIds = new Set(
    lines
      .filter((line) => isTarget(line) && line.status === BillItemStatus.OPEN)
      .map((line) => line.id),
  );

  if (voidedIds.size > 0) {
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
  }

  const { bill, active } = await readVoidableBill(tx, billId, preloaded.bill);
  const linesAfter = lines.map((line) =>
    voidedIds.has(line.id) ? { ...line, status: BillItemStatus.VOID } : line,
  );
  const subtotalAmount = linesAfter
    .filter((line) => line.status === BillItemStatus.OPEN)
    .reduce((total, line) => total.add(line.totalPrice), new Prisma.Decimal(0));
  const discountAmount = await refreshBillDiscounts(tx, bill.id, {
    preloaded: { active, items: linesAfter },
  });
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

  if (bill.hasActiveSplit !== false) {
    await reconcileBillSplit(tx, bill.id);
  }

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
