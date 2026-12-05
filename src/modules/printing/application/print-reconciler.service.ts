import { Injectable, Logger } from '@nestjs/common';
import {
  PrintJobKind,
  PrintJobStatus,
  PrinterStatus,
  PrinterTransport,
  StationTicketStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BILL_DOCUMENT_KINDS } from '../domain/print-job-state';
import { enqueueStationTicketPrintUnsafe } from './enqueue-station-ticket-print';
import { PrintAlertsService } from './print-alerts.service';
import { PrintingConfigService } from './printing-config.service';

const MISSING_WINDOW_MS = 24 * 60 * 60 * 1000;
const MISSING_BATCH = 50;
const MISSING_SCAN = MISSING_BATCH * 4;
const OFFLINE_ALERT_AFTER_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRE_BATCH = 500;
const EXPIRED_MESSAGE =
  '[EXPIRED_NO_CONSUMER] Nadie pudo imprimir este trabajo.';
const RECOVERY_WINDOW_MS = DAY_MS;
const UNPAIRED_DEVICE_RETENTION_DAYS = 30;
const EXPIRED_CODE_RETENTION_DAYS = 7;
const EPOCH = new Date(0);
const DEVICE_TRANSPORTS: PrinterTransport[] = [
  PrinterTransport.APP_BRIDGE,
  PrinterTransport.BROWSER,
  PrinterTransport.AGENT,
];

export type ReconcileResult = {
  created: number;
  released: number;
  failedStuck: number;
  markedOffline: number;
  expired: number;
  alerted: number;
  recovered: number;
  purged: number;
  purgedDevices: number;
};

@Injectable()
export class PrintReconcilerService {
  private readonly logger = new Logger(PrintReconcilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: PrintingConfigService,
    private readonly alerts: PrintAlertsService,
  ) {}

  async runOnce(now = new Date()): Promise<ReconcileResult> {
    const created = await this.createMissingJobs(now);
    const stuck = await this.releaseStuckClaims(now);
    const markedOffline = await this.markSilentDevicesOffline(now);
    const expired = await this.expireStalePending(now);
    const alerted = await this.alertOfflinePrinters(now);
    const recovered = await this.notifyRecoveredPrinters(now);
    const purged = await this.purgeOld(now);
    const purgedDevices = await this.purgeDevices(now);

    return {
      created,
      ...stuck,
      markedOffline,
      expired,
      alerted,
      recovered,
      purged,
      purgedDevices,
    };
  }

  async createMissingJobs(now: Date): Promise<number> {
    const candidates = await this.prisma.stationTicket.findMany({
      where: {
        createdAt: { gte: new Date(now.getTime() - MISSING_WINDOW_MS) },
        status: {
          in: [StationTicketStatus.PENDING, StationTicketStatus.IN_PROGRESS],
        },
        printJobs: { none: {} },
        preparationStation: {
          printers: { some: { printer: { active: true } } },
        },
      },
      select: {
        id: true,
        createdAt: true,
        preparationStation: {
          select: {
            printers: {
              where: { printer: { active: true } },
              select: {
                createdAt: true,
                printer: { select: { createdAt: true } },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: MISSING_SCAN,
    });
    const tickets = candidates
      .filter((ticket) =>
        ticket.preparationStation.printers.some(
          (link) =>
            Math.max(
              link.createdAt.getTime(),
              link.printer.createdAt.getTime(),
            ) <= ticket.createdAt.getTime(),
        ),
      )
      .slice(0, MISSING_BATCH);
    let created = 0;

    for (const ticket of tickets) {
      try {
        await this.prisma.$transaction((tx) =>
          enqueueStationTicketPrintUnsafe(tx, ticket.id),
        );
        created += 1;
      } catch (error) {
        this.logger.warn(
          `No se pudo completar la comanda ${ticket.id}: ${
            error instanceof Error ? error.message : 'error desconocido'
          }`,
        );
      }
    }

    return created;
  }

  async releaseStuckClaims(
    now: Date,
  ): Promise<{ released: number; failedStuck: number }> {
    const cutoff = new Date(
      now.getTime() - this.config.stuckClaimMinutes * 60_000,
    );
    const stuck = await this.prisma.printJob.findMany({
      where: {
        status: PrintJobStatus.CLAIMED,
        leaseUntil: { lt: cutoff },
        attempts: { gte: this.config.maxAttempts },
      },
      include: {
        printer: { select: { name: true } },
        branch: { select: { restaurantId: true } },
      },
    });
    let failedStuck = 0;

    for (const job of stuck) {
      const marked = await this.prisma.printJob.updateMany({
        where: {
          id: job.id,
          status: PrintJobStatus.CLAIMED,
          leaseUntil: { lt: cutoff },
        },
        data: {
          status: PrintJobStatus.FAILED,
          leaseUntil: null,
          lastError: '[LEASE_EXPIRED] Sin respuesta del dispositivo.',
        },
      });

      if (marked.count === 0) {
        continue;
      }

      failedStuck += 1;

      const number = (job.document as { header?: { number?: unknown } } | null)
        ?.header?.number;

      await this.alerts.jobFailed(
        {
          restaurantId: job.branch.restaurantId,
          branchId: job.branchId,
          entityType: 'PrintJob',
          entityId: job.id,
        },
        {
          printerName: job.printer.name,
          code: 'LEASE_EXPIRED',
          displayNumber: typeof number === 'string' ? number : undefined,
        },
      );
    }

    const released = await this.prisma.printJob.updateMany({
      where: {
        status: PrintJobStatus.CLAIMED,
        leaseUntil: { lt: cutoff },
        attempts: { lt: this.config.maxAttempts },
      },
      data: {
        status: PrintJobStatus.PENDING,
        leaseUntil: null,
        nextAttemptAt: now,
      },
    });

    return { released: released.count, failedStuck };
  }

  async markSilentDevicesOffline(now: Date): Promise<number> {
    const result = await this.prisma.printer.updateMany({
      where: {
        active: true,
        transport: { in: DEVICE_TRANSPORTS },
        status: { not: PrinterStatus.OFFLINE },
        lastSeenAt: {
          lt: new Date(now.getTime() - this.config.deviceOfflineSeconds * 1000),
        },
      },
      data: { status: PrinterStatus.OFFLINE },
    });

    return result.count;
  }

  async expireStalePending(now: Date): Promise<number> {
    const tests = await this.prisma.printJob.updateMany({
      where: {
        status: PrintJobStatus.PENDING,
        kind: PrintJobKind.TEST,
        nextAttemptAt: {
          lt: new Date(
            now.getTime() - this.config.testPendingMaxMinutes * 60_000,
          ),
        },
      },
      data: {
        status: PrintJobStatus.CANCELLED,
        leaseUntil: null,
        lastError: EXPIRED_MESSAGE,
      },
    });
    const documents = await this.prisma.printJob.updateMany({
      where: {
        status: PrintJobStatus.PENDING,
        kind: { in: BILL_DOCUMENT_KINDS },
        nextAttemptAt: {
          lt: new Date(
            now.getTime() - this.config.billPendingMaxMinutes * 60_000,
          ),
        },
      },
      data: {
        status: PrintJobStatus.CANCELLED,
        leaseUntil: null,
        lastError: EXPIRED_MESSAGE,
      },
    });
    const stale = await this.prisma.printJob.findMany({
      where: {
        status: PrintJobStatus.PENDING,
        kind: { in: [PrintJobKind.COMANDA, PrintJobKind.VOID] },
        nextAttemptAt: {
          lt: new Date(now.getTime() - this.config.pendingMaxMinutes * 60_000),
        },
      },
      include: {
        printer: { select: { name: true } },
        branch: { select: { restaurantId: true } },
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: EXPIRE_BATCH,
    });
    const byPrinter = new Map<string, typeof stale>();

    for (const job of stale) {
      byPrinter.set(job.printerId, [
        ...(byPrinter.get(job.printerId) ?? []),
        job,
      ]);
    }

    let expired = tests.count + documents.count;

    for (const jobs of byPrinter.values()) {
      const marked = await this.prisma.printJob.updateMany({
        where: {
          id: { in: jobs.map((job) => job.id) },
          status: PrintJobStatus.PENDING,
        },
        data: {
          status: PrintJobStatus.FAILED,
          leaseUntil: null,
          lastError: EXPIRED_MESSAGE,
        },
      });

      if (marked.count === 0) {
        continue;
      }

      expired += marked.count;

      const [first] = jobs;
      const number = (
        first.document as { header?: { number?: unknown } } | null
      )?.header?.number;

      await this.alerts.jobFailed(
        {
          restaurantId: first.branch.restaurantId,
          branchId: first.branchId,
          entityType: 'PrintJob',
          entityId: first.id,
        },
        {
          printerName: first.printer.name,
          code: 'EXPIRED_NO_CONSUMER',
          displayNumber:
            jobs.length === 1 && typeof number === 'string'
              ? number
              : undefined,
        },
      );
    }

    return expired;
  }

  async alertOfflinePrinters(now: Date): Promise<number> {
    const printers = await this.prisma.printer.findMany({
      where: {
        active: true,
        status: PrinterStatus.OFFLINE,
        OR: [
          { lastSeenAt: null },
          {
            lastSeenAt: {
              lt: new Date(now.getTime() - OFFLINE_ALERT_AFTER_MS),
            },
          },
        ],
      },
      include: { branch: { select: { restaurantId: true } } },
    });

    if (printers.length === 0) {
      return 0;
    }

    const lastAlert = await this.lastAuditAt(
      'PRINTER_OFFLINE',
      printers.map((printer) => printer.id),
    );
    let alerted = 0;

    for (const printer of printers) {
      const alertedAt = lastAlert.get(printer.id);

      if (alertedAt && alertedAt > (printer.lastSeenAt ?? EPOCH)) {
        continue;
      }

      await this.alerts.printerOffline(
        {
          restaurantId: printer.branch.restaurantId,
          branchId: printer.branchId,
          entityType: 'Printer',
          entityId: printer.id,
        },
        { printerName: printer.name, lastError: printer.lastError },
      );
      alerted += 1;
    }

    return alerted;
  }

  async notifyRecoveredPrinters(now: Date): Promise<number> {
    const since = new Date(now.getTime() - RECOVERY_WINDOW_MS);
    const offlineAt = await this.lastAuditAt('PRINTER_OFFLINE', null, since);

    if (offlineAt.size === 0) {
      return 0;
    }

    const printers = await this.prisma.printer.findMany({
      where: {
        id: { in: [...offlineAt.keys()] },
        active: true,
        status: PrinterStatus.ONLINE,
      },
      include: { branch: { select: { restaurantId: true } } },
    });

    if (printers.length === 0) {
      return 0;
    }

    const onlineAt = await this.lastAuditAt(
      'PRINTER_ONLINE',
      printers.map((printer) => printer.id),
      since,
    );
    let recovered = 0;

    for (const printer of printers) {
      const recoveredAt = onlineAt.get(printer.id);

      if (recoveredAt && recoveredAt >= (offlineAt.get(printer.id) ?? EPOCH)) {
        continue;
      }

      await this.alerts.printerRecovered(
        {
          restaurantId: printer.branch.restaurantId,
          branchId: printer.branchId,
          entityType: 'Printer',
          entityId: printer.id,
        },
        { printerName: printer.name },
      );
      recovered += 1;
    }

    return recovered;
  }

  async purgeOld(now: Date): Promise<number> {
    const done = await this.prisma.printJob.deleteMany({
      where: {
        status: { in: [PrintJobStatus.PRINTED, PrintJobStatus.CANCELLED] },
        updatedAt: {
          lt: new Date(now.getTime() - this.config.doneRetentionDays * DAY_MS),
        },
      },
    });
    const failed = await this.prisma.printJob.deleteMany({
      where: {
        status: PrintJobStatus.FAILED,
        kind: {
          in: [
            PrintJobKind.COMANDA,
            PrintJobKind.VOID,
            PrintJobKind.TEST,
            ...BILL_DOCUMENT_KINDS,
          ],
        },
        updatedAt: {
          lt: new Date(
            now.getTime() - this.config.failedRetentionDays * DAY_MS,
          ),
        },
      },
    });

    return done.count + failed.count;
  }

  async purgeDevices(now: Date): Promise<number> {
    const result = await this.prisma.printDevice.deleteMany({
      where: {
        tokenHash: null,
        lastSeenAt: null,
        OR: [
          {
            active: false,
            updatedAt: {
              lt: new Date(
                now.getTime() - UNPAIRED_DEVICE_RETENTION_DAYS * DAY_MS,
              ),
            },
          },
          {
            active: true,
            pairingExpiresAt: {
              lt: new Date(
                now.getTime() - EXPIRED_CODE_RETENTION_DAYS * DAY_MS,
              ),
            },
          },
        ],
      },
    });

    return result.count;
  }

  private async lastAuditAt(
    action: string,
    entityIds: string[] | null,
    since?: Date,
  ): Promise<Map<string, Date>> {
    const rows = await this.prisma.auditLog.groupBy({
      by: ['entityId'],
      where: {
        entityType: 'Printer',
        action,
        ...(entityIds ? { entityId: { in: entityIds } } : {}),
        ...(since ? { createdAt: { gte: since } } : {}),
      },
      _max: { createdAt: true },
    });

    return new Map(
      rows.flatMap((row) =>
        row._max.createdAt ? [[row.entityId, row._max.createdAt] as const] : [],
      ),
    );
  }
}
