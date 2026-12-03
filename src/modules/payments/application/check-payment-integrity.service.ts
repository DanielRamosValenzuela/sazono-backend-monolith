import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SAMPLE_LIMIT = 10;
const DEFAULT_STAFF_WINDOW_DAYS = 30;
const APPROVED_CHARGE_GRACE_MINUTES = 5;
const PENDING_ATTEMPT_GRACE_MINUTES = 15;

export const PAYMENT_INTEGRITY_CHECK_CODES = [
  'BILL_REMAINING_MISMATCH',
  'PAYMENT_REFUND_EXCEEDS_AMOUNT',
  'APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT',
  'STALE_PENDING_MANUAL_ATTEMPT',
] as const;

export type PaymentIntegrityCheckCode =
  (typeof PAYMENT_INTEGRITY_CHECK_CODES)[number];

export type PaymentIntegrityFinding = {
  code: PaymentIntegrityCheckCode;
  count: number;
  sampleIds: string[];
};

export type PaymentIntegrityReport = {
  checkedAt: string;
  windowDays: number;
  ok: boolean;
  findings: PaymentIntegrityFinding[];
};

export type CheckPaymentIntegrityParams = {
  windowDays: number;
  restaurantId?: string;
  now?: Date;
};

type HitRow = { id: string; total: number };

@Injectable()
export class CheckPaymentIntegrityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async executeForStaff(
    authUser: JwtPayload,
    days?: number,
  ): Promise<PaymentIntegrityReport> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para ver la salud de los cobros.',
      );
    }

    return this.execute({
      windowDays: days ?? DEFAULT_STAFF_WINDOW_DAYS,
      restaurantId: context.restaurantId,
    });
  }

  async execute(
    params: CheckPaymentIntegrityParams,
  ): Promise<PaymentIntegrityReport> {
    const now = params.now ?? new Date();
    const since = new Date(now.getTime() - params.windowDays * DAY_MS);
    const scope = params.restaurantId
      ? Prisma.sql`AND br.restaurant_id = ${params.restaurantId}::uuid`
      : Prisma.empty;

    const remaining = await this.prisma.$queryRaw<HitRow[]>(Prisma.sql`
        SELECT b.id::text AS id, (count(*) OVER ())::int AS total
        FROM bills b
        JOIN branches br ON br.id = b.branch_id
        WHERE b.updated_at >= ${since}::timestamptz
          ${scope}
          AND b.remaining_amount <> b.total_amount - COALESCE((
            SELECT SUM(p.amount)
            FROM payments p
            WHERE p.bill_id = b.id AND p.status = 'PAID'
          ), 0)
        ORDER BY b.updated_at DESC
        LIMIT ${SAMPLE_LIMIT}
      `);
    const refunds = await this.prisma.$queryRaw<HitRow[]>(Prisma.sql`
        SELECT p.id::text AS id, (count(*) OVER ())::int AS total
        FROM payments p
        JOIN bills b ON b.id = p.bill_id
        JOIN branches br ON br.id = b.branch_id
        WHERE p.updated_at >= ${since}::timestamptz
          ${scope}
          AND (p.refunded_amount > p.amount OR p.refunded_tip_amount > p.tip_amount)
        ORDER BY p.updated_at DESC
        LIMIT ${SAMPLE_LIMIT}
      `);
    const charges = await this.prisma.$queryRaw<HitRow[]>(Prisma.sql`
        SELECT tc.id::text AS id, (count(*) OVER ())::int AS total
        FROM terminal_charges tc
        JOIN branches br ON br.id = tc.branch_id
        WHERE tc.updated_at >= ${since}::timestamptz
          AND tc.updated_at < ${minutesBefore(now, APPROVED_CHARGE_GRACE_MINUTES)}::timestamptz
          ${scope}
          AND tc.status = 'APPROVED'
          AND tc.payment_id IS NULL
        ORDER BY tc.updated_at DESC
        LIMIT ${SAMPLE_LIMIT}
      `);
    const attempts = await this.prisma.$queryRaw<HitRow[]>(Prisma.sql`
        SELECT pa.id::text AS id, (count(*) OVER ())::int AS total
        FROM payment_attempts pa
        LEFT JOIN bills ab ON ab.id = pa.bill_id
        LEFT JOIN orders ao ON ao.id = pa.order_id
        JOIN branches br ON br.id = COALESCE(ab.branch_id, ao.branch_id)
        WHERE pa.created_at >= ${since}::timestamptz
          AND pa.created_at < ${minutesBefore(now, PENDING_ATTEMPT_GRACE_MINUTES)}::timestamptz
          ${scope}
          AND pa.provider = 'MANUAL'
          AND pa.status = 'PENDING'
        ORDER BY pa.created_at DESC
        LIMIT ${SAMPLE_LIMIT}
      `);

    const findings: PaymentIntegrityFinding[] = [
      toFinding('BILL_REMAINING_MISMATCH', remaining),
      toFinding('PAYMENT_REFUND_EXCEEDS_AMOUNT', refunds),
      toFinding('APPROVED_TERMINAL_CHARGE_WITHOUT_PAYMENT', charges),
      toFinding('STALE_PENDING_MANUAL_ATTEMPT', attempts),
    ];

    return {
      checkedAt: now.toISOString(),
      windowDays: params.windowDays,
      ok: findings.every((finding) => finding.count === 0),
      findings,
    };
  }
}

function minutesBefore(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * MINUTE_MS);
}

function toFinding(
  code: PaymentIntegrityCheckCode,
  rows: HitRow[],
): PaymentIntegrityFinding {
  return {
    code,
    count: rows[0]?.total ?? 0,
    sampleIds: rows.map((row) => row.id),
  };
}
