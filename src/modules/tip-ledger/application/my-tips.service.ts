import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  AGREEMENT_SELECT,
  toAgreementDto,
  type TipAgreementStatus,
} from './tip-agreements.service';
import {
  groupLedger,
  loadLedger,
  summarizeTips,
  toPaymentDetail,
  type LedgerRow,
} from './tip-ledger-rows';
import {
  PERSON_SELECT,
  personName,
  TIP_ANY_STAFF_ROLES,
  TipLedgerContextService,
} from './tip-ledger-support';
import { DEFAULT_HISTORY_LIMIT } from './tip-settlements.service';

const DELIVERY_SELECT = {
  id: true,
  amount: true,
  acknowledgedAt: true,
  settlement: {
    select: {
      id: true,
      kind: true,
      method: true,
      total: true,
      note: true,
      createdAt: true,
      voidedAt: true,
      voidReason: true,
      createdBy: PERSON_SELECT,
      lines: {
        select: { staffUserId: true, amount: true, staffUser: PERSON_SELECT },
        orderBy: { staffUserId: 'asc' },
      },
    },
  },
} satisfies Prisma.TipSettlementLineSelect;

type DeliveryRecord = Prisma.TipSettlementLineGetPayload<{
  select: typeof DELIVERY_SELECT;
}>;

function toDelivery(line: DeliveryRecord) {
  const { settlement } = line;

  return {
    lineId: line.id,
    settlementId: settlement.id,
    kind: settlement.kind,
    method: settlement.method,
    amount: line.amount.toString(),
    settlementTotal: settlement.total.toString(),
    note: settlement.note,
    createdAt: settlement.createdAt.toISOString(),
    deliveredByName: personName(settlement.createdBy),
    voidedAt: settlement.voidedAt?.toISOString() ?? null,
    voidReason: settlement.voidReason,
    acknowledgedAt: line.acknowledgedAt?.toISOString() ?? null,
    participants: settlement.lines.map((item) => ({
      staffUserId: item.staffUserId,
      name: personName(item.staffUser),
      amount: item.amount.toString(),
    })),
  };
}

const toPendingDetail = (row: LedgerRow) => ({
  ...toPaymentDetail(row),
  pending: row.pending.toString(),
});

@Injectable()
export class MyTipsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: TipLedgerContextService,
  ) {}

  async overview(
    authUser: JwtPayload,
    branchId: string,
    query: { limit?: number; before?: string } = {},
  ) {
    const { staffUserId } = await this.context.access(
      authUser,
      branchId,
      TIP_ANY_STAFF_ROLES,
    );
    const now = new Date();
    const limit = query.limit ?? DEFAULT_HISTORY_LIMIT;
    const [rules, rows, agreements, lines] = await Promise.all([
      this.context.rules(branchId),
      loadLedger(this.prisma, branchId, now),
      this.prisma.tipAgreement.findMany({
        where: { branchId, members: { some: { staffUserId } } },
        orderBy: { version: 'desc' },
        select: AGREEMENT_SELECT,
      }),
      this.prisma.tipSettlementLine.findMany({
        where: {
          staffUserId,
          settlement: {
            branchId,
            ...(query.before
              ? { createdAt: { lt: new Date(query.before) } }
              : {}),
          },
        },
        orderBy: [{ settlement: { createdAt: 'desc' } }, { id: 'desc' }],
        take: limit + 1,
        select: DELIVERY_SELECT,
      }),
    ]);
    const find = (status: TipAgreementStatus) => {
      const record = agreements.find((item) => item.status === status);

      return record ? toAgreementDto(record) : null;
    };
    const active = find('ACTIVE');
    const { own, pools } = groupLedger(rows, active?.id ?? null);
    const mine = own.get(staffUserId) ?? [];
    const page = lines.slice(0, limit);

    return {
      staffUserId,
      currency: rules.currency,
      own: {
        ...summarizeTips(mine, rules, now),
        pendingPayments: mine.map(toPendingDetail),
      },
      pools: agreements.flatMap((record) => {
        const pooled = pools.get(record.id);

        return pooled
          ? [
              {
                ...summarizeTips(pooled, rules, now),
                agreement: toAgreementDto(record),
                servedPayments: pooled
                  .filter((row) => row.staffUserId === staffUserId)
                  .map(toPendingDetail),
              },
            ]
          : [];
      }),
      agreements: { active, pending: find('PENDING') },
      deliveries: page.map(toDelivery),
      nextBefore:
        lines.length > limit
          ? page[page.length - 1].settlement.createdAt.toISOString()
          : null,
    };
  }

  async delivery(authUser: JwtPayload, branchId: string, lineId: string) {
    const { staffUserId } = await this.context.access(
      authUser,
      branchId,
      TIP_ANY_STAFF_ROLES,
    );
    const line = await this.findLine(branchId, staffUserId, lineId);
    const covered = await this.prisma.tipSettlementPayment.findMany({
      where: { settlementId: line.settlement.id },
      orderBy: { payment: { paidAt: 'asc' } },
      select: { amount: true, payment: true },
    });

    return {
      ...toDelivery(line),
      payments: covered.map((item) => ({
        ...toPaymentDetail(item.payment),
        covered: item.amount.toString(),
        share: item.amount
          .mul(line.amount)
          .div(line.settlement.total)
          .toDecimalPlaces(2)
          .toString(),
      })),
    };
  }

  async acknowledge(authUser: JwtPayload, branchId: string, lineId: string) {
    const { staffUserId } = await this.context.access(
      authUser,
      branchId,
      TIP_ANY_STAFF_ROLES,
      true,
    );
    const line = await this.findLine(branchId, staffUserId, lineId);

    if (line.settlement.voidedAt) {
      throw new ConflictException({
        message: 'Esta entrega fue anulada.',
        code: 'TIP_SETTLEMENT_ALREADY_VOIDED',
      });
    }

    if (line.amount.isZero()) {
      throw new ConflictException({
        message: 'En esta entrega no recibiste un monto que confirmar.',
        code: 'TIP_NOTHING_TO_ACKNOWLEDGE',
      });
    }

    await this.prisma.tipSettlementLine.updateMany({
      where: { id: lineId, staffUserId, acknowledgedAt: null },
      data: { acknowledgedAt: new Date() },
    });

    return toDelivery(await this.findLine(branchId, staffUserId, lineId));
  }

  private async findLine(
    branchId: string,
    staffUserId: string,
    lineId: string,
  ): Promise<DeliveryRecord> {
    const line = await this.prisma.tipSettlementLine.findFirst({
      where: { id: lineId, staffUserId, settlement: { branchId } },
      select: DELIVERY_SELECT,
    });

    if (!line) {
      throw new NotFoundException({
        message: 'La entrega de propinas no existe.',
        code: 'TIP_DELIVERY_NOT_FOUND',
      });
    }

    return line;
  }
}
