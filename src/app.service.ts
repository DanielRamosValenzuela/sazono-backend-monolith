import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './common/prisma/prisma.service';

const READINESS_TIMEOUT_MS = 2000;

@Injectable()
export class AppService {
  constructor(private readonly prisma: PrismaService) {}

  getStatus() {
    return {
      service: 'sazono-backend-monolith',
      status: 'ok',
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
