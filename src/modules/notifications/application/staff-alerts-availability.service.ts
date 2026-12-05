import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';

export const STAFF_ALERTS_UNAVAILABLE_CODE = 'STAFF_ALERTS_UNAVAILABLE';
export const STAFF_ALERTS_MISSING_RETRY_MS = 30_000;

@Injectable()
export class StaffAlertsAvailabilityService {
  private ready = false;
  private missingUntil = 0;

  constructor(private readonly prisma: PrismaService) {}

  async isAvailable(): Promise<boolean> {
    if (this.ready) {
      return true;
    }

    if (Date.now() < this.missingUntil) {
      return false;
    }

    const rows = await this.prisma.$queryRaw<{ ok: boolean }[]>(
      Prisma.sql`SELECT to_regclass('staff_alerts') IS NOT NULL AS ok`,
    );

    if (rows[0]?.ok === true) {
      this.ready = true;
      return true;
    }

    this.missingUntil = Date.now() + STAFF_ALERTS_MISSING_RETRY_MS;
    return false;
  }

  async ensureAvailable(): Promise<void> {
    if (!(await this.isAvailable())) {
      throw new ServiceUnavailableException({
        code: STAFF_ALERTS_UNAVAILABLE_CODE,
        message:
          'Los avisos del equipo todavía no están disponibles en este servidor.',
      });
    }
  }
}
