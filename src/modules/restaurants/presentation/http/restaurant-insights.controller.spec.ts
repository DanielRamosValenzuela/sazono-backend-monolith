import { Logger } from '@nestjs/common';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { RestaurantInsightsController } from './restaurant-insights.controller';

const RESTAURANT_ID = '9d6b8f0e-7c1a-4c52-8d0b-2f1d3a4b5c6d';
const authUser = { profileId: 'admin-1' } as JwtPayload;

describe('RestaurantInsightsController access trail', () => {
  const attention = { execute: jest.fn().mockResolvedValue({}) };
  const activity = { execute: jest.fn().mockResolvedValue({}) };
  const fees = { execute: jest.fn().mockResolvedValue({}) };
  const controller = new RestaurantInsightsController(
    attention as never,
    activity as never,
    fees as never,
  );
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    log.mockRestore();
  });

  it.each([
    ['attention', () => controller.getAttention(authUser, RESTAURANT_ID)],
    ['activity', () => controller.listActivity(authUser, RESTAURANT_ID, {})],
    ['fee-summary', () => controller.getFeeSummary(authUser, RESTAURANT_ID)],
  ])('logs who read %s without personal data', async (route, call) => {
    await call();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({
      event: 'platform.restaurant.read',
      platformAdminId: 'admin-1',
      restaurantId: RESTAURANT_ID,
      route: `GET /restaurants/:restaurantId/${route}`,
    });
  });
});
