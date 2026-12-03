import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';

const DAY_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_EVENT_RETENTION_DAYS = 90;
export const WEBHOOK_EVENT_FAILED_RETENTION_DAYS = 180;
const BATCH_SIZE = 1000;
const MAX_BATCHES_PER_RUN = 50;

@Injectable()
export class PurgePaymentWebhookEventsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(now: Date = new Date()): Promise<number> {
    const processedCutoff = new Date(
      now.getTime() - WEBHOOK_EVENT_RETENTION_DAYS * DAY_MS,
    );
    const anyCutoff = new Date(
      now.getTime() - WEBHOOK_EVENT_FAILED_RETENTION_DAYS * DAY_MS,
    );
    let deleted = 0;

    for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
      const rows = await this.prisma.paymentWebhookEvent.findMany({
        where: {
          OR: [
            {
              createdAt: { lt: processedCutoff },
              processedAt: { not: null },
              processError: null,
            },
            { createdAt: { lt: anyCutoff } },
          ],
        },
        select: { id: true },
        take: BATCH_SIZE,
      });

      if (rows.length === 0) {
        break;
      }

      const result = await this.prisma.paymentWebhookEvent.deleteMany({
        where: { id: { in: rows.map((row) => row.id) } },
      });
      deleted += result.count;

      if (rows.length < BATCH_SIZE) {
        break;
      }
    }

    return deleted;
  }
}
