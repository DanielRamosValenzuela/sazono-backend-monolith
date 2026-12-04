import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { RegisterDeviceTokenDto } from '../presentation/http/dto/device-token.dto';

export const MAX_DEVICE_TOKENS_PER_USER = 10;

@Injectable()
export class RegisterDeviceTokenService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    staffUserId: string,
    dto: RegisterDeviceTokenDto,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.staffDeviceToken.deleteMany({
        where: { fcmToken: dto.fcmToken, staffUserId: { not: staffUserId } },
      });
      await tx.staffDeviceToken.upsert({
        where: {
          staffUserId_fcmToken: {
            staffUserId,
            fcmToken: dto.fcmToken,
          },
        },
        create: {
          staffUserId,
          fcmToken: dto.fcmToken,
          platform: dto.platform,
          locale: dto.locale ?? 'es',
        },
        update: {
          platform: dto.platform,
          ...(dto.locale ? { locale: dto.locale } : {}),
        },
      });

      const surplus = await tx.staffDeviceToken.findMany({
        where: { staffUserId },
        orderBy: { lastSeenAt: 'desc' },
        skip: MAX_DEVICE_TOKENS_PER_USER,
        select: { id: true },
      });

      if (surplus.length > 0) {
        await tx.staffDeviceToken.deleteMany({
          where: { id: { in: surplus.map((token) => token.id) } },
        });
      }
    });
  }
}
