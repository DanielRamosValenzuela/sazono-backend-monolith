import 'reflect-metadata';
import { StreamableFile } from '@nestjs/common';
import { Readable } from 'node:stream';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { GetRestaurantStatusService } from '../../application/get-restaurant-status.service';
import type { GetRestaurantSummaryService } from '../../application/get-restaurant-summary.service';
import { RestaurantAnalyticsController } from './restaurant-analytics.controller';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('RestaurantAnalyticsController', () => {
  const summary = { execute: jest.fn(), executeCsv: jest.fn() };
  const status = { execute: jest.fn() };
  const controller = new RestaurantAnalyticsController(
    summary as unknown as GetRestaurantSummaryService,
    status as unknown as GetRestaurantStatusService,
  );
  const proto = RestaurantAnalyticsController.prototype;

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it.each([
    ['getSummary', 30],
    ['getStatus', 60],
  ] as const)(
    '%s is staff only, never cached and throttled',
    (method, limit) => {
      const handler = Object.getOwnPropertyDescriptor(proto, method)
        ?.value as object;

      expect(Reflect.getMetadata('__guards__', handler)).toEqual([
        JwtAuthGuard,
        ProfileTypeGuard,
      ]);
      expect(Reflect.getMetadata('required_profile_type', handler)).toBe(
        LoginProfileType.STAFF,
      );
      expect(Reflect.getMetadata('__headers__', handler)).toEqual([
        { name: 'Cache-Control', value: 'private, no-store' },
      ]);
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(
        limit,
      );
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
    },
  );

  it('returns JSON and parses branchIds into a list', async () => {
    summary.execute.mockResolvedValue({ branches: [] });

    await expect(
      controller.getSummary(authUser, {
        period: 'last7',
        branchIds: `${A.toUpperCase()},${A}`,
      }),
    ).resolves.toEqual({ branches: [] });
    expect(summary.execute).toHaveBeenCalledWith(authUser, {
      period: 'last7',
      branchIds: [A],
    });
  });

  it('returns a csv file with format=csv', async () => {
    summary.executeCsv.mockResolvedValue({
      filename: 'consolidado_a_b.csv',
      stream: Readable.from(['x']),
    });

    const result = await controller.getSummary(authUser, {
      format: 'csv',
      locale: 'en',
    });

    expect(result).toBeInstanceOf(StreamableFile);
    expect((result as StreamableFile).getHeaders()).toEqual({
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="consolidado_a_b.csv"',
      length: undefined,
    });
    expect(summary.executeCsv).toHaveBeenCalledWith(authUser, {
      locale: 'en',
      branchIds: undefined,
    });
  });

  it('passes parsed branch ids to the status service', async () => {
    status.execute.mockResolvedValue({});

    await controller.getStatus(authUser, { branchIds: A });

    expect(status.execute).toHaveBeenCalledWith(authUser, { branchIds: [A] });
  });
});
