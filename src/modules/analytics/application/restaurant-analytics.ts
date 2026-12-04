import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  addDaysToDateKey,
  daysBetweenDateKeys,
  isDateKey,
  zonedInstantAt,
} from '../../../common/time/restaurant-time';
import { ZERO } from '../../reports/application/insights-shared';
import type {
  KpiBlock,
  KpiKey,
} from '../../reports/application/get-summary-kpis.service';
import type { SalesByMethodRow } from '../../reports/application/get-sales-by-method.service';
import {
  EMPTY_FILTERS,
  type ReportScope,
} from '../../reports/application/report-types';
import type {
  KpiTotalsRecord,
  MethodBreakdownRecord,
  PeriodBucketRecord,
} from '../../reports/infrastructure/reports-insights.prisma.repository';
import type { AttentionKind } from '../domain/attention';
import type { BranchClock } from '../../reports/application/report-types';

export const CONSOLIDATED_MAX_BRANCHES = 20;
export const CONSOLIDATED_MAX_DAYS = 92;
export const CONSOLIDATED_SUMMARY_CONCURRENCY = 2;
export const CONSOLIDATED_STATUS_CONCURRENCY = 1;
export const CONSOLIDATED_PERIODS = [
  'today',
  'yesterday',
  'last7',
  'last30',
  'thisMonth',
  'lastMonth',
] as const;
export const CONSOLIDATED_COMPARES = ['previous'] as const;
export const CONSOLIDATED_FORMATS = ['json', 'csv'] as const;
export const CONSOLIDATED_LOCALES = ['es', 'en'] as const;
export const BRANCH_IDS_PATTERN =
  /^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})*$/;
export const BRANCH_IDS_MAX_LENGTH = 776;

export type ConsolidatedPeriod = (typeof CONSOLIDATED_PERIODS)[number];
export type ConsolidatedLocale = (typeof CONSOLIDATED_LOCALES)[number];

export const CONSOLIDATED_CSV_HEADERS: Record<
  ConsolidatedLocale,
  { columns: string[]; total: string }
> = {
  es: {
    columns: [
      'Sucursal',
      'Desde',
      'Hasta',
      'Venta bruta',
      'Reembolsado',
      'Venta neta',
      'Propinas',
      'Cuentas',
      'Ticket promedio',
      'Comensales',
      'Rotación de mesas por día',
      'Participación %',
    ],
    total: 'Total',
  },
  en: {
    columns: [
      'Branch',
      'From',
      'To',
      'Gross sales',
      'Refunded',
      'Net sales',
      'Tips',
      'Bills',
      'Average ticket',
      'Guests',
      'Table turnover per day',
      'Share %',
    ],
    total: 'Total',
  },
};

export type KpiDeltaRecord = { absolute: string; percent: number | null };

export type ConsolidatedBranchRow = {
  branchId: string;
  name: string;
  from: string;
  to: string;
  businessDayStartHour: number;
  current: KpiBlock;
  previous: KpiBlock | null;
  delta: Record<KpiKey, KpiDeltaRecord | null> | null;
  methods: SalesByMethodRow[];
  shareOfNet: number;
};

export type ConsolidatedDailyRow = {
  date: string;
  netSales: string;
  bills: number;
};

export type ConsolidatedTotals = {
  current: KpiBlock;
  previous: KpiBlock | null;
  delta: Record<KpiKey, KpiDeltaRecord | null> | null;
  methods: SalesByMethodRow[];
  daily: ConsolidatedDailyRow[];
};

export type RestaurantSummaryResponse = {
  period: string;
  from: string;
  to: string;
  timeZone: string;
  windowsDiffer: boolean;
  coversAllBranches: boolean;
  previousRange: { from: string; to: string } | null;
  branches: ConsolidatedBranchRow[];
  totals: ConsolidatedTotals;
  highlights: { bestBranchId: string | null; worstBranchId: string | null };
};

export type RestaurantStatusAttentionItem = {
  kind: AttentionKind;
  count: number;
};

export type RestaurantStatusBranchRow = {
  branchId: string;
  name: string;
  openSessions: number;
  occupiedTables: number;
  totalTables: number;
  attention: { total: number; items: RestaurantStatusAttentionItem[] };
};

export type RestaurantStatusResponse = {
  generatedAt: string;
  coversAllBranches: boolean;
  paymentAccountErrors: number;
  branches: RestaurantStatusBranchRow[];
  totals: {
    openSessions: number;
    occupiedTables: number;
    totalTables: number;
    attentionTotal: number;
  };
};

export type ConsolidatedBranch = {
  id: string;
  name: string;
  clock: BranchClock;
};

export type ResolvedBranchScope = {
  restaurantId: string;
  coversAllBranches: boolean;
  branches: ConsolidatedBranch[];
};

export function parseBranchIds(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }

  return [
    ...new Set(raw.split(',').map((value) => value.trim().toLowerCase())),
  ];
}

export function resolvePeriodKeys(
  period: ConsolidatedPeriod,
  todayKey: string,
): { from: string; to: string } {
  const monthStart = `${todayKey.slice(0, 7)}-01`;

  switch (period) {
    case 'today':
      return { from: todayKey, to: todayKey };
    case 'yesterday': {
      const day = addDaysToDateKey(todayKey, -1);

      return { from: day, to: day };
    }
    case 'last7':
      return { from: addDaysToDateKey(todayKey, -6), to: todayKey };
    case 'last30':
      return { from: addDaysToDateKey(todayKey, -29), to: todayKey };
    case 'thisMonth':
      return { from: monthStart, to: todayKey };
    case 'lastMonth': {
      const lastDay = addDaysToDateKey(monthStart, -1);

      return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
  }
}

export function validateCustomRange(from: string, to: string): void {
  if (!isDateKey(from) || !isDateKey(to)) {
    throw new BadRequestException(
      'Las fechas deben tener el formato YYYY-MM-DD y ser válidas.',
    );
  }

  if (from > to) {
    throw new BadRequestException('"from" debe ser anterior o igual a "to".');
  }

  if (daysBetweenDateKeys(from, to) + 1 > CONSOLIDATED_MAX_DAYS) {
    throw new BadRequestException(
      `El rango no puede superar ${CONSOLIDATED_MAX_DAYS} días.`,
    );
  }
}

export function branchScope(
  branch: ConsolidatedBranch,
  from: string,
  to: string,
): ReportScope {
  const { timeZone, businessDayStartHour } = branch.clock;

  return {
    branchId: branch.id,
    timeZone,
    businessDayStartHour,
    from,
    to,
    start: zonedInstantAt(from, businessDayStartHour, timeZone),
    end: zonedInstantAt(
      addDaysToDateKey(to, 1),
      businessDayStartHour,
      timeZone,
    ),
    cashierId: null,
    methods: [],
    cashierScoped: false,
    filters: EMPTY_FILTERS,
  };
}

export function sumKpiRecords(records: KpiTotalsRecord[]): KpiTotalsRecord {
  return records.reduce<KpiTotalsRecord>(
    (total, record) => ({
      bills: total.bills + record.bills,
      table_bills: total.table_bills + record.table_bills,
      guests: total.guests + record.guests,
      gross: new Prisma.Decimal(total.gross).add(record.gross),
      tip: new Prisma.Decimal(total.tip).add(record.tip),
      refunded: new Prisma.Decimal(total.refunded).add(record.refunded),
    }),
    {
      bills: 0,
      table_bills: 0,
      guests: 0,
      gross: ZERO,
      tip: ZERO,
      refunded: ZERO,
    },
  );
}

export function mergeMethodRecords(
  lists: MethodBreakdownRecord[][],
): MethodBreakdownRecord[] {
  const merged = new Map<string, MethodBreakdownRecord>();

  for (const record of lists.flat()) {
    const current = merged.get(record.method);

    merged.set(
      record.method,
      current
        ? {
            method: record.method,
            payments: current.payments + record.payments,
            bills: current.bills + record.bills,
            amount: new Prisma.Decimal(current.amount).add(record.amount),
            tip: new Prisma.Decimal(current.tip).add(record.tip),
            refunded: new Prisma.Decimal(current.refunded).add(record.refunded),
          }
        : { ...record },
    );
  }

  return [...merged.values()];
}

export function mergeDaily(
  lists: PeriodBucketRecord[][],
  from: string,
  to: string,
): ConsolidatedDailyRow[] {
  const merged = new Map<string, { net: Prisma.Decimal; bills: number }>();

  for (const record of lists.flat()) {
    const current = merged.get(record.bucket) ?? { net: ZERO, bills: 0 };

    merged.set(record.bucket, {
      net: current.net.add(
        new Prisma.Decimal(record.amount).sub(record.refunded),
      ),
      bills: current.bills + record.bills,
    });
  }

  const days = daysBetweenDateKeys(from, to) + 1;

  return Array.from({ length: days }, (_, index) => {
    const date = addDaysToDateKey(from, index);
    const entry = merged.get(date);

    return {
      date,
      netSales: (entry?.net ?? ZERO).toFixed(0),
      bills: entry?.bills ?? 0,
    };
  });
}

export function pickHighlights(
  rows: { branchId: string; net: Prisma.Decimal }[],
): { bestBranchId: string | null; worstBranchId: string | null } {
  if (rows.length < 2) {
    return { bestBranchId: null, worstBranchId: null };
  }

  let best = rows[0];
  let worst = rows[0];

  for (const row of rows) {
    if (row.net.gt(best.net)) {
      best = row;
    }

    if (row.net.lt(worst.net)) {
      worst = row;
    }
  }

  if (best.net.eq(worst.net)) {
    return { bestBranchId: null, worstBranchId: null };
  }

  return { bestBranchId: best.branchId, worstBranchId: worst.branchId };
}

export function splitAttention(items: { kind: string; count: number }[]): {
  items: RestaurantStatusAttentionItem[];
  paymentAccountErrors: number;
} {
  const paymentAccountErrors =
    items.find((item) => item.kind === 'PAYMENT_ACCOUNT_ERROR')?.count ?? 0;

  return {
    items: items
      .filter((item) => item.kind !== 'PAYMENT_ACCOUNT_ERROR')
      .map((item) => ({ kind: item.kind as AttentionKind, count: item.count })),
    paymentAccountErrors,
  };
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next++;

      try {
        results[index] = await task(items[index]);
      } catch (error) {
        failed = true;

        throw error;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );

  return results;
}
