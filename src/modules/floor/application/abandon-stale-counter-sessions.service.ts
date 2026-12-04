import { Injectable, Logger } from '@nestjs/common';
import {
  BillStatus,
  OrderStatus,
  TableSessionStatus,
  type Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBillContext } from '../../billing/application/lock-bill-context';
import {
  COUNTER_STALE_AUTO_ABANDON_REASON,
  COUNTER_STALE_AUTO_CLOSE_REASON,
  COUNTER_STALE_MAX_AGE_HOURS,
} from '../domain/counter-table';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import {
  findLiveSessionOrders,
  settleLiveSessionOrders,
} from './settle-session-orders';

type StaleSession = {
  id: string;
  bill: { id: string } | null;
};

@Injectable()
export class AbandonStaleCounterSessionsService {
  private readonly logger = new Logger(AbandonStaleCounterSessionsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async execute(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - COUNTER_STALE_MAX_AGE_HOURS * 3_600_000,
    );

    const stale = await this.prisma.tableSession.findMany({
      where: {
        isCounter: true,
        status: { in: ACTIVE_TABLE_SESSION_STATUSES },
        openedAt: { lt: cutoff },
        orders: {
          none: {
            status: { notIn: [OrderStatus.CANCELLED, OrderStatus.DELIVERED] },
            updatedAt: { gte: cutoff },
          },
        },
      },
      select: { id: true, bill: { select: { id: true } } },
    });

    let swept = 0;

    for (const session of stale) {
      try {
        await this.prisma.$transaction((tx) =>
          this.sweepSession(tx, session, now),
        );
        swept += 1;
      } catch (error) {
        this.logger.warn(
          `No se pudo vencer la mesa virtual ${session.id}: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      }
    }

    return swept;
  }

  private async sweepSession(
    tx: Prisma.TransactionClient,
    session: StaleSession,
    now: Date,
  ): Promise<void> {
    const bill = session.bill
      ? await lockBillContext(tx, session.bill.id)
      : undefined;

    const current = await tx.tableSession.findUniqueOrThrow({
      where: { id: session.id },
      select: { status: true, bill: { select: { status: true } } },
    });

    if (!ACTIVE_TABLE_SESSION_STATUSES.includes(current.status)) {
      return;
    }

    const paidAndFinished =
      current.status === TableSessionStatus.PAYMENT_COMPLETED &&
      current.bill?.status === BillStatus.PAID;
    const closeReason = paidAndFinished
      ? COUNTER_STALE_AUTO_CLOSE_REASON
      : COUNTER_STALE_AUTO_ABANDON_REASON;

    await settleLiveSessionOrders(
      tx,
      await findLiveSessionOrders(tx, session.id),
      {
        cancelNotStarted: !paidAndFinished,
        reason: closeReason,
        actorStaffUserId: null,
        bill,
      },
    );

    await tx.tableSession.updateMany({
      where: { id: session.id, status: { in: ACTIVE_TABLE_SESSION_STATUSES } },
      data: {
        status: paidAndFinished
          ? TableSessionStatus.CLOSED
          : TableSessionStatus.ABANDONED,
        closeReason,
        closedAt: now,
      },
    });

    await tx.bill.updateMany({
      where: paidAndFinished
        ? {
            tableSessionId: session.id,
            status: BillStatus.PAID,
            closedAt: null,
          }
        : {
            tableSessionId: session.id,
            status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
          },
      data: paidAndFinished
        ? { closeReason, closedAt: now }
        : { status: BillStatus.ABANDONED, closeReason, closedAt: now },
    });
  }
}
