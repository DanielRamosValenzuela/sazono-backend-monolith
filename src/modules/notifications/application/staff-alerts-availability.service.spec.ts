import { ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  STAFF_ALERTS_MISSING_RETRY_MS,
  StaffAlertsAvailabilityService,
} from './staff-alerts-availability.service';

describe('StaffAlertsAvailabilityService', () => {
  const queryRawMock = jest.fn();
  let service: StaffAlertsAvailabilityService;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-05T12:00:00.000Z'));
    service = new StaffAlertsAvailabilityService({
      $queryRaw: queryRawMock,
    } as unknown as PrismaService);
  });

  afterEach(() => jest.useRealTimers());

  it('caches a positive answer forever with a single query', async () => {
    queryRawMock.mockResolvedValue([{ ok: true }]);

    await expect(service.isAvailable()).resolves.toBe(true);
    jest.advanceTimersByTime(24 * 60 * 60 * 1000);
    await expect(service.isAvailable()).resolves.toBe(true);
    await service.ensureAvailable();

    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  it('retries a missing table only after 30 seconds', async () => {
    queryRawMock.mockResolvedValue([{ ok: false }]);

    await expect(service.isAvailable()).resolves.toBe(false);
    jest.advanceTimersByTime(STAFF_ALERTS_MISSING_RETRY_MS - 1);
    await expect(service.isAvailable()).resolves.toBe(false);

    expect(queryRawMock).toHaveBeenCalledTimes(1);

    queryRawMock.mockResolvedValue([{ ok: true }]);
    jest.advanceTimersByTime(1);

    await expect(service.isAvailable()).resolves.toBe(true);
    expect(queryRawMock).toHaveBeenCalledTimes(2);
  });

  it('treats an empty probe result as missing', async () => {
    queryRawMock.mockResolvedValue([]);

    await expect(service.isAvailable()).resolves.toBe(false);
  });

  it('answers 503 with the stable code and a Spanish message', async () => {
    queryRawMock.mockResolvedValue([{ ok: false }]);

    const error = await service
      .ensureAvailable()
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      code: 'STAFF_ALERTS_UNAVAILABLE',
      message:
        'Los avisos del equipo todavía no están disponibles en este servidor.',
    });
  });
});
