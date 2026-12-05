import { Injectable, Logger } from '@nestjs/common';
import { Role, StaffUserStatus } from '@prisma/client';
import type { MulticastMessage, SendResponse } from 'firebase-admin/messaging';
import { FirebaseAdminService } from '../../../common/firebase/firebase-admin.service';
import { PrismaService } from '../../../common/prisma/prisma.service';

export interface PushNotificationPayload {
  title: string;
  body: string;
  data?: Record<string, string>;
}

const SOUND_CHANNEL_ID = 'sazono_alerts';
const SILENT_CHANNEL_ID = 'sazono_silent';
const INVALID_TOKEN_ERROR_CODE = 'messaging/registration-token-not-registered';
const MULTICAST_LIMIT = 500;

interface TokenSendResult {
  id: string;
  response?: SendResponse;
}

@Injectable()
export class PushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly firebaseAdminService: FirebaseAdminService,
  ) {}

  async notifyBranchRoles(
    branchId: string,
    roles: Role[],
    payload: PushNotificationPayload,
    extraStaffUserIds: string[] = [],
    excludeStaffUserIds: string[] = [],
  ): Promise<void> {
    const branchRoles = await this.prisma.staffUserBranchRole.findMany({
      where: {
        branchId,
        role: { in: roles },
        status: 'ACTIVE',
        staffUser: { status: StaffUserStatus.ACTIVE },
      },
      select: {
        staffUserId: true,
      },
    });

    const excluded = new Set(excludeStaffUserIds);

    await this.sendToStaffUsers(
      [
        ...branchRoles.map((branchRole) => branchRole.staffUserId),
        ...extraStaffUserIds,
      ].filter((staffUserId) => !excluded.has(staffUserId)),
      payload,
    );
  }

  async sendToStaffUsers(
    staffUserIds: string[],
    payload: PushNotificationPayload,
  ): Promise<void> {
    const uniqueStaffUserIds = Array.from(new Set(staffUserIds));

    if (
      uniqueStaffUserIds.length === 0 ||
      !this.firebaseAdminService.isEnabled
    ) {
      return;
    }

    const deviceTokens = await this.prisma.staffDeviceToken.findMany({
      where: {
        staffUserId: { in: uniqueStaffUserIds },
        staffUser: { status: StaffUserStatus.ACTIVE },
      },
      select: {
        id: true,
        fcmToken: true,
        soundEnabled: true,
      },
    });

    if (deviceTokens.length === 0) {
      return;
    }

    const withSound = deviceTokens.filter((token) => token.soundEnabled);
    const silent = deviceTokens.filter((token) => !token.soundEnabled);
    const base = {
      notification: { title: payload.title, body: payload.body },
      data: payload.data,
    };

    const [soundResults, silentResults] = await Promise.all([
      this.multicast(withSound, {
        ...base,
        android: {
          notification: { sound: 'default', channelId: SOUND_CHANNEL_ID },
        },
        apns: { payload: { aps: { sound: 'default' } } },
      }),
      this.multicast(silent, {
        ...base,
        android: { notification: { channelId: SILENT_CHANNEL_ID } },
      }),
    ]);

    await this.cleanUpInvalidTokens([...soundResults, ...silentResults]);
  }

  async sendDataToBranchRoles(
    branchId: string,
    roles: Role[],
    data: Record<string, string>,
  ): Promise<void> {
    if (!this.firebaseAdminService.isEnabled) {
      return;
    }

    const branchRoles = await this.prisma.staffUserBranchRole.findMany({
      where: {
        branchId,
        role: { in: roles },
        status: 'ACTIVE',
        staffUser: { status: StaffUserStatus.ACTIVE },
      },
      select: { staffUserId: true },
    });
    const staffUserIds = Array.from(
      new Set(branchRoles.map((branchRole) => branchRole.staffUserId)),
    );

    if (staffUserIds.length === 0) {
      return;
    }

    const deviceTokens = await this.prisma.staffDeviceToken.findMany({
      where: {
        staffUserId: { in: staffUserIds },
        staffUser: { status: StaffUserStatus.ACTIVE },
      },
      select: { id: true, fcmToken: true },
    });

    if (deviceTokens.length === 0) {
      return;
    }

    await this.cleanUpInvalidTokens(
      await this.multicast(deviceTokens, {
        data,
        android: { priority: 'high' },
      }),
    );
  }

  private async multicast(
    tokens: Array<{ id: string; fcmToken: string }>,
    message: Omit<MulticastMessage, 'tokens'>,
  ): Promise<TokenSendResult[]> {
    const results: TokenSendResult[] = [];

    for (let start = 0; start < tokens.length; start += MULTICAST_LIMIT) {
      const chunk = tokens.slice(start, start + MULTICAST_LIMIT);

      try {
        const response =
          await this.firebaseAdminService.messaging.sendEachForMulticast({
            ...message,
            tokens: chunk.map((token) => token.fcmToken),
          });

        results.push(...this.pairResponses(chunk, response.responses));
      } catch (error) {
        this.logger.error(
          `No se pudo enviar un lote de ${chunk.length} aviso(s) push: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      }
    }

    return results;
  }

  private pairResponses(
    tokens: Array<{ id: string }>,
    responses: SendResponse[] = [],
  ): TokenSendResult[] {
    return tokens.map((token, index) => ({
      id: token.id,
      response: responses[index],
    }));
  }

  private async cleanUpInvalidTokens(
    results: TokenSendResult[],
  ): Promise<void> {
    const invalidTokenIds = results
      .filter(
        (result) => result.response?.error?.code === INVALID_TOKEN_ERROR_CODE,
      )
      .map((result) => result.id);

    if (invalidTokenIds.length === 0) {
      return;
    }

    await this.prisma.staffDeviceToken.deleteMany({
      where: {
        id: { in: invalidTokenIds },
      },
    });

    this.logger.log(
      `Se limpiaron ${invalidTokenIds.length} token(s) de dispositivo invalido(s).`,
    );
  }
}
