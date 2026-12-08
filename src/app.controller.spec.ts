import { ServiceUnavailableException } from '@nestjs/common';
import {
  THROTTLER_LIMIT,
  THROTTLER_SKIP,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './common/prisma/prisma.service';
import { PlatformSettingsService } from './modules/platform-settings/application/platform-settings.service';
import {
  SETTING_DEFINITIONS,
  type SettingKey,
} from './modules/platform-settings/application/settings-registry';

describe('AppController', () => {
  let appController: AppController;
  const queryRaw = jest.fn();
  const configGet = jest.fn();

  beforeEach(async () => {
    queryRaw.mockReset();
    configGet.mockReset();

    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
        {
          provide: PlatformSettingsService,
          useValue: {
            get: (key: SettingKey) => {
              const definition = SETTING_DEFINITIONS[key];

              return (
                definition.fromEnv(configGet(definition.env)) ??
                definition.defaultValue
              );
            },
          },
        },
      ],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('root', () => {
    it('should return backend status payload', () => {
      expect(appController.getStatus()).toEqual({
        service: 'sazono-backend-monolith',
        status: 'ok',
      });
    });
  });

  describe('health', () => {
    it('answers liveness without touching the database', () => {
      expect(appController.getLiveness()).toEqual({ status: 'ok' });
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it('reports ready when the database answers', async () => {
      queryRaw.mockResolvedValue([{ '?column?': 1 }]);

      await expect(appController.getReadiness()).resolves.toEqual({
        status: 'ok',
      });
      expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it('answers 503 when the database query fails', async () => {
      queryRaw.mockRejectedValue(new Error('connection refused'));

      const result = appController.getReadiness();

      await expect(result).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(result).rejects.toMatchObject({
        response: { status: 'down', code: 'DATABASE_UNAVAILABLE' },
      });
    });

    it('answers 503 when the database does not answer within 2 seconds', async () => {
      jest.useFakeTimers();
      queryRaw.mockReturnValue(new Promise(() => undefined));

      const result = appController.getReadiness();
      const assertion = expect(result).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      await jest.advanceTimersByTimeAsync(2000);
      await assertion;
    });
  });

  describe('staff app config', () => {
    it('defaults to never blocking when nothing is configured', () => {
      configGet.mockReturnValue(undefined);

      expect(appController.getStaffAppConfig()).toEqual({
        minVersionCode: 0,
        latestVersionName: null,
        downloadUrl: null,
      });
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it('returns the configured values with a numeric minimum', () => {
      const values: Record<string, unknown> = {
        STAFF_APP_MIN_VERSION_CODE: 5,
        STAFF_APP_LATEST_VERSION_NAME: '1.2',
        STAFF_APP_DOWNLOAD_URL: 'https://x.cl/app.apk',
      };
      configGet.mockImplementation((key: string) => values[key]);

      expect(appController.getStaffAppConfig()).toEqual({
        minVersionCode: 5,
        latestVersionName: '1.2',
        downloadUrl: 'https://x.cl/app.apk',
      });
    });

    it('coerces numeric strings and falls back to 0 for garbage', () => {
      configGet.mockImplementation((key: string) =>
        key === 'STAFF_APP_MIN_VERSION_CODE' ? '7' : undefined,
      );
      expect(appController.getStaffAppConfig().minVersionCode).toBe(7);

      configGet.mockImplementation((key: string) =>
        key === 'STAFF_APP_MIN_VERSION_CODE' ? 'abc' : undefined,
      );
      expect(appController.getStaffAppConfig().minVersionCode).toBe(0);
    });

    it('is public with its own 60 per minute throttle', () => {
      const handler = Reflect.get(
        AppController.prototype,
        'getStaffAppConfig',
      ) as object;

      expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
        60,
      );
      expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
        60000,
      );
      expect(
        Reflect.getMetadata(THROTTLER_SKIP + 'default', handler),
      ).toBeUndefined();
      expect(Reflect.getMetadata('path', handler)).toBe(
        'v1/app-config/staff-app',
      );
    });
  });
});
