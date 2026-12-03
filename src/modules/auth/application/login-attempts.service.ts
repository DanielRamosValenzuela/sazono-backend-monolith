import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';

export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
export const LOGIN_LOCKED_CODE = 'LOGIN_LOCKED';

const loginAttemptsKey = (email: string) =>
  `login-fail:${email.trim().toLowerCase()}`;

@Injectable()
export class LoginAttemptsService {
  constructor(@Inject(CACHE_STORE) private readonly cache: CacheStore) {}

  async reserve(email: string): Promise<void> {
    const key = loginAttemptsKey(email);
    const attempts = (await this.cache.get<number>(key)) ?? 0;

    if (attempts >= LOGIN_MAX_FAILED_ATTEMPTS) {
      throw new HttpException(
        {
          message:
            'Demasiados intentos fallidos. Intenta de nuevo en unos minutos.',
          code: LOGIN_LOCKED_CODE,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    await this.cache.set(key, attempts + 1, LOGIN_LOCKOUT_MS);
  }

  async release(email: string): Promise<void> {
    const key = loginAttemptsKey(email);
    const attempts = (await this.cache.get<number>(key)) ?? 0;

    if (attempts > 1) {
      await this.cache.set(key, attempts - 1, LOGIN_LOCKOUT_MS);
      return;
    }

    await this.cache.delete(key);
  }

  clear(email: string): Promise<void> {
    return this.cache.delete(loginAttemptsKey(email));
  }
}
