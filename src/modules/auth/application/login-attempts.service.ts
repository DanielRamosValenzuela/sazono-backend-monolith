import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
export const LOGIN_LOCKED_CODE = 'LOGIN_LOCKED';

type LoginFailures = { attempts: number; lockedUntil: number };

const loginAttemptsKey = (email: string) =>
  `login-fail:${email.trim().toLowerCase()}`;

const lockedSeconds = (failures: LoginFailures) =>
  Math.max(1, Math.ceil((failures.lockedUntil - Date.now()) / 1000));

@Injectable()
export class LoginAttemptsService {
  constructor(@Inject(CACHE_STORE) private readonly cache: CacheStore) {}

  async reserve(email: string): Promise<void> {
    const key = loginAttemptsKey(email);
    const failures = await this.cache.get<LoginFailures>(key);
    const attempts = failures?.attempts ?? 0;

    if (failures && attempts >= LOGIN_MAX_FAILED_ATTEMPTS) {
      throw new HttpException(
        {
          message:
            'Demasiados intentos fallidos. Intenta de nuevo en unos minutos.',
          code: LOGIN_LOCKED_CODE,
          retryAfterSeconds: lockedSeconds(failures),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.storeAttempts(key, attempts + 1);
  }

  async peek(email: string): Promise<number> {
    const failures = await this.cache.get<LoginFailures>(
      loginAttemptsKey(email),
    );

    return failures && failures.attempts >= LOGIN_MAX_FAILED_ATTEMPTS
      ? lockedSeconds(failures)
      : 0;
  }

  async release(email: string): Promise<void> {
    const key = loginAttemptsKey(email);
    const attempts = (await this.cache.get<LoginFailures>(key))?.attempts ?? 0;

    if (attempts > 1) {
      await this.storeAttempts(key, attempts - 1);
      return;
    }

    await this.cache.delete(key);
  }

  private storeAttempts(key: string, attempts: number): Promise<void> {
    return this.cache.set<LoginFailures>(
      key,
      { attempts, lockedUntil: Date.now() + LOGIN_LOCKOUT_MS },
      LOGIN_LOCKOUT_MS,
    );
  }

  clear(email: string): Promise<void> {
    return this.cache.delete(loginAttemptsKey(email));
  }
}
