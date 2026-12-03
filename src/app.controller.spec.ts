import { ServiceUnavailableException } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './common/prisma/prisma.service';

describe('AppController', () => {
  let appController: AppController;
  const queryRaw = jest.fn();

  beforeEach(async () => {
    queryRaw.mockReset();

    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        AppService,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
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
});
