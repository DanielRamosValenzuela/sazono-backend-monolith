import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './common/prisma/prisma.service';
import { PlatformSettingsService } from './modules/platform-settings/application/platform-settings.service';

const READINESS_TIMEOUT_MS = 2000;

@Injectable()
export class AppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: PlatformSettingsService,
  ) {}

  getStatus() {
    return {
      service: 'sazono-backend-monolith',
      status: 'ok',
    };
  }

  getStaffAppConfig() {
    return {
      minVersionCode: this.settings.get('staffApp.minVersionCode'),
      latestVersionName: this.settings.get('staffApp.latestVersionName'),
      downloadUrl: this.settings.get('staffApp.downloadUrl'),
    };
  }

  getLiveness() {
    return { status: 'ok' };
  }

  async getReadiness() {
    let timer: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error('database readiness timeout')),
            READINESS_TIMEOUT_MS,
          );
        }),
      ]);
    } catch {
      throw new ServiceUnavailableException({
        status: 'down',
        code: 'DATABASE_UNAVAILABLE',
        message: 'La base de datos no responde.',
      });
    } finally {
      clearTimeout(timer);
    }

    return { status: 'ok' };
  }
}
