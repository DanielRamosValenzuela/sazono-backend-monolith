import { Logger } from '@nestjs/common';
import {
  PrintJobKind,
  PrintJobStatus,
  PrinterStatus,
  type PrismaClient,
} from '@prisma/client';
import type {
  StationTicketPrintDto,
  StationTicketPrintStatus,
} from '../presentation/http/dto/kitchen.dto';

const logger = new Logger('KitchenPrintStatus');

export const NO_PRINT: StationTicketPrintDto = {
  status: 'NONE',
  lastJobId: null,
  printerOffline: false,
};

const STATUS_BY_JOB: Partial<Record<PrintJobStatus, StationTicketPrintStatus>> =
  {
    [PrintJobStatus.PENDING]: 'PENDING',
    [PrintJobStatus.CLAIMED]: 'PENDING',
    [PrintJobStatus.PRINTED]: 'PRINTED',
    [PrintJobStatus.FAILED]: 'FAILED',
  };

const PRIORITY: StationTicketPrintStatus[] = ['FAILED', 'PENDING', 'PRINTED'];

function mapStatus(status: PrintJobStatus): StationTicketPrintStatus {
  return STATUS_BY_JOB[status] ?? 'NONE';
}

function aggregate(
  statuses: StationTicketPrintStatus[],
): StationTicketPrintStatus {
  return PRIORITY.find((p) => statuses.includes(p)) ?? 'NONE';
}

type PrintStatusClient = Pick<PrismaClient, 'printJob' | 'printerStation'>;

export type PrintJobRow = {
  id: string;
  printerId: string;
  status: PrintJobStatus;
};

export function buildTicketPrintState(
  jobsNewestFirst: PrintJobRow[],
  printerOffline: boolean,
): StationTicketPrintDto {
  const latestByPrinter = new Map<string, PrintJobRow>();

  for (const job of jobsNewestFirst) {
    if (!latestByPrinter.has(job.printerId)) {
      latestByPrinter.set(job.printerId, job);
    }
  }

  const latest = [...latestByPrinter.values()];
  const status = aggregate(latest.map((job) => mapStatus(job.status)));
  const job = latest.find((row) => mapStatus(row.status) === status);

  return { status, lastJobId: job?.id ?? null, printerOffline };
}

export async function loadOfflineStationIds(
  prisma: Pick<PrismaClient, 'printerStation'>,
  branchId: string,
): Promise<Set<string>> {
  try {
    const offline = await prisma.printerStation.findMany({
      where: {
        preparationStation: { branchId },
        printer: { active: true, status: PrinterStatus.OFFLINE },
      },
      select: { preparationStationId: true },
    });

    return new Set(offline.map((row) => row.preparationStationId));
  } catch (error) {
    logger.warn(
      `No se pudo cargar el estado de impresoras: ${
        error instanceof Error ? error.message : 'error desconocido'
      }`,
    );

    return new Set();
  }
}

export async function loadTicketPrintStates(
  prisma: PrintStatusClient,
  tickets: Array<{ id: string; preparationStationId: string }>,
): Promise<Map<string, StationTicketPrintDto>> {
  const states = new Map<string, StationTicketPrintDto>();

  if (tickets.length === 0) {
    return states;
  }

  try {
    const [jobs, offline] = await Promise.all([
      prisma.printJob.findMany({
        where: {
          stationTicketId: { in: tickets.map((t) => t.id) },
          kind: PrintJobKind.COMANDA,
          status: { not: PrintJobStatus.CANCELLED },
        },
        select: {
          id: true,
          stationTicketId: true,
          printerId: true,
          status: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        distinct: ['stationTicketId', 'printerId'],
      }),
      prisma.printerStation.findMany({
        where: {
          preparationStationId: {
            in: [...new Set(tickets.map((t) => t.preparationStationId))],
          },
          printer: { active: true, status: PrinterStatus.OFFLINE },
        },
        select: { preparationStationId: true },
      }),
    ]);
    const offlineStations = new Set(offline.map((o) => o.preparationStationId));
    const byTicket = new Map<string, typeof jobs>();

    for (const job of jobs) {
      const list = byTicket.get(job.stationTicketId as string) ?? [];

      list.push(job);
      byTicket.set(job.stationTicketId as string, list);
    }

    for (const ticket of tickets) {
      states.set(
        ticket.id,
        buildTicketPrintState(
          byTicket.get(ticket.id) ?? [],
          offlineStations.has(ticket.preparationStationId),
        ),
      );
    }
  } catch (error) {
    logger.warn(
      `No se pudo cargar el estado de impresion: ${
        error instanceof Error ? error.message : 'error desconocido'
      }`,
    );
  }

  return states;
}
