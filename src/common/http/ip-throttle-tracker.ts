import { ipBucket } from './throttle-tracker';

export function ipOnlyThrottleTracker(req: { ip?: string }): string {
  return req.ip ? ipBucket(req.ip) : 'unknown';
}
