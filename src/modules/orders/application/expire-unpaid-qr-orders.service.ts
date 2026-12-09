import { Injectable } from '@nestjs/common';
import { OrderSource } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  QR_ORDER_CANCEL_SELECT,
  QR_ORDER_EXPIRED_REASON,
  UNPAID_QR_ORDER_STATUSES,
  cancelUnpaidQrOrder,
  recordQrOrderCancelled,
} from './cancel-unpaid-qr-order';

export const QR_UNPAID_ORDER_MAX_AGE_MINUTES = 30;
export const QR_UNPAID_SWEEP_INTERVAL_MS = 5 * 60_000;
const SWEEP_BATCH_SIZE = 50;

@Injectable()
export class ExpireUnpaidQrOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async execute(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(
      now.getTime() - QR_UNPAID_ORDER_MAX_AGE_MINUTES * 60_000,
    );

    const stale = await this.prisma.order.findMany({
      where: {
        source: OrderSource.QR,
        status: { in: UNPAID_QR_ORDER_STATUSES },
        updatedAt: { lt: cutoff },
      },
      select: QR_ORDER_CANCEL_SELECT,
      orderBy: { updatedAt: 'asc' },
      take: SWEEP_BATCH_SIZE,
    });

    let expired = 0;

    for (const order of stale) {
      const result = await this.prisma.$transaction(async (tx) => {
        const outcome = await cancelUnpaidQrOrder(
          tx,
          order,
          QR_ORDER_EXPIRED_REASON,
          now,
        );

        if (outcome === 'CANCELLED') {
          await recordQrOrderCancelled(this.auditService, tx, order, 'EXPIRY');
        }

        return outcome;
      });

      if (result === 'CANCELLED') {
        expired += 1;
      }
    }

    return expired;
  }
}
