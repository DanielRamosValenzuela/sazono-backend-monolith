import type { Prisma } from '@prisma/client';
import {
  PrintJobKind,
  PrintJobStatus,
  StationTicketStatus,
} from '@prisma/client';
import { DEFAULT_TIMEZONE } from '../domain/business-day';
import { buildMoveNoticeDocument } from '../domain/receipt-builder';
import {
  isReceiptDocument,
  type ReceiptDocument,
} from '../domain/receipt-document';
import { jobIdempotencyKey } from './enqueue-station-ticket-print';
import { runIsolated } from './isolated';

export type RetargetInput = {
  orderIds: string[];
  fromLabel: string;
  toLabel: string;
  actorStaffUserId: string | null;
};

export const MOVE_NOTICE_KEY = /:MV\d+$/;

const printedComandas = (tx: Prisma.TransactionClient, orderIds: string[]) =>
  tx.printJob.findMany({
    where: {
      kind: PrintJobKind.COMANDA,
      reprintOfId: null,
      status: { in: [PrintJobStatus.PRINTED, PrintJobStatus.CLAIMED] },
      stationTicket: {
        is: {
          orderId: { in: orderIds },
          status: {
            in: [StationTicketStatus.PENDING, StationTicketStatus.IN_PROGRESS],
          },
        },
      },
      printer: { is: { active: true, printVoidSlips: true } },
    },
    include: {
      branch: { select: { restaurant: { select: { timezone: true } } } },
    },
    orderBy: { createdAt: 'asc' },
  });

type PrintedComanda = Awaited<ReturnType<typeof printedComandas>>[number];

async function retargetUnsafe(
  tx: Prisma.TransactionClient,
  input: RetargetInput,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE print_jobs pj
    SET document = jsonb_set(pj.document, '{meta,placeLabel}', to_jsonb(${input.toLabel}::text)),
        updated_at = now()
    FROM station_tickets st
    WHERE pj.station_ticket_id = st.id
      AND st.order_id = ANY(${input.orderIds}::uuid[])
      AND pj.kind::text = 'COMANDA'
      AND pj.status::text IN ('PENDING', 'FAILED')
      AND pj.idempotency_key !~ ':MV[0-9]+$'
  `;

  const printed = await printedComandas(tx, input.orderIds);
  const byPrinter = new Map<string, PrintedComanda[]>();

  for (const job of printed) {
    if (!job.stationTicketId || !isReceiptDocument(job.document)) {
      continue;
    }

    byPrinter.set(job.printerId, [
      ...(byPrinter.get(job.printerId) ?? []),
      job,
    ]);
  }

  if (byPrinter.size === 0) {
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
    data: [...byPrinter.values()].map((jobs) => {
      const [first] = jobs;
      const original = first.document as unknown as ReceiptDocument;

      return {
        branchId: first.branchId,
        printerId: first.printerId,
        stationTicketId: first.stationTicketId,
        kind: PrintJobKind.COMANDA,
        reprintOfId: first.id,
        idempotencyKey: jobIdempotencyKey(
          first.stationTicketId as string,
          first.printerId,
          `MV${now.getTime()}`,
        ),
        document: buildMoveNoticeDocument(original, {
          now,
          timezone: first.branch.restaurant.timezone || DEFAULT_TIMEZONE,
          fromLabel: input.fromLabel,
          toLabel: input.toLabel,
          byLabel,
          ticketNumbers: jobs.map(
            (job) => (job.document as unknown as ReceiptDocument).header.number,
          ),
        }),
      };
    }),
    skipDuplicates: true,
  });
}

export async function retargetStationTicketPrints(
  tx: Prisma.TransactionClient,
  input: RetargetInput,
): Promise<void> {
  if (input.orderIds.length === 0) {
    return;
  }

  await runIsolated(tx, 'Corregir la mesa de las comandas', () =>
    retargetUnsafe(tx, input),
  );
}
