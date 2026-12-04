import { Injectable, Logger } from '@nestjs/common';
import {
  BillStatus,
  OrderStatus,
  TableSessionStatus,
  type Prisma,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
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
  branchId: string;
  branch: { restaurantId: string };
  bill: { id: string } | null;
};

@Injectable()
export class AbandonStaleCounterSessionsService {
  private readonly logger = new Logger(AbandonStaleCounterSessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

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
      select: {
        id: true,
        branchId: true,
        branch: { select: { restaurantId: true } },
        bill: { select: { id: true } },
      },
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

    const nextStatus = paidAndFinished
      ? TableSessionStatus.CLOSED
      : TableSessionStatus.ABANDONED;
    const { count } = await tx.tableSession.updateMany({
      where: { id: session.id, status: { in: ACTIVE_TABLE_SESSION_STATUSES } },
      data: {
        status: nextStatus,
        closeReason,
        closedAt: now,
      },
    });

    if (count > 0) {
      await this.auditService.record(tx, {
        restaurantId: session.branch.restaurantId,
        branchId: session.branchId,
        actorStaffUserId: null,
        actorRole: null,
        action: paidAndFinished
          ? 'TABLE_SESSION_CLOSED'
          : 'TABLE_SESSION_ABANDONED',
        entityType: 'TableSession',
        entityId: session.id,
        before: {
          status: current.status,
          billId: session.bill?.id ?? null,
          billStatus: current.bill?.status ?? null,
          isCounter: true,
        },
        after: { status: nextStatus, automatic: true },
        reason: closeReason,
      });
    }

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
