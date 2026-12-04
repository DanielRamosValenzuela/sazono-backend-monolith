import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  PrintJobKind,
  PrintJobStatus,
  StationTicketStatus,
} from '@prisma/client';
import { DEFAULT_TIMEZONE } from '../domain/business-day';
import { buildVoidDocument } from '../domain/receipt-builder';
import {
  isReceiptDocument,
  type ReceiptDocument,
} from '../domain/receipt-document';
import { printActivity } from '../domain/print-activity';
import { jobIdempotencyKey } from './enqueue-station-ticket-print';
import { runIsolated } from './isolated';

export type VoidTarget =
  { stationTicketId: string } | { orderId: string } | { orderIds: string[] };

export type VoidInput = {
  reason: string | null;
  actorStaffUserId: string | null;
};

const logger = new Logger('PrintingHooks');

const ticketFilter = (target: VoidTarget): Prisma.StationTicketWhereInput => {
  if ('stationTicketId' in target) {
    return { id: target.stationTicketId };
  }

  return {
    orderId: 'orderIds' in target ? { in: target.orderIds } : target.orderId,
    status: { not: StationTicketStatus.CANCELLED },
  };
};

const comandaJobs = (tx: Prisma.TransactionClient, target: VoidTarget) =>
  tx.printJob.findMany({
    where: {
      kind: PrintJobKind.COMANDA,
      reprintOfId: null,
      stationTicket: { is: ticketFilter(target) },
    },
    include: {
      printer: true,
      branch: { select: { restaurant: { select: { timezone: true } } } },
    },
  });

type ComandaJob = Awaited<ReturnType<typeof comandaJobs>>[number];

const planVoid = (jobs: ComandaJob[]) => ({
  droppable: jobs
    .filter(
      (job) =>
        job.status === PrintJobStatus.PENDING ||
        job.status === PrintJobStatus.FAILED,
    )
    .map((job) => job.id),
  slipJobs: jobs.filter(
    (job) =>
      (job.status === PrintJobStatus.PRINTED ||
        job.status === PrintJobStatus.CLAIMED) &&
      job.printer.printVoidSlips &&
      job.printer.active &&
      job.stationTicketId &&
      isReceiptDocument(job.document),
  ),
});

async function voidUnsafe(
  tx: Prisma.TransactionClient,
  plan: ReturnType<typeof planVoid>,
  input: VoidInput,
): Promise<void> {
  const { droppable, slipJobs } = plan;

  if (droppable.length > 0) {
    await tx.printJob.updateMany({
      where: {
        id: { in: droppable },
        status: { in: [PrintJobStatus.PENDING, PrintJobStatus.FAILED] },
      },
      data: {
        status: PrintJobStatus.CANCELLED,
        leaseUntil: null,
        lastError: 'TICKET_CANCELLED',
      },
    });
  }

  if (slipJobs.length === 0) {
    return;
  }

  const staff = input.actorStaffUserId
    ? await tx.staffUser.findUnique({
        where: { id: input.actorStaffUserId },
        select: { firstName: true, lastName: true },
      })
    : null;
  const byLabel = staff ? `${staff.lastName}, ${staff.firstName}` : null;
  const now = new Date();

  await tx.printJob.createMany({
    data: slipJobs.map((job) => ({
      branchId: job.branchId,
      printerId: job.printerId,
      stationTicketId: job.stationTicketId,
      kind: PrintJobKind.VOID,
      idempotencyKey: jobIdempotencyKey(
        job.stationTicketId as string,
        job.printerId,
        'VOID',
      ),
      document: buildVoidDocument(job.document as unknown as ReceiptDocument, {
        now,
        timezone: job.branch.restaurant.timezone || DEFAULT_TIMEZONE,
        reason: input.reason,
        byLabel,
      }),
    })),
    skipDuplicates: true,
  });
}

export async function voidStationTicketPrint(
  tx: Prisma.TransactionClient,
  target: VoidTarget,
  input: VoidInput,
): Promise<void> {
  let plan: ReturnType<typeof planVoid>;

  try {
    plan = planVoid(await comandaJobs(tx, target));
  } catch (error) {
    logger.warn(
      `Anular comanda impresa fallo y se omitio sin afectar el pedido: ${
        error instanceof Error ? error.message : 'error desconocido'
      }`,
    );

    return;
  }

  if (plan.droppable.length === 0 && plan.slipJobs.length === 0) {
    return;
  }

  await runIsolated(tx, 'Anular comanda impresa', () =>
    voidUnsafe(tx, plan, input),
  );

  if (plan.slipJobs.length > 0) {
    printActivity.emit('hold');
  }
}
