import {
  THROTTLER_LIMIT,
  THROTTLER_TRACKER,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { ipOnlyThrottleTracker } from '../../../../common/http/ip-throttle-tracker';
import { LeadsController } from './leads.controller';

describe('LeadsController create throttling', () => {
  const handler = Reflect.get(LeadsController.prototype, 'create') as object;

  it('keeps 3 requests per minute', () => {
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(3);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('counts by ip only so rotating Authorization headers cannot dodge it', () => {
    expect(Reflect.getMetadata(THROTTLER_TRACKER + 'default', handler)).toBe(
      ipOnlyThrottleTracker,
    );
  });
});
