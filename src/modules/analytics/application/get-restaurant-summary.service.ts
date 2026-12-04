import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  businessDateKey,
  daysBetweenDateKeys,
} from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ReportsInsightsPrismaRepository,
  type KpiTotalsRecord,
  type MethodBreakdownRecord,
  type PeriodBucketRecord,
} from '../../reports/infrastructure/reports-insights.prisma.repository';
import {
  buildDeltas,
  buildKpiBlock,
  previousScope,
} from '../../reports/application/get-summary-kpis.service';
import { buildSalesByMethod } from '../../reports/application/get-sales-by-method.service';
import type { CsvDownload } from '../../reports/application/get-sales-by-order.service';
import {
  percent,
  rowsCsv,
  toBillFilter,
} from '../../reports/application/insights-shared';
import { BranchAnalyticsPrismaRepository } from '../infrastructure/prisma/branch-analytics.prisma.repository';
import {
  CONSOLIDATED_CSV_HEADERS,
  CONSOLIDATED_SUMMARY_CONCURRENCY,
  branchScope,
  mapLimit,
  mergeDaily,
  mergeMethodRecords,
  pickHighlights,
  resolvePeriodKeys,
  sumKpiRecords,
  validateCustomRange,
  type ConsolidatedBranchRow,
  type ConsolidatedLocale,
  type ConsolidatedPeriod,
  type RestaurantSummaryResponse,
} from './restaurant-analytics';
import { RestaurantBranchScopeService } from './restaurant-branch-scope.service';

export type RestaurantSummaryQuery = {
  branchIds?: string[];
  period?: ConsolidatedPeriod;
  from?: string;
  to?: string;
  compare?: 'previous';
  locale?: ConsolidatedLocale;
};

type BranchData = {
  id: string;
  name: string;
  businessDayStartHour: number;
  from: string;
  to: string;
  days: number;
  tables: number;
  totals: KpiTotalsRecord;
  methods: MethodBreakdownRecord[];
  daily: PeriodBucketRecord[];
  previous: KpiTotalsRecord | null;
  previousFrom: string | null;
  previousTo: string | null;
};

const SLOW_MS = 3000;

@Injectable()
export class GetRestaurantSummaryService {
  private readonly logger = new Logger(GetRestaurantSummaryService.name);

  constructor(
    private readonly scopeService: RestaurantBranchScopeService,
    private readonly repository: BranchAnalyticsPrismaRepository,
    private readonly insights: ReportsInsightsPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    query: RestaurantSummaryQuery,
  ): Promise<RestaurantSummaryResponse> {
    return (await this.build(authUser, query, query.compare === 'previous'))
      .response;
  }

  async executeCsv(
    authUser: JwtPayload,
    query: RestaurantSummaryQuery,
  ): Promise<CsvDownload> {
    const { response } = await this.build(authUser, query, false);
    const labels = CONSOLIDATED_CSV_HEADERS[query.locale ?? 'es'];
    const totalNet = new Prisma.Decimal(response.totals.current.netSales);
    const current = response.totals.current;

    return rowsCsv(
      `consolidado_${response.from}_${response.to}.csv`,
      labels.columns,
      [
        ...response.branches.map((row) => [
          row.name,
          row.from,
          row.to,
          Number(row.current.grossSales),
          Number(row.current.refunded),
          Number(row.current.netSales),
          Number(row.current.tips),
          row.current.bills,
          Number(row.current.averageTicket),
          row.current.guests,
          row.current.tablesTurnover === null
            ? null
            : Number(row.current.tablesTurnover),
          row.shareOfNet,
        ]),
        [
          labels.total,
          response.from,
          response.to,
          Number(current.grossSales),
          Number(current.refunded),
          Number(current.netSales),
          Number(current.tips),
          current.bills,
          Number(current.averageTicket),
          current.guests,
          current.tablesTurnover === null
            ? null
            : Number(current.tablesTurnover),
          totalNet.gt(0) ? 100 : 0,
        ],
      ],
    );
  }

  private async build(
    authUser: JwtPayload,
    query: RestaurantSummaryQuery,
    compare: boolean,
  ): Promise<{ response: RestaurantSummaryResponse }> {
    const startedAt = Date.now();
    const custom = query.from !== undefined || query.to !== undefined;

    if (query.period !== undefined && custom) {
      throw new BadRequestException(
        'Usa un período o un rango de fechas, no ambos.',
      );
    }

    if (custom) {
      if (!query.from || !query.to) {
        throw new BadRequestException(
          'Debes indicar "from" y "to" juntos, o ninguno de los dos.',
        );
      }

      validateCustomRange(query.from, query.to);
    }

    const scope = await this.scopeService.resolve(authUser, query.branchIds);
    const now = new Date();
    const ids = scope.branches.map((branch) => branch.id);
    const [tableCounts, fetched] = await Promise.all([
      this.repository.tableCountsByBranch(ids),
      mapLimit(
        scope.branches,
        CONSOLIDATED_SUMMARY_CONCURRENCY,
        async (branch): Promise<BranchData> => {
          const { from, to } =
            custom && query.from && query.to
              ? { from: query.from, to: query.to }
              : resolvePeriodKeys(
                  query.period ?? 'today',
                  businessDateKey(
                    now,
                    branch.clock.timeZone,
                    branch.clock.businessDayStartHour,
                  ),
                );
          const sc = branchScope(branch, from, to);
          const before = compare ? previousScope(sc) : null;
          const [totals, methods, daily, previous] = await Promise.all([
            this.insights.findKpiTotals(toBillFilter(sc)),
            this.insights.findMethodBreakdown(toBillFilter(sc)),
            this.insights.findPeriodBuckets(toBillFilter(sc), 'day'),
            before ? this.insights.findKpiTotals(toBillFilter(before)) : null,
          ]);

          return {
            id: branch.id,
            name: branch.name,
            businessDayStartHour: branch.clock.businessDayStartHour,
            from,
            to,
            days: daysBetweenDateKeys(from, to) + 1,
            tables: 0,
            totals,
            methods,
            daily,
            previous,
            previousFrom: before?.from ?? null,
            previousTo: before?.to ?? null,
          };
        },
      ),
    ]);

    const data = fetched.map((entry) => ({
      ...entry,
      tables: tableCounts.get(entry.id)?.total ?? 0,
    }));
    const response = this.assemble(
      query,
      scope.coversAllBranches,
      scope.branches[0].clock.timeZone,
      custom,
      compare,
      data,
    );
    const elapsed = Date.now() - startedAt;
    const line = `consolidated.summary restaurant=${scope.restaurantId} branches=${data.length} compare=${compare} ms=${elapsed}`;

    if (elapsed > SLOW_MS) {
      this.logger.warn(line);
    } else {
      this.logger.debug(line);
    }

    return { response };
  }

  private assemble(
    query: RestaurantSummaryQuery,
    coversAllBranches: boolean,
    timeZone: string,
    custom: boolean,
    compare: boolean,
    data: BranchData[],
  ): RestaurantSummaryResponse {
    const from = data.reduce(
      (min, d) => (d.from < min ? d.from : min),
      data[0].from,
    );
    const to = data.reduce((max, d) => (d.to > max ? d.to : max), data[0].to);
    const windowsDiffer = data.some(
      (d) => d.from !== data[0].from || d.to !== data[0].to,
    );
    const rows = data.map((d) => ({
      d,
      current: buildKpiBlock(d.totals, d.tables, d.days),
      previous: d.previous ? buildKpiBlock(d.previous, d.tables, d.days) : null,
    }));
    const tableDays = data.reduce((sum, d) => sum + d.tables * d.days, 0);
    const totalsCurrent = buildKpiBlock(
      sumKpiRecords(data.map((d) => d.totals)),
      tableDays,
      1,
    );
    const totalsPrevious =
      compare && data.every((d) => d.previous)
        ? buildKpiBlock(
            sumKpiRecords(data.map((d) => d.previous as KpiTotalsRecord)),
            tableDays,
            1,
          )
        : null;
    const netTotal = new Prisma.Decimal(totalsCurrent.netSales);
    const nets = rows.map((r) => ({
      branchId: r.d.id,
      net: new Prisma.Decimal(r.current.netSales),
    }));
    const branches: ConsolidatedBranchRow[] = rows.map((r) => ({
      branchId: r.d.id,
      name: r.d.name,
      from: r.d.from,
      to: r.d.to,
      businessDayStartHour: r.d.businessDayStartHour,
      current: r.current,
      previous: r.previous,
      delta: r.previous ? buildDeltas(r.current, r.previous) : null,
      methods: buildSalesByMethod(r.d.methods).rows,
      shareOfNet: netTotal.gt(0) ? percent(r.current.netSales, netTotal) : 0,
    }));
    const previousFroms = data.flatMap((d) =>
      d.previousFrom ? [d.previousFrom] : [],
    );
    const previousTos = data.flatMap((d) =>
      d.previousTo ? [d.previousTo] : [],
    );

    return {
      period: custom ? 'custom' : (query.period ?? 'today'),
      from,
      to,
      timeZone,
      windowsDiffer,
      coversAllBranches,
      previousRange:
        compare && previousFroms.length > 0
          ? {
              from: previousFroms.reduce((a, b) => (b < a ? b : a)),
              to: previousTos.reduce((a, b) => (b > a ? b : a)),
            }
          : null,
      branches,
      totals: {
        current: totalsCurrent,
        previous: totalsPrevious,
        delta: totalsPrevious
          ? buildDeltas(totalsCurrent, totalsPrevious)
          : null,
        methods: buildSalesByMethod(
          mergeMethodRecords(data.map((d) => d.methods)),
        ).rows,
        daily: mergeDaily(
          data.map((d) => d.daily),
          from,
          to,
        ),
      },
      highlights: pickHighlights(nets),
    };
  }
}
