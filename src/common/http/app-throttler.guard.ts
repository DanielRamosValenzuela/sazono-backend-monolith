import { ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';

export const RATE_LIMITED_CODE = 'RATE_LIMITED';
export const RATE_LIMITED_MESSAGE =
  'Demasiadas solicitudes. Intenta de nuevo en unos segundos.';

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected throwThrottlingException(
    _context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    throw new HttpException(
      {
        statusCode: 429,
        code: RATE_LIMITED_CODE,
        error: 'Too Many Requests',
        message: RATE_LIMITED_MESSAGE,
        retryAfterSeconds: Math.max(1, Math.ceil(detail.timeToBlockExpire)),
      },
      429,
    );
  }
}
