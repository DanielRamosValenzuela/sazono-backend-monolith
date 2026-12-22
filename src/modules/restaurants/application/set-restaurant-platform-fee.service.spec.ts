import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { AuditService } from '../../../common/audit/audit.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { periodMonthDate } from '../../platform-billing/domain/fee-rate';
import { SetRestaurantPlatformFeeService } from './set-restaurant-platform-fee.service';

describe('SetRestaurantPlatformFeeService', () => {
  const findUnique = jest.fn();
  const upsert = jest.fn();
  const record = jest.fn();
  const tx = {
    $queryRaw: jest.fn(),
    restaurant: { findUnique },
    platformFeeRate: { upsert },
  };
  const service = new SetRestaurantPlatformFeeService(
    {
      $transaction: (callback: (client: unknown) => unknown) => callback(tx),
    } as unknown as PrismaService,
    { record } as unknown as AuditService,
  );
  const run = (feeBps: number, effectiveMonth = '2027-01') =>
    service.execute(
      'r1',
      { feeBps, reason: 'Acuerdo', effectiveMonth },
      'admin-1',
    );

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-22T12:00:00.000Z'));
    findUnique.mockResolvedValue({ platformFeeBps: 100, feeRates: [] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('schedules the new rate from next month and audits it', async () => {
    await expect(run(150)).resolves.toEqual({
      platformFeeBps: 100,
      platformFeeNextMonth: '2027-01',
      platformFeeScheduledBps: 150,
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: {
          restaurantId: 'r1',
          effectiveMonth: periodMonthDate('2027-01'),
          feeBps: 150,
          reason: 'Acuerdo',
          createdByPlatformAdminId: 'admin-1',
        },
      }),
    );
    expect((record.mock.calls[0] as unknown[])[1]).toMatchObject({
      before: { platformFee: '1%' },
      after: { platformFee: '1.5%', platformFeeFrom: '2027-01' },
    });
  });

  it('cancels a scheduled change by going back to the current rate', async () => {
    findUnique.mockResolvedValue({
      platformFeeBps: 100,
      feeRates: [{ effectiveMonth: periodMonthDate('2027-01'), feeBps: 150 }],
    });

    await expect(run(100)).resolves.toMatchObject({
      platformFeeScheduledBps: null,
    });
    expect(upsert).toHaveBeenCalled();
  });

  it('rejects a rate that changes nothing', async () => {
    await expect(run(100)).rejects.toBeInstanceOf(BadRequestException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('refuses to apply a change confirmed for another month', async () => {
    await expect(run(150, '2026-12')).rejects.toBeInstanceOf(ConflictException);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('reports a missing restaurant', async () => {
    findUnique.mockResolvedValue(null);

    await expect(run(150)).rejects.toBeInstanceOf(NotFoundException);
  });
});
