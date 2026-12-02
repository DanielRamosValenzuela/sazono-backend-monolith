import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import { SOLD_ORDER_STATUSES } from '../../../reports/application/report-types';
import { BranchAnalyticsPrismaRepository } from './branch-analytics.prisma.repository';

describe('BranchAnalyticsPrismaRepository.findTopItemsInRange', () => {
  const queryRaw = jest.fn();
  const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
  const repository = new BranchAnalyticsPrismaRepository(prisma);
  const since = new Date('2026-11-01T03:00:00.000Z');
  const until = new Date('2026-12-01T02:59:59.999Z');

  beforeEach(() => {
    jest.clearAllMocks();
    queryRaw.mockResolvedValue([]);
  });

  it('counts only sold order statuses of bills that received a payment, net of discounts', async () => {
    await repository.findTopItemsInRange('branch-1', since, until);

    const query = (queryRaw.mock.calls[0] as [Prisma.Sql])[0];
    const sql = query.sql.replace(/\s+/g, ' ');

    expect(sql).toContain("oi.status <> 'CANCELLED'");
    expect(sql).toContain('o.status::text IN (');
    expect(sql).toContain("p.bill_id = o.bill_id AND p.status = 'PAID'");
    expect(sql).toContain('COALESCE(bi.discount_amount, 0)');
    expect(query.values).toEqual(
      expect.arrayContaining([...SOLD_ORDER_STATUSES, since, until]),
    );
    expect(query.values).not.toContain('AWAITING_PAYMENT');
  });
});
