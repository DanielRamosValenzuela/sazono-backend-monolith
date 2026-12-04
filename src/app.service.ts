import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from './common/prisma/prisma.service';

const READINESS_TIMEOUT_MS = 2000;

@Injectable()
export class AppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  getStatus() {
    return {
      service: 'sazono-backend-monolith',
      status: 'ok',
    };
  }

  getStaffAppConfig() {
    const minVersionCode = Number(
      this.config.get('STAFF_APP_MIN_VERSION_CODE') ?? 0,
    );

    return {
      minVersionCode: Number.isFinite(minVersionCode) ? minVersionCode : 0,
      latestVersionName:
        this.config.get<string>('STAFF_APP_LATEST_VERSION_NAME') ?? null,
      downloadUrl: this.config.get<string>('STAFF_APP_DOWNLOAD_URL') ?? null,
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
