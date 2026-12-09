import { HttpException, HttpStatus } from '@nestjs/common';
import { InMemoryCacheStore } from '../../../common/cache/in-memory-cache.store';
import {
  LOGIN_LOCKED_CODE,
  LOGIN_LOCKOUT_MS,
  LOGIN_MAX_FAILED_ATTEMPTS,
  LoginAttemptsService,
} from './login-attempts.service';

describe('LoginAttemptsService', () => {
  let service: LoginAttemptsService;

  const failTimes = async (email: string, times: number) => {
    for (let index = 0; index < times; index += 1) {
      await service.reserve(email);
    }
  };

  beforeEach(() => {
    jest.useFakeTimers();
    service = new LoginAttemptsService(new InMemoryCacheStore());
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('allows the first attempts and locks the next one with 429 and a stable code', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

    const error = await service
      .reserve('ana@resto.cl')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect((error as HttpException).getResponse()).toMatchObject({
      code: LOGIN_LOCKED_CODE,
    });
  });

  it('tells how long the lock lasts through retryAfterSeconds', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

    const locked = (await service
      .reserve('ana@resto.cl')
      .catch((caught: unknown) => caught)) as HttpException;

    expect(locked.getResponse()).toMatchObject({
      retryAfterSeconds: LOGIN_LOCKOUT_MS / 1000,
    });

    jest.advanceTimersByTime(10 * 60 * 1000 + 500);

    const later = (await service
      .reserve('ana@resto.cl')
      .catch((caught: unknown) => caught)) as HttpException;

    expect(later.getResponse()).toMatchObject({
      retryAfterSeconds: 5 * 60,
    });
  });

  it('counts accounts independently and ignores e-mail case and spaces', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

    await expect(service.reserve('luis@resto.cl')).resolves.toBeUndefined();
    await expect(service.reserve(' ANA@resto.cl ')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('forgets the failures after a successful login', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS - 1);

    await service.clear('ana@resto.cl');

    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);
    await expect(service.reserve('ana@resto.cl')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('gives back one attempt when the provider was unavailable so an outage never locks the account', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);
    await service.release('ana@resto.cl');

    await expect(service.reserve('ana@resto.cl')).resolves.toBeUndefined();
    await expect(service.reserve('ana@resto.cl')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('release on an account without failures is a no-op', async () => {
    await service.release('ana@resto.cl');

    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);
    await expect(service.reserve('ana@resto.cl')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('unlocks once the lockout window has passed', async () => {
    await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

    jest.advanceTimersByTime(LOGIN_LOCKOUT_MS + 1);

    await expect(service.reserve('ana@resto.cl')).resolves.toBeUndefined();
  });

  describe('peek', () => {
    it('is zero for an account without failures or below the limit', async () => {
      await expect(service.peek('ana@resto.cl')).resolves.toBe(0);

      await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS - 1);

      await expect(service.peek('ana@resto.cl')).resolves.toBe(0);
    });

    it('tells the seconds left of the lock and counts down', async () => {
      await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

      await expect(service.peek('ana@resto.cl')).resolves.toBe(
        LOGIN_LOCKOUT_MS / 1000,
      );

      jest.advanceTimersByTime(10 * 60 * 1000 + 500);

      await expect(service.peek('ana@resto.cl')).resolves.toBe(5 * 60);

      jest.advanceTimersByTime(LOGIN_LOCKOUT_MS);

      await expect(service.peek('ana@resto.cl')).resolves.toBe(0);
    });

    it('never reserves an attempt, so looking does not lock the account', async () => {
      await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS - 1);

      for (let index = 0; index < LOGIN_MAX_FAILED_ATTEMPTS * 2; index += 1) {
        await service.peek('ana@resto.cl');
      }

      await expect(service.reserve('ana@resto.cl')).resolves.toBeUndefined();
      await expect(service.reserve('ana@resto.cl')).rejects.toBeInstanceOf(
        HttpException,
      );
    });

    it('never starts a counter for an account that has none', async () => {
      await service.peek('ana@resto.cl');

      await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);
      await expect(service.reserve('ana@resto.cl')).rejects.toBeInstanceOf(
        HttpException,
      );
    });

    it('ignores e-mail case and spaces like reserve does', async () => {
      await failTimes('ana@resto.cl', LOGIN_MAX_FAILED_ATTEMPTS);

      await expect(service.peek(' ANA@resto.cl ')).resolves.toBeGreaterThan(0);
    });
  });
});
