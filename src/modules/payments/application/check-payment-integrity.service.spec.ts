import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CheckPaymentIntegrityService } from './check-payment-integrity.service';

describe('CheckPaymentIntegrityService', () => {
  const queryRawMock = jest.fn();
  const prisma = {
    $queryRaw: queryRawMock,
  } as unknown as PrismaService;

  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const service = new CheckPaymentIntegrityService(prisma, branchAccessService);
  const authUser = {} as JwtPayload;
  const now = new Date('2026-12-03T12:00:00.000Z');

  const statementAt = (index: number) =>
    queryRawMock.mock.calls[index][0] as Prisma.Sql;

  beforeEach(() => {
    jest.clearAllMocks();
    getStaffContextMock.mockResolvedValue({
      restaurantId: 'rest-1',
      adminBranchIds: new Set(['branch-1']),
    });
  });

  it('reports ok with a zero count for every check when nothing drifted', async () => {
    queryRawMock.mockResolvedValue([]);

    const report = await service.execute({ windowDays: 30, now });

    expect(report).toEqual({
      checkedAt: '2026-12-03T12:00:00.000Z',
      windowDays: 30,
      ok: true,
      findings: [
        { code: 'BILL_REMAINING_MISMATCH', count: 0, sampleIds: [] },
        { code: 'PAYMENT_REFUND_EXCEEDS_AMOUNT', count: 0, sampleIds: [] },
        {
          code: 'APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT',
          count: 0,
          sampleIds: [],
        },
        { code: 'STALE_PENDING_MANUAL_ATTEMPT', count: 0, sampleIds: [] },
      ],
    });
    expect(queryRawMock).toHaveBeenCalledTimes(4);
  });

  it('returns the total and the sample ids of each violated invariant and flags the report', async () => {
    queryRawMock
      .mockResolvedValueOnce([
        { id: 'bill-1', total: 2 },
        { id: 'bill-2', total: 2 },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'charge-1', total: 1 }])
      .mockResolvedValueOnce([]);

    const report = await service.execute({ windowDays: 2, now });

    expect(report.ok).toBe(false);
    expect(report.findings).toEqual([
      {
        code: 'BILL_REMAINING_MISMATCH',
        count: 2,
        sampleIds: ['bill-1', 'bill-2'],
      },
      { code: 'PAYMENT_REFUND_EXCEEDS_AMOUNT', count: 0, sampleIds: [] },
      {
        code: 'APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT',
        count: 1,
        sampleIds: ['charge-1'],
      },
      { code: 'STALE_PENDING_MANUAL_ATTEMPT', count: 0, sampleIds: [] },
    ]);
  });

  it('limits every query to the window and gives in-flight rows a grace period', async () => {
    queryRawMock.mockResolvedValue([]);

    await service.execute({ windowDays: 2, now });

    const since = new Date('2026-12-01T12:00:00.000Z');
    expect(statementAt(0).values).toContainEqual(since);
    expect(statementAt(1).values).toContainEqual(since);
    expect(statementAt(2).values).toContainEqual(since);
    expect(statementAt(2).values).toContainEqual(
      new Date('2026-12-03T11:55:00.000Z'),
    );
    expect(statementAt(3).values).toContainEqual(since);
    expect(statementAt(3).values).toContainEqual(
      new Date('2026-12-03T11:45:00.000Z'),
    );
  });

  it('scopes every query to one restaurant when asked, and to none for the scheduled global run', async () => {
    queryRawMock.mockResolvedValue([]);

    await service.execute({ windowDays: 30, restaurantId: 'rest-1', now });

    for (let index = 0; index < 4; index += 1) {
      expect(statementAt(index).values).toContain('rest-1');
      expect(statementAt(index).sql).toContain('br.restaurant_id');
    }

    queryRawMock.mockClear();
    await service.execute({ windowDays: 30, now });

    for (let index = 0; index < 4; index += 1) {
      expect(statementAt(index).sql).not.toContain('br.restaurant_id');
    }
  });

  describe('executeForStaff', () => {
    it('lets an ADMIN read the report of their own restaurant, defaulting to 30 days', async () => {
      queryRawMock.mockResolvedValue([]);

      const report = await service.executeForStaff(authUser);

      expect(report.windowDays).toBe(30);
      expect(statementAt(0).values).toContain('rest-1');
    });

    it('honors the requested window', async () => {
      queryRawMock.mockResolvedValue([]);

      const report = await service.executeForStaff(authUser, 7);

      expect(report.windowDays).toBe(7);
    });

    it('refuses staff without an ADMIN role before touching the database', async () => {
      getStaffContextMock.mockResolvedValue({
        restaurantId: 'rest-1',
        adminBranchIds: new Set(),
      });

      await expect(service.executeForStaff(authUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(queryRawMock).not.toHaveBeenCalled();
    });
  });
});
