import { Prisma, RefundStatus } from '@prisma/client';
import {
  addDaysToDateKey,
  businessDateKey,
  zonedInstantAt,
} from '../../../common/time/restaurant-time';

export function refundBusinessDayWindow(
  now: Date,
  timeZone: string,
  startHour: number,
): { start: Date; end: Date } {
  const todayKey = businessDateKey(now, timeZone, startHour);

  return {
    start: zonedInstantAt(todayKey, startHour, timeZone),
    end: zonedInstantAt(addDaysToDateKey(todayKey, 1), startHour, timeZone),
  };
}

export function effectiveCashierRefundLimit(
  isAdmin: boolean,
  configured: Prisma.Decimal | null | undefined,
): Prisma.Decimal | null {
  if (isAdmin) {
    return null;
  }

  return configured ?? new Prisma.Decimal(0);
}

export async function cashierRefundDayTotal(
  client: Pick<Prisma.TransactionClient, 'refund'>,
  staffUserId: string,
  branchId: string,
  window: { start: Date; end: Date },
): Promise<Prisma.Decimal> {
  const result = await client.refund.aggregate({
    _sum: { amount: true },
    where: {
      branchId,
      status: RefundStatus.SUCCEEDED,
      requestedByStaffUserId: staffUserId,
      approvedByStaffUserId: null,
      completedAt: { gte: window.start, lt: window.end },
    },
  });

  return result._sum.amount ?? new Prisma.Decimal(0);
}
