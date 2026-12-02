import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { EMPTY_FILTERS } from '../application/report-types';
import { DailyZPrismaRepository } from './daily-z.prisma.repository';

describe('DailyZPrismaRepository', () => {
  const queryRawMock = jest.fn();
  const repository = new DailyZPrismaRepository({
    $queryRaw: queryRawMock,
  } as unknown as PrismaService);
  const filter = {
    ...EMPTY_FILTERS,
    branchId: '11111111-1111-4111-8111-111111111111',
    start: new Date('2026-07-14T04:00:00.000Z'),
    end: new Date('2026-07-15T04:00:00.000Z'),
    timeZone: 'America/Santiago',
    cashierId: null,
    methods: [],
  };

  beforeEach(() => {
    queryRawMock.mockReset();
  });

  describe('findDocumentRange', () => {
    it('counts and numbers only PAID bills and totals the collections of the other ones apart', async () => {
      queryRawMock.mockResolvedValue([
        {
          first_number: 10,
          last_number: 12,
          bills: 3,
          partial_bills: 2,
          partial_amount: '7000',
        },
      ]);

      await expect(repository.findDocumentRange(filter)).resolves.toEqual({
        first_number: 10,
        last_number: 12,
        bills: 3,
        partial_bills: 2,
        partial_amount: '7000',
      });

      const flat = (queryRawMock.mock.calls[0][0] as Prisma.Sql).sql.replace(
        /\s+/g,
        ' ',
      );

      expect(flat).toContain(
        "MIN(e.bill_number) FILTER (WHERE e.bill_status = 'PAID')",
      );
      expect(flat).toContain(
        "MAX(e.bill_number) FILTER (WHERE e.bill_status = 'PAID')",
      );
      expect(flat).toContain(
        "COUNT(*) FILTER (WHERE e.bill_status = 'PAID')::int AS bills",
      );
      expect(flat).toContain(
        "SUM(e.total) FILTER (WHERE e.bill_status <> 'PAID')",
      );
    });

    it('returns an empty range when nothing was collected', async () => {
      queryRawMock.mockResolvedValue([]);

      await expect(repository.findDocumentRange(filter)).resolves.toEqual({
        first_number: null,
        last_number: null,
        bills: 0,
        partial_bills: 0,
        partial_amount: 0,
      });
    });
  });

  describe('findDiscountTotals', () => {
    it('reads the totals, the reasons and the approvers in one round trip over one evaluation of the eligible bills', async () => {
      queryRawMock.mockResolvedValue([
        {
          amount: '1500',
          count: 2,
          byReason: [{ reasonCode: 'COURTESY', count: 2, amount: '1500' }],
          byApprover: [
            { staffUserId: 's1', name: 'Ana Admin', count: 2, amount: '1500' },
          ],
        },
      ]);

      const result = await repository.findDiscountTotals(filter);
      const flat = (queryRawMock.mock.calls[0][0] as Prisma.Sql).sql.replace(
        /\s+/g,
        ' ',
      );

      expect(queryRawMock).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        amount: '1500',
        count: 2,
        byReason: [{ reasonCode: 'COURTESY', count: 2, amount: '1500' }],
        byApprover: [
          { staffUserId: 's1', name: 'Ana Admin', count: 2, amount: '1500' },
        ],
      });
      expect(flat).toContain('WITH dbills AS MATERIALIZED');
      expect(flat.split('FROM payments lp').length - 1).toBe(1);
      expect(flat).toContain('d.voided_at IS NULL');
      expect(flat).toContain("'[]'::json");
    });

    it('returns zeros and empty lists without discounts', async () => {
      queryRawMock.mockResolvedValue([]);

      await expect(repository.findDiscountTotals(filter)).resolves.toEqual({
        amount: 0,
        count: 0,
        byReason: [],
        byApprover: [],
      });
    });
  });
});
