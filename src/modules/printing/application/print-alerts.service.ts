import { Injectable, Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import {
  type PushPayloadInput,
  PushNotificationService,
} from '../../notifications/application/push-notification.service';
import {
  printJobFailed,
  printerOffline,
  printerOnline,
} from '../../notifications/domain/push-text';

type AlertTarget = {
  restaurantId: string;
  branchId: string;
  entityType: 'PrintJob' | 'Printer';
  entityId: string;
};

@Injectable()
export class PrintAlertsService {
  private readonly logger = new Logger(PrintAlertsService.name);

  constructor(
    private readonly audit: AuditService,
    private readonly push: PushNotificationService,
  ) {}

  async jobFailed(
    target: AlertTarget,
    info: { printerName: string; code: string; displayNumber?: string },
  ): Promise<void> {
    await this.record(target, 'PRINT_JOB_FAILED', { code: info.code });
    await this.notify(target.branchId, (locale) => ({
      ...printJobFailed(locale, info),
      data: { type: 'PRINT_JOB_FAILED', jobId: target.entityId },
    }));
  }

  async printerOffline(
    target: AlertTarget,
    info: { printerName: string; lastError: string | null },
  ): Promise<void> {
    await this.record(target, 'PRINTER_OFFLINE', {
      lastError: info.lastError,
    });
    await this.notify(target.branchId, (locale) => ({
      ...printerOffline(locale, info),
      data: { type: 'PRINTER_OFFLINE', printerId: target.entityId },
    }));
  }

  async printerRecovered(
    target: AlertTarget,
    info: { printerName: string },
  ): Promise<void> {
    await this.record(target, 'PRINTER_ONLINE', {});
    await this.notify(target.branchId, (locale) => ({
      ...printerOnline(locale, info),
      data: { type: 'PRINTER_ONLINE', printerId: target.entityId },
    }));
  }

  private async record(
    target: AlertTarget,
    action: string,
    after: Record<string, string | null>,
  ): Promise<void> {
    try {
      await this.audit.record(null, {
        restaurantId: target.restaurantId,
        branchId: target.branchId,
        actorStaffUserId: null,
        actorRole: null,
        action,
        entityType: target.entityType,
        entityId: target.entityId,
        after,
      });
    } catch (error) {
      this.logger.error(
        `No se pudo auditar ${action}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }

  private async notify(
    branchId: string,
    payload: PushPayloadInput,
  ): Promise<void> {
    try {
      await this.push.notifyBranchRoles(
        branchId,
        [Role.ADMIN, Role.SUPERVISOR],
        payload,
      );
    } catch (error) {
      this.logger.error(
        `No se pudo enviar el aviso de impresion: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }
}
