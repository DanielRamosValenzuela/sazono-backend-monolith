import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { businessDateKey } from '../../../common/time/restaurant-time';
import { computeVatBreakdown } from '../../billing/domain/tax-policy';
import {
  DailyZPrismaRepository,
  type DailyZCashMovementRecord,
  type DailyZCashSalesRecord,
  type DailyZDiscountRecord,
  type DailyZDocumentRangeRecord,
  type DailyZRefundRecord,
} from '../infrastructure/daily-z.prisma.repository';
import {
  ReportsInsightsPrismaRepository,
  type MethodBreakdownRecord,
} from '../infrastructure/reports-insights.prisma.repository';
import {
  ReportsPrismaRepository,
  type CollectedBillLineRecord,
  type HierarchyLineRecord,
} from '../infrastructure/reports.prisma.repository';
import { buildCashSessionRows, type CashSessionRow } from './cash-session-rows';
import { UNALLOCATED_LABEL, normalizePath } from './hierarchy-tree';
import { ZERO, money, percent, toBillFilter } from './insights-shared';
import { ReportScopeService } from './report-scope.service';
import {
  METHOD_LABELS,
  type MethodKey,
  type ReportScope,
} from './report-types';

export type DailyZMethodRow = {
  method: MethodKey;
  label: string;
  count: number;
  amount: string;
  tip: string;
  collected: string;
};

export type DailyZCategoryRow = {
  category: string;
  amount: string;
  quantity: number;
  share: number;
};

export type DailyZItemRow = {
  name: string;
  quantity: number;
  amount: string;
  share: number;
};

export type DailyZCashRow = {
  staffUserId: string | null;
  name: string | null;
  cashSales: string;
  cashIn: string;
  cashOut: string;
  refundOut: string;
  otherMovements: string;
  expectedCash: string;
};

export type DailyZSales = {
  documents: {
    count: number;
    firstNumber: number | null;
    lastNumber: number | null;
  };
  partialCollections: { bills: number; amount: string };
  netAmount: string;
  exemptAmount: string;
  vatAmount: string;
  total: string;
  tipAmount: string;
  collected: string;
  discounts: string;
  discountCount: number;
  discountsByReason: Array<{
    reasonCode: string;
    count: number;
    amount: string;
  }>;
  discountsByApprover: Array<{
    staffUserId: string | null;
    name: string | null;
    count: number;
    amount: string;
  }>;
};

export type DailyZRefunds = {
  count: number;
  amount: string;
  tipAmount: string;
  consumption: string;
  netAmount: string;
  vatAmount: string;
  pendingCreditNotes: number;
};

export type DailyZAfterRefunds = {
  netAmount: string;
  exemptAmount: string;
  vatAmount: string;
  tipAmount: string;
};

export type DailyZResponse = {
  branchId: string;
  date: string;
  timeZone: string;
  businessDayStartHour: number;
  cashierScoped: boolean;
  sales: DailyZSales | null;
  refunds: DailyZRefunds | null;
  afterRefunds: DailyZAfterRefunds | null;
  byMethod: DailyZMethodRow[];
  byCategory: DailyZCategoryRow[];
  byItem: DailyZItemRow[];
  cashClosing: {
    rows: DailyZCashRow[];
    expectedCash: string;
    sessions: CashSessionRow[];
  };
};

export const DAILY_Z_MAX_ITEMS = 200;
export const DAILY_Z_OTHER_ITEMS_LABEL = '(Otros productos)';

const sum = (values: Prisma.Decimal.Value[]) =>
  values.reduce<Prisma.Decimal>(
    (total, value) => total.add(value),
    new Prisma.Decimal(0),
  );

export function buildDailyZSales(
  methods: MethodBreakdownRecord[],
  range: DailyZDocumentRangeRecord,
  discountRecord: DailyZDiscountRecord | null = null,
): DailyZSales {
  const consumption = sum(methods.map((m) => m.amount));
  const tip = sum(methods.map((m) => m.tip));
  const vat = computeVatBreakdown(consumption);

  return {
    documents: {
      count: range.bills,
      firstNumber: range.first_number,
      lastNumber: range.last_number,
    },
    partialCollections: {
      bills: range.partial_bills ?? 0,
      amount: money(range.partial_amount ?? 0),
    },
    netAmount: money(vat.netAmount),
    exemptAmount: money(vat.exemptAmount),
    vatAmount: money(vat.vatAmount),
    total: money(consumption),
    tipAmount: money(tip),
    collected: money(consumption.add(tip)),
    discounts: money(new Prisma.Decimal(discountRecord?.amount ?? 0)),
    discountCount: discountRecord?.count ?? 0,
    discountsByReason: (discountRecord?.byReason ?? []).map((row) => ({
      ...row,
      amount: money(new Prisma.Decimal(row.amount)),
    })),
    discountsByApprover: (discountRecord?.byApprover ?? []).map((row) => ({
      ...row,
      amount: money(new Prisma.Decimal(row.amount)),
    })),
  };
}

export function buildDailyZRefunds(record: DailyZRefundRecord): DailyZRefunds {
  const amount = new Prisma.Decimal(record.amount);
  const tip = new Prisma.Decimal(record.tip);

  return {
    count: record.refunds,
    amount: money(amount),
    tipAmount: money(tip),
    consumption: money(amount.sub(tip)),
    netAmount: money(record.net),
    vatAmount: money(record.vat),
    pendingCreditNotes: record.pending_credit_notes,
  };
}

export function buildDailyZAfterRefunds(
  sales: DailyZSales,
  refunds: DailyZRefunds,
): DailyZAfterRefunds {
  const vat = computeVatBreakdown(
    new Prisma.Decimal(sales.total).sub(refunds.consumption),
  );

  return {
    netAmount: money(vat.netAmount),
    exemptAmount: money(vat.exemptAmount),
    vatAmount: money(vat.vatAmount),
    tipAmount: money(
      new Prisma.Decimal(sales.tipAmount).sub(refunds.tipAmount),
    ),
  };
}

export function reconcileRefundVat(
  sales: DailyZSales,
  refunds: DailyZRefunds,
  after: DailyZAfterRefunds,
): DailyZRefunds {
  return {
    ...refunds,
    netAmount: money(new Prisma.Decimal(sales.netAmount).sub(after.netAmount)),
    vatAmount: money(new Prisma.Decimal(sales.vatAmount).sub(after.vatAmount)),
  };
}

export function buildDailyZMethods(
  methods: MethodBreakdownRecord[],
): DailyZMethodRow[] {
  return methods.map((record) => {
    const amount = new Prisma.Decimal(record.amount);
    const tip = new Prisma.Decimal(record.tip);

    return {
      method: record.method as MethodKey,
      label: METHOD_LABELS[record.method as MethodKey] ?? record.method,
      count: record.payments,
      amount: money(amount),
      tip: money(tip),
      collected: money(amount.add(tip)),
    };
  });
}

export function allocateCollectedLines(
  lines: CollectedBillLineRecord[],
): HierarchyLineRecord[] {
  const byBill = new Map<string, CollectedBillLineRecord[]>();

  for (const line of lines) {
    byBill.set(line.bill_id, [...(byBill.get(line.bill_id) ?? []), line]);
  }

  const result: HierarchyLineRecord[] = [];

  for (const billLines of byBill.values()) {
    const collected = new Prisma.Decimal(billLines[0].collected);
    const billTotal = sum(billLines.map((line) => line.amount));

    if (billTotal.lte(0) || collected.lte(0)) {
      continue;
    }

    const shares = billLines.map((line) =>
      new Prisma.Decimal(line.amount)
        .mul(collected)
        .div(billTotal)
        .toDecimalPlaces(0),
    );
    const largest = shares.reduce(
      (best, share, index) => (share.gt(shares[best]) ? index : best),
      0,
    );

    shares[largest] = shares[largest].add(collected.sub(sum(shares)));
    billLines.forEach((line, index) => {
      const record: HierarchyLineRecord = {
        category_path: line.category_path,
        item_name: line.item_name,
        station_name: line.station_name,
        amount: shares[index],
        quantity: line.quantity,
        cancelled_quantity: 0,
      };

      if (line.modifiers_amount !== undefined) {
        record.modifiers_amount = modifiersShare(shares[index], line);
      }

      result.push(record);
    });
  }

  return result;
}

function modifiersShare(
  share: Prisma.Decimal,
  line: CollectedBillLineRecord,
): Prisma.Decimal {
  const lineAmount = new Prisma.Decimal(line.amount);
  const modifiers = new Prisma.Decimal(line.modifiers_amount ?? 0);

  if (lineAmount.lte(0) || modifiers.lte(0)) {
    return ZERO;
  }

  return Prisma.Decimal.min(
    share,
    share.mul(modifiers).div(lineAmount).toDecimalPlaces(0),
  );
}

export function withUnallocatedRemainder(
  allocated: HierarchyLineRecord[],
  collectedTotal: Prisma.Decimal.Value,
): HierarchyLineRecord[] {
  const remainder = new Prisma.Decimal(collectedTotal).sub(
    sum(allocated.map((line) => line.amount)),
  );

  if (remainder.isZero()) {
    return allocated;
  }

  return [
    ...allocated,
    {
      category_path: [UNALLOCATED_LABEL],
      item_name: UNALLOCATED_LABEL,
      station_name: '-',
      amount: remainder,
      quantity: 0,
      cancelled_quantity: 0,
    },
  ];
}

export function buildCollectedHierarchyLines(
  lines: CollectedBillLineRecord[],
  collectedTotal: Prisma.Decimal.Value,
  includeModifiers: boolean,
): HierarchyLineRecord[] {
  const withRemainder = withUnallocatedRemainder(
    allocateCollectedLines(lines),
    collectedTotal,
  );

  if (includeModifiers) {
    return withRemainder;
  }

  return withRemainder.map((line) => ({
    ...line,
    amount: new Prisma.Decimal(line.amount).sub(line.modifiers_amount ?? 0),
  }));
}

export function buildDailyZCategories(
  lines: HierarchyLineRecord[],
): DailyZCategoryRow[] {
  const byCategory = new Map<
    string,
    { amount: Prisma.Decimal; quantity: number }
  >();

  for (const line of lines) {
    const category = normalizePath(line.category_path)[0];
    const current = byCategory.get(category) ?? { amount: ZERO, quantity: 0 };

    byCategory.set(category, {
      amount: current.amount.add(line.amount),
      quantity: current.quantity + line.quantity,
    });
  }

  const total = sum([...byCategory.values()].map((entry) => entry.amount));

  return [...byCategory.entries()]
    .map(([category, entry]) => ({
      category,
      amount: money(entry.amount),
      quantity: entry.quantity,
      share: percent(entry.amount, total),
    }))
    .sort(
      (a, b) =>
        Number(b.amount) - Number(a.amount) ||
        a.category.localeCompare(b.category),
    );
}

export function buildDailyZItems(
  lines: HierarchyLineRecord[],
): DailyZItemRow[] {
  const byName = new Map<
    string,
    { amount: Prisma.Decimal; quantity: number }
  >();

  for (const line of lines) {
    const current = byName.get(line.item_name) ?? { amount: ZERO, quantity: 0 };

    byName.set(line.item_name, {
      amount: current.amount.add(line.amount),
      quantity: current.quantity + line.quantity,
    });
  }

  const total = sum([...byName.values()].map((entry) => entry.amount));
  const sorted = [...byName.entries()]
    .map(([name, entry]) => ({ name, ...entry }))
    .sort(
      (a, b) => b.amount.comparedTo(a.amount) || a.name.localeCompare(b.name),
    );
  const kept = sorted.slice(0, DAILY_Z_MAX_ITEMS);
  const rest = sorted.slice(DAILY_Z_MAX_ITEMS);

  if (rest.length > 0) {
    kept.push({
      name: DAILY_Z_OTHER_ITEMS_LABEL,
      amount: sum(rest.map((entry) => entry.amount)),
      quantity: rest.reduce((acc, entry) => acc + entry.quantity, 0),
    });
  }

  return kept.map((entry) => ({
    name: entry.name,
    quantity: entry.quantity,
    amount: money(entry.amount),
    share: percent(entry.amount, total),
  }));
}

type CashAccount = {
  name: string | null;
  cashSales: Prisma.Decimal;
  cashIn: Prisma.Decimal;
  cashOut: Prisma.Decimal;
  refundOut: Prisma.Decimal;
  other: Prisma.Decimal;
};

export function buildDailyZCash(
  sales: DailyZCashSalesRecord[],
  movements: DailyZCashMovementRecord[],
  forcedStaffUserId: string | null = null,
): { rows: DailyZCashRow[]; expectedCash: string } {
  const accounts = new Map<string | null, CashAccount>();
  const account = (id: string | null, name: string | null): CashAccount => {
    const existing = accounts.get(id);

    if (existing) {
      existing.name = existing.name ?? name;
      return existing;
    }

    const created: CashAccount = {
      name,
      cashSales: ZERO,
      cashIn: ZERO,
      cashOut: ZERO,
      refundOut: ZERO,
      other: ZERO,
    };
    accounts.set(id, created);
    return created;
  };

  if (forcedStaffUserId) {
    account(forcedStaffUserId, null);
  }

  for (const record of sales) {
    const entry = account(record.staff_id, record.name);
    entry.cashSales = entry.cashSales.add(record.amount);
  }

  for (const record of movements) {
    const entry = account(record.staff_id, record.name);
    const amount = new Prisma.Decimal(record.amount);

    if (record.type === 'CASH_IN') {
      entry.cashIn = entry.cashIn.add(amount);
    } else if (record.type === 'CASH_OUT') {
      entry.cashOut = entry.cashOut.add(amount);
    } else if (record.type === 'REFUND_OUT') {
      entry.refundOut = entry.refundOut.add(amount);
    } else {
      entry.other = entry.other.add(amount);
    }
  }

  const lines = [...accounts.entries()]
    .map(([staffUserId, entry]) => {
      const expected = sum([
        entry.cashSales,
        entry.cashIn,
        entry.cashOut,
        entry.refundOut,
        entry.other,
      ]);

      return {
        expected,
        row: {
          staffUserId,
          name: entry.name,
          cashSales: money(entry.cashSales),
          cashIn: money(entry.cashIn),
          cashOut: money(entry.cashOut),
          refundOut: money(entry.refundOut),
          otherMovements: money(entry.other),
          expectedCash: money(expected),
        },
      };
    })
    .sort((a, b) => (a.row.name ?? '~').localeCompare(b.row.name ?? '~'));

  return {
    rows: lines.map((line) => line.row),
    expectedCash: money(sum(lines.map((line) => line.expected))),
  };
}

@Injectable()
export class GetDailyZService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly reportsRepository: ReportsPrismaRepository,
    private readonly insightsRepository: ReportsInsightsPrismaRepository,
    private readonly dailyZRepository: DailyZPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    date: string | undefined,
  ): Promise<DailyZResponse> {
    const scope = await this.scopeService.resolve(
      authUser,
      branchId,
      date === undefined ? {} : { from: date, to: date },
      { forCsv: false, defaultToToday: true },
    );

    if (
      scope.from >
      businessDateKey(new Date(), scope.timeZone, scope.businessDayStartHour)
    ) {
      throw new BadRequestException({
        message: 'La fecha no puede ser futura.',
        code: 'INVALID_DATE',
      });
    }

    const base = {
      branchId,
      date: scope.from,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      cashierScoped: scope.cashierScoped,
    };
    const staffUserId = scope.cashierScoped ? scope.cashierId : null;
    const [[cashSales, movements, sessionRecords], collected] =
      await Promise.all([
        Promise.all([
          this.dailyZRepository.findCashSales(
            branchId,
            scope.start,
            scope.end,
            staffUserId,
          ),
          this.dailyZRepository.findCashMovements(
            branchId,
            scope.start,
            scope.end,
            staffUserId,
          ),
          this.dailyZRepository.findCashSessions(
            branchId,
            scope.start,
            scope.end,
            staffUserId,
          ),
        ]),
        scope.cashierScoped ? null : this.loadCollected(scope),
      ]);
    const cashClosing = {
      ...buildDailyZCash(cashSales, movements, staffUserId),
      sessions: buildCashSessionRows(sessionRecords),
    };

    if (collected === null) {
      return {
        ...base,
        sales: null,
        refunds: null,
        afterRefunds: null,
        byMethod: [],
        byCategory: [],
        byItem: [],
        cashClosing,
      };
    }

    const { methods, range, refundRecord, lines, discountRecord } = collected;
    const sales = buildDailyZSales(methods, range, discountRecord);
    const storedRefunds = buildDailyZRefunds(refundRecord);
    const afterRefunds = buildDailyZAfterRefunds(sales, storedRefunds);
    const allocated = withUnallocatedRemainder(
      allocateCollectedLines(lines),
      sales.total,
    );

    return {
      ...base,
      sales,
      refunds: reconcileRefundVat(sales, storedRefunds, afterRefunds),
      afterRefunds,
      byMethod: buildDailyZMethods(methods),
      byCategory: buildDailyZCategories(allocated),
      byItem: buildDailyZItems(allocated),
      cashClosing,
    };
  }

  private async loadCollected(scope: ReportScope) {
    const filter = { ...toBillFilter(scope), cashierId: null, methods: [] };
    const [methods, range, refundRecord, lines, discountRecord] =
      await Promise.all([
        this.insightsRepository.findMethodBreakdown(filter),
        this.dailyZRepository.findDocumentRange(filter),
        this.dailyZRepository.findRefundTotals(
          scope.branchId,
          scope.start,
          scope.end,
        ),
        this.reportsRepository.findCollectedBillLines({
          ...filter,
          includeModifiers: true,
        }),
        this.dailyZRepository.findDiscountTotals(filter),
      ]);

    return { methods, range, refundRecord, lines, discountRecord };
  }
}
