import { Injectable } from '@nestjs/common';
import {
  MenuStatus,
  PaymentAccountStatus,
  PaymentGatewayProvider,
  Prisma,
  PrinterStatus,
  TaxDocumentStatus,
  TerminalChargeStatus,
} from '@prisma/client';
import { PrismaService } from '../../../../common/prisma/prisma.service';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../../floor/domain/active-table-session-statuses';
import {
  TAX_DOCUMENT_BILL_LABEL_INCLUDE,
  billLabelOf,
} from '../../../tax-documents/application/tax-document-mapper';
import { AUTOMATIC_RETRY_HORIZON_MS } from '../../../tax-documents/domain/retry-policy';
import {
  ATTENTION_SAMPLE_LIMIT,
  STALE_TABLE_SESSION_MINUTES,
  type AttentionCount,
} from '../../domain/attention';

const PROVIDER_NAMES: Record<PaymentGatewayProvider, string> = {
  MERCADO_PAGO: 'Mercado Pago',
  TRANSBANK: 'Transbank',
};

const unique = (values: Array<string | null | undefined>): string[] => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
];

@Injectable()
export class BranchAttentionPrismaRepository {
  constructor(private readonly prisma: PrismaService) {}

  async taxDocumentsFailed(
    branchId: string,
    now: Date,
  ): Promise<AttentionCount> {
    const where: Prisma.TaxDocumentWhereInput = {
      branchId,
      OR: [
        { status: TaxDocumentStatus.REJECTED },
        {
          status: TaxDocumentStatus.PENDING,
          OR: [
            { nextAttemptAt: null },
            {
              createdAt: {
                lt: new Date(now.getTime() - AUTOMATIC_RETRY_HORIZON_MS),
              },
            },
          ],
        },
      ],
    };
    const [count, rows] = await Promise.all([
      this.prisma.taxDocument.count({ where }),
      this.prisma.taxDocument.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: ATTENTION_SAMPLE_LIMIT,
        relationLoadStrategy: 'join',
        include: TAX_DOCUMENT_BILL_LABEL_INCLUDE,
      }),
    ]);

    return {
      count,
      samples: unique(
        rows.map(
          (row) =>
            billLabelOf(row.bill.tableSession) ??
            (row.folio === null ? null : `Folio ${row.folio}`) ??
            'Boleta',
        ),
      ),
    };
  }

  async printersOffline(branchId: string): Promise<AttentionCount> {
    const where: Prisma.PrinterWhereInput = {
      branchId,
      active: true,
      status: { in: [PrinterStatus.OFFLINE, PrinterStatus.ERROR] },
    };
    const [count, rows] = await Promise.all([
      this.prisma.printer.count({ where }),
      this.prisma.printer.findMany({
        where,
        orderBy: { name: 'asc' },
        take: ATTENTION_SAMPLE_LIMIT,
        select: { name: true },
      }),
    ]);

    return { count, samples: rows.map((row) => row.name) };
  }

  async terminalChargesUnknown(branchId: string): Promise<AttentionCount> {
    const where: Prisma.TerminalChargeWhereInput = {
      branchId,
      status: TerminalChargeStatus.UNKNOWN,
    };
    const [count, rows] = await Promise.all([
      this.prisma.terminalCharge.count({ where }),
      this.prisma.terminalCharge.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: ATTENTION_SAMPLE_LIMIT,
        relationLoadStrategy: 'join',
        select: {
          terminal: { select: { name: true } },
          bill: TAX_DOCUMENT_BILL_LABEL_INCLUDE.bill,
        },
      }),
    ]);

    return {
      count,
      samples: unique(
        rows.map(
          (row) => billLabelOf(row.bill.tableSession) ?? row.terminal.name,
        ),
      ),
    };
  }

  async paymentAccountErrors(
    restaurantId: string,
    now: Date,
  ): Promise<AttentionCount> {
    const rows = await this.prisma.restaurantPaymentAccount.findMany({
      where: {
        restaurantId,
        OR: [
          { status: PaymentAccountStatus.ERROR },
          {
            status: PaymentAccountStatus.CONNECTED,
            accessTokenExpiresAt: { lt: now },
          },
        ],
      },
      orderBy: { provider: 'asc' },
      select: { provider: true },
    });

    return {
      count: rows.length,
      samples: rows
        .slice(0, ATTENTION_SAMPLE_LIMIT)
        .map((row) => PROVIDER_NAMES[row.provider]),
    };
  }

  async staleTables(branchId: string, now: Date): Promise<AttentionCount> {
    const where: Prisma.TableSessionWhereInput = {
      branchId,
      isCounter: false,
      status: { in: ACTIVE_TABLE_SESSION_STATUSES },
      openedAt: {
        lt: new Date(now.getTime() - STALE_TABLE_SESSION_MINUTES * 60_000),
      },
    };
    const [count, rows] = await Promise.all([
      this.prisma.tableSession.count({ where }),
      this.prisma.tableSession.findMany({
        where,
        orderBy: { openedAt: 'asc' },
        take: ATTENTION_SAMPLE_LIMIT,
        relationLoadStrategy: 'join',
        select: { table: { select: { name: true } } },
      }),
    ]);

    return { count, samples: rows.map((row) => row.table.name) };
  }

  async unavailableMenuItems(branchId: string): Promise<AttentionCount> {
    const where: Prisma.MenuItemWhereInput = {
      isAvailable: false,
      menuCategory: { menu: { branchId, status: MenuStatus.PUBLISHED } },
    };
    const [count, rows] = await Promise.all([
      this.prisma.menuItem.count({ where }),
      this.prisma.menuItem.findMany({
        where,
        orderBy: { name: 'asc' },
        take: ATTENTION_SAMPLE_LIMIT,
        select: { name: true },
      }),
    ]);

    return { count, samples: rows.map((row) => row.name) };
  }
}
