import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CashMovementType, Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CashMovementsService } from '../../cash/application/cash-movements.service';
import { splitTip, type TipWeight } from '../domain/tip-split';
import {
  AGREEMENT_SELECT,
  agreementNotFound,
  toAgreementDto,
  type TipAgreementDto,
} from './tip-agreements.service';
import {
  groupLedger,
  loadLedger,
  OWN_TIPS_SQL,
  POOL_TIPS_SQL,
  summarizeTips,
  toPaymentDetail,
  type LedgerRow,
  type TipBucket,
  type TipPaymentDetail,
} from './tip-ledger-rows';
import {
  lockBranchTips,
  PERSON_SELECT,
  personName,
  TIP_MANAGER_ROLES,
  TipLedgerContextService,
  type TipRequestMeta,
} from './tip-ledger-support';

export const TIP_SETTLEMENT_METHODS = [
  'CASH_DRAWER',
  'CASH_OUTSIDE',
  'TRANSFER',
] as const;

export type TipSettlementMethod = (typeof TIP_SETTLEMENT_METHODS)[number];
export type TipSettlementKind = 'OWN' | 'POOL';

export type SettleTipsInput = {
  method: TipSettlementMethod;
  paidUpTo: string;
  expectedAmount: string;
  note?: string;
} & (
  | { kind: 'OWN'; staffUserId: string }
  | { kind: 'POOL'; agreementId: string; participantIds: string[] }
);

export const DEFAULT_HISTORY_LIMIT = 30;
const MIN_EXCLUSION_NOTE_LENGTH = 3;

type SettlementPlan = {
  agreementId: string | null;
  filter: Prisma.Sql;
  weights: TipWeight[];
  excludedStaffUserIds: string[];
};

const SETTLEMENT_SELECT = {
  id: true,
  kind: true,
  method: true,
  total: true,
  note: true,
  createdAt: true,
  voidedAt: true,
  voidReason: true,
  createdBy: PERSON_SELECT,
  voidedBy: PERSON_SELECT,
  agreement: { select: { version: true } },
  lines: {
    select: {
      id: true,
      staffUserId: true,
      amount: true,
      acknowledgedAt: true,
      staffUser: PERSON_SELECT,
    },
    orderBy: { staffUserId: 'asc' },
  },
  _count: { select: { payments: true } },
} satisfies Prisma.TipSettlementSelect;

type SettlementRecord = Prisma.TipSettlementGetPayload<{
  select: typeof SETTLEMENT_SELECT;
}>;

export type TipSettlementDto = {
  id: string;
  kind: TipSettlementKind;
  method: TipSettlementMethod;
  total: string;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  agreementVersion: number | null;
  paymentCount: number;
  lines: Array<{
    id: string;
    staffUserId: string;
    name: string | null;
    amount: string;
    acknowledgedAt: string | null;
  }>;
};

export type TipOverviewDto = {
  asOf: string;
  country: string;
  currency: string;
  tipZoneAttribution: boolean;
  people: Array<TipBucket & { staffUserId: string; name: string | null }>;
  pools: Array<TipBucket & { agreement: TipAgreementDto }>;
  unassigned: TipBucket;
};

function toSettlementDto(record: SettlementRecord): TipSettlementDto {
  return {
    id: record.id,
    kind: record.kind as TipSettlementKind,
    method: record.method as TipSettlementMethod,
    total: record.total.toString(),
    note: record.note,
    createdAt: record.createdAt.toISOString(),
    createdByName: personName(record.createdBy),
    voidedAt: record.voidedAt?.toISOString() ?? null,
    voidedByName: personName(record.voidedBy),
    voidReason: record.voidReason,
    agreementVersion: record.agreement?.version ?? null,
    paymentCount: record._count.payments,
    lines: record.lines.map((line) => ({
      id: line.id,
      staffUserId: line.staffUserId,
      name: personName(line.staffUser),
      amount: line.amount.toString(),
      acknowledgedAt: line.acknowledgedAt?.toISOString() ?? null,
    })),
  };
}

function settlementNotFound(): NotFoundException {
  return new NotFoundException({
    message: 'La entrega de propinas no existe.',
    code: 'TIP_SETTLEMENT_NOT_FOUND',
  });
}

@Injectable()
export class TipSettlementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: TipLedgerContextService,
    private readonly cashMovements: CashMovementsService,
  ) {}

  async overview(
    authUser: JwtPayload,
    branchId: string,
    paidUpTo?: string,
  ): Promise<TipOverviewDto> {
    await this.context.access(authUser, branchId, TIP_MANAGER_ROLES);
    const now = new Date();
    const cutoff = paidUpTo ? new Date(paidUpTo) : now;
    const [rules, rows, active] = await Promise.all([
      this.context.rules(branchId),
      loadLedger(this.prisma, branchId, cutoff),
      this.prisma.tipAgreement.findFirst({
        where: { branchId, status: 'ACTIVE' },
        select: { id: true },
      }),
    ]);
    const { own, pools, unassigned } = groupLedger(rows, active?.id ?? null);
    const [staff, agreements] = await Promise.all([
      this.prisma.staffUser.findMany({
        where: { id: { in: [...own.keys()] } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.prisma.tipAgreement.findMany({
        where: { branchId, id: { in: [...pools.keys()] } },
        orderBy: { version: 'desc' },
        select: AGREEMENT_SELECT,
      }),
    ]);
    const names = new Map(
      staff.map((person) => [person.id, personName(person)]),
    );

    return {
      asOf: cutoff.toISOString(),
      country: rules.country,
      currency: rules.currency,
      tipZoneAttribution: rules.tipZoneAttribution,
      people: [...own]
        .map(([staffUserId, list]) => ({
          staffUserId,
          name: names.get(staffUserId) ?? null,
          ...summarizeTips(list, rules, now),
        }))
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'es')),
      pools: agreements.map((agreement) => ({
        ...summarizeTips(pools.get(agreement.id) ?? [], rules, now),
        agreement: toAgreementDto(agreement),
      })),
      unassigned: summarizeTips(unassigned, rules, now),
    };
  }

  async settle(
    authUser: JwtPayload,
    branchId: string,
    input: SettleTipsInput,
    meta: TipRequestMeta,
  ): Promise<TipSettlementDto> {
    const context = await this.context.access(
      authUser,
      branchId,
      TIP_MANAGER_ROLES,
      true,
    );
    const cutoff = new Date(input.paidUpTo);
    const expected = new Prisma.Decimal(input.expectedAmount);

    return this.prisma.$transaction(async (tx) => {
      await lockBranchTips(tx, branchId);

      const { agreementId, filter, weights, excludedStaffUserIds } =
        await this.planSettlement(tx, branchId, input);
      const rows = await this.lockPendingRows(tx, branchId, cutoff, filter);
      const total = rows.reduce(
        (sum, row) => sum.add(row.pending),
        new Prisma.Decimal(0),
      );

      if (rows.length === 0) {
        throw new ConflictException({
          message: 'No hay propinas pendientes de entrega.',
          code: 'TIP_NOTHING_PENDING',
        });
      }

      if (!total.equals(expected)) {
        throw new ConflictException({
          message:
            'El monto pendiente cambió. Revisa el total y vuelve a confirmar.',
          code: 'TIP_AMOUNT_CHANGED',
          amount: total.toString(),
        });
      }

      const lines = splitTip(total, weights);
      const movement =
        input.method === 'CASH_DRAWER'
          ? await this.cashMovements.recordTipMovement(tx, {
              branchId,
              staffUserId: context.staffUserId,
              type: CashMovementType.TIP_PAYOUT,
              amount: total,
              reason: 'Entrega de propinas',
            })
          : null;
      const created = await tx.tipSettlement.create({
        data: {
          branchId,
          kind: input.kind,
          agreementId,
          method: input.method,
          cashMovementId: movement?.id ?? null,
          total,
          note: input.note || null,
          createdByStaffUserId: context.staffUserId,
          payments: {
            createMany: {
              data: rows.map((row) => ({
                paymentId: row.id,
                amount: row.pending,
              })),
            },
          },
          lines: { createMany: { data: lines } },
        },
        select: SETTLEMENT_SELECT,
      });

      await this.context.audit(tx, context, meta, {
        action: 'TIP_SETTLEMENT_CREATED',
        entityType: 'TipSettlement',
        entityId: created.id,
        after: {
          kind: input.kind,
          method: input.method,
          total: total.toString(),
          paidUpTo: cutoff.toISOString(),
          agreementId,
          excludedStaffUserIds,
          cashMovementId: movement?.id ?? null,
          paymentCount: rows.length,
          lines: lines.map((line) => ({
            staffUserId: line.staffUserId,
            amount: line.amount.toString(),
          })),
        },
      });

      return toSettlementDto(created);
    });
  }

  async void(
    authUser: JwtPayload,
    branchId: string,
    settlementId: string,
    reason: string,
    meta: TipRequestMeta,
  ): Promise<TipSettlementDto> {
    const context = await this.context.access(
      authUser,
      branchId,
      TIP_MANAGER_ROLES,
      true,
    );

    return this.prisma.$transaction(async (tx) => {
      await lockBranchTips(tx, branchId);

      const settlement = await tx.tipSettlement.findFirst({
        where: { id: settlementId, branchId },
        select: {
          total: true,
          method: true,
          voidedAt: true,
          cashMovement: { select: { cashSessionId: true } },
        },
      });

      if (!settlement) {
        throw settlementNotFound();
      }

      if (settlement.voidedAt) {
        throw new ConflictException({
          message: 'Esta entrega ya fue anulada.',
          code: 'TIP_SETTLEMENT_ALREADY_VOIDED',
        });
      }

      const reversal =
        settlement.method === 'CASH_DRAWER'
          ? await this.cashMovements.recordTipMovement(tx, {
              branchId,
              staffUserId: context.staffUserId,
              type: CashMovementType.CASH_IN,
              amount: settlement.total,
              reason: 'Anulación de entrega de propinas',
              preferredSessionId: settlement.cashMovement?.cashSessionId,
            })
          : null;
      const updated = await tx.tipSettlement.update({
        where: { id: settlementId },
        data: {
          voidedAt: new Date(),
          voidedByStaffUserId: context.staffUserId,
          voidReason: reason,
        },
        select: SETTLEMENT_SELECT,
      });

      await this.context.audit(tx, context, meta, {
        action: 'TIP_SETTLEMENT_VOIDED',
        entityType: 'TipSettlement',
        entityId: settlementId,
        after: {
          total: settlement.total.toString(),
          reversalCashMovementId: reversal?.id ?? null,
        },
        reason,
      });

      return toSettlementDto(updated);
    });
  }

  async history(
    authUser: JwtPayload,
    branchId: string,
    query: { limit?: number; before?: string },
  ): Promise<{
    settlements: TipSettlementDto[];
    nextBefore: string | null;
  }> {
    await this.context.access(authUser, branchId, TIP_MANAGER_ROLES);
    const limit = query.limit ?? DEFAULT_HISTORY_LIMIT;
    const records = await this.prisma.tipSettlement.findMany({
      where: {
        branchId,
        ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: SETTLEMENT_SELECT,
    });
    const page = records.slice(0, limit);

    return {
      settlements: page.map(toSettlementDto),
      nextBefore:
        records.length > limit
          ? page[page.length - 1].createdAt.toISOString()
          : null,
    };
  }

  async detail(
    authUser: JwtPayload,
    branchId: string,
    settlementId: string,
  ): Promise<
    TipSettlementDto & {
      payments: Array<TipPaymentDetail & { covered: string }>;
    }
  > {
    await this.context.access(authUser, branchId, TIP_MANAGER_ROLES);
    const record = await this.prisma.tipSettlement.findFirst({
      where: { id: settlementId, branchId },
      select: SETTLEMENT_SELECT,
    });

    if (!record) {
      throw settlementNotFound();
    }

    const covered = await this.prisma.tipSettlementPayment.findMany({
      where: { settlementId },
      orderBy: { payment: { paidAt: 'asc' } },
      select: { amount: true, payment: true },
    });

    return {
      ...toSettlementDto(record),
      payments: covered.map((item) => ({
        ...toPaymentDetail(item.payment),
        covered: item.amount.toString(),
      })),
    };
  }

  private async planSettlement(
    tx: Prisma.TransactionClient,
    branchId: string,
    input: SettleTipsInput,
  ): Promise<SettlementPlan> {
    if (input.kind === 'OWN') {
      return {
        agreementId: null,
        filter: OWN_TIPS_SQL(input.staffUserId),
        weights: [
          { staffUserId: input.staffUserId, weight: new Prisma.Decimal(1) },
        ],
        excludedStaffUserIds: [],
      };
    }

    const agreement = await tx.tipAgreement.findFirst({
      where: { id: input.agreementId, branchId },
      select: {
        status: true,
        splitMethod: true,
        members: {
          select: { staffUserId: true, percent: true },
          orderBy: { staffUserId: 'asc' },
        },
      },
    });

    if (!agreement) {
      throw agreementNotFound();
    }

    if (agreement.status === 'PENDING') {
      throw new ConflictException({
        message: 'Este acuerdo todavía no está aceptado por todos.',
        code: 'TIP_AGREEMENT_NOT_ACTIVE',
      });
    }

    const members = new Set(
      agreement.members.map((member) => member.staffUserId),
    );
    const participants = new Set(input.participantIds);

    if (input.participantIds.some((id) => !members.has(id))) {
      throw new BadRequestException({
        message: 'Solo pueden participar integrantes de ese acuerdo.',
        code: 'TIP_PARTICIPANT_NOT_MEMBER',
      });
    }

    const excludedStaffUserIds = [...members].filter(
      (id) => !participants.has(id),
    );

    if (
      excludedStaffUserIds.length > 0 &&
      (input.note?.length ?? 0) < MIN_EXCLUSION_NOTE_LENGTH
    ) {
      throw new BadRequestException({
        message:
          'Explica en la nota por qué hay integrantes del acuerdo que no participan.',
        code: 'TIP_NOTE_REQUIRED',
      });
    }

    return {
      agreementId: input.agreementId,
      filter: POOL_TIPS_SQL(input.agreementId, agreement.status === 'ACTIVE'),
      weights: agreement.members.map((member) => ({
        staffUserId: member.staffUserId,
        weight: !participants.has(member.staffUserId)
          ? new Prisma.Decimal(0)
          : ((agreement.splitMethod === 'PERCENT' ? member.percent : null) ??
            new Prisma.Decimal(1)),
      })),
      excludedStaffUserIds,
    };
  }

  private async lockPendingRows(
    tx: Prisma.TransactionClient,
    branchId: string,
    cutoff: Date,
    filter: Prisma.Sql,
  ): Promise<LedgerRow[]> {
    const read = async () =>
      (await loadLedger(tx, branchId, cutoff, filter)).filter((row) =>
        row.pending.gt(0),
      );
    const candidates = await read();

    if (candidates.length === 0) {
      return [];
    }

    const ids = candidates.map((row) => row.id);

    await tx.$queryRaw(
      Prisma.sql`SELECT 1 FROM payments WHERE id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`,
    );

    const locked = new Set(ids);

    return (await read()).filter((row) => locked.has(row.id));
  }
}
