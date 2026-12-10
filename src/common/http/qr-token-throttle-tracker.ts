import { ipOnlyThrottleTracker } from './ip-throttle-tracker';

type QrRequest = { ip?: string; params?: Record<string, string> };

export function qrTokenThrottleTracker(req: QrRequest): string {
  const target = req.params?.qrToken ?? req.params?.participantToken ?? '-';

  return `${ipOnlyThrottleTracker(req)}|${target}`;
}

export const QR_TOKEN_THROTTLE = {
  default: { limit: 10, ttl: 60_000, getTracker: qrTokenThrottleTracker },
};
