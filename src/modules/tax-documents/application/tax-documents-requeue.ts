import {
  TaxDocumentStatus,
  type Prisma,
  type TaxProviderEnvironment,
} from '@prisma/client';
import { DEDUPE_SAFE_WINDOW_MS } from '../domain/retry-policy';

export type RequeueResult = { requeued: number; needsReissue: number };

export async function requeueStuckTaxDocuments(
  client: Pick<Prisma.TransactionClient, 'taxDocument'>,
  scope: { restaurantId: string; environment?: TaxProviderEnvironment },
  now: Date,
): Promise<RequeueResult> {
  const stuck: Prisma.TaxDocumentWhereInput = {
    restaurantId: scope.restaurantId,
    status: TaxDocumentStatus.PENDING,
    nextAttemptAt: null,
    ...(scope.environment
      ? {
          requestSnapshot: {
            path: ['environment'],
            equals: scope.environment,
          },
        }
      : {}),
  };
  const safeSince = new Date(now.getTime() - DEDUPE_SAFE_WINDOW_MS);
  const requeued = await client.taxDocument.updateMany({
    where: {
      ...stuck,
      OR: [{ providerDocId: { not: null } }, { createdAt: { gt: safeSince } }],
    },
    data: { attempts: 0, nextAttemptAt: now, lastError: null },
  });
  const needsReissue = await client.taxDocument.count({ where: stuck });

  return { requeued: requeued.count, needsReissue };
}
