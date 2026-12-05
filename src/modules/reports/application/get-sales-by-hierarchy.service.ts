import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ReportsPrismaRepository,
  type HierarchyLineRecord,
} from '../infrastructure/reports.prisma.repository';
import { buildCollectedHierarchyLines } from './get-daily-z.service';
import type { CsvDownload } from './get-sales-by-order.service';
import {
  buildHierarchyView,
  decodeCategoryNodeId,
  normalizePath,
  type HierarchyBreadcrumb,
  type HierarchyGroupBy,
  type HierarchyLine,
  type HierarchyNode,
} from './hierarchy-tree';
import { csvStream, type CsvCell } from './report-csv';
import {
  EN_CSV_HEADERS,
  normalizeReportLocale,
  reportLiterals,
  type ReportLocale,
} from './report-text-en';
import {
  ReportScopeService,
  type ReportScopeQuery,
} from './report-scope.service';
import type { BillFilter } from '../infrastructure/report-sql';
import type { ReportScope } from './report-types';

export type SalesByHierarchyQuery = Pick<
  ReportScopeQuery,
  | 'from'
  | 'to'
  | 'cashierId'
  | 'method'
  | 'waiterId'
  | 'tableId'
  | 'zoneId'
  | 'source'
  | 'timeFrom'
  | 'timeTo'
  | 'weekdays'
  | 'locale'
> & {
  parentId?: string;
  groupBy?: HierarchyGroupBy;
  includeModifiers?: 'true' | 'false';
};

export type SalesByHierarchyResponse = {
  from: string;
  to: string;
  timeZone: string;
  businessDayStartHour: number;
  parentId: string | null;
  breadcrumb: HierarchyBreadcrumb[];
  groupBy: HierarchyGroupBy;
  includeModifiers: boolean;
  nodes: HierarchyNode[];
  totals: { amount: string; quantity: number };
  refunds: { consumption: string; tip: string };
};

export const SALES_BY_HIERARCHY_CSV_HEADERS = [
  'Jerarquía',
  'Tipo',
  'Nivel',
  'Monto',
  'Cantidad',
  'Participación (%)',
  'Anulado',
  'Precio promedio',
];

const PATH_SEPARATOR = ' > ';

export function toHierarchyLines(
  records: HierarchyLineRecord[],
): HierarchyLine[] {
  return records.map((record) => ({
    path: normalizePath(record.category_path),
    itemName: record.item_name,
    stationName: record.station_name,
    amount: record.amount,
    quantity: record.quantity,
    cancelledQuantity: record.cancelled_quantity,
  }));
}

export async function findHierarchyRecords(
  repository: ReportsPrismaRepository,
  filter: BillFilter,
  includeModifiers: boolean,
): Promise<HierarchyLineRecord[]> {
  const [collectedLines, collectedTotal, cancelledLines, refundLines] =
    await Promise.all([
      repository.findCollectedBillLines({
        ...filter,
        includeModifiers: true,
      }),
      repository.findCollectedTotal(filter),
      repository.findCancelledQuantityLines(filter),
      repository.findRefundItemLines({
        ...filter,
        includeModifiers,
      }),
    ]);

  return [
    ...buildCollectedHierarchyLines(
      collectedLines,
      collectedTotal,
      includeModifiers,
    ),
    ...cancelledLines,
    ...refundLines,
  ];
}

function kindLabel(
  node: HierarchyNode,
  groupBy: HierarchyGroupBy,
  locale: ReportLocale,
): string {
  const literals = reportLiterals(locale);

  if (groupBy === 'station') {
    return literals.station;
  }

  return node.kind === 'item' ? literals.product : literals.category;
}

export function hierarchyToCsvRows(
  response: SalesByHierarchyResponse,
  locale: ReportLocale = 'es',
): CsvCell[][] {
  const literals = reportLiterals(locale);
  const formatShare = (share: number): string =>
    share.toFixed(2).replace('.', ',');
  const rows: CsvCell[][] = response.nodes.map((node) => [
    node.path.join(PATH_SEPARATOR),
    kindLabel(node, response.groupBy, locale),
    node.level,
    Number(node.amount),
    node.quantity,
    formatShare(node.share),
    node.cancelledQuantity,
    Number(node.averagePrice),
  ]);

  rows.push([
    literals.total,
    '',
    null,
    Number(response.totals.amount),
    response.totals.quantity,
    '',
    response.nodes.reduce((sum, node) => sum + node.cancelledQuantity, 0),
    '',
  ]);

  rows.push([
    literals.refundsNotAssigned,
    '',
    null,
    Number(response.refunds.consumption),
    null,
    '',
    null,
    '',
  ]);

  return rows;
}

@Injectable()
export class GetSalesByHierarchyService {
  constructor(
    private readonly scopeService: ReportScopeService,
    private readonly reportsRepository: ReportsPrismaRepository,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: SalesByHierarchyQuery,
  ): Promise<SalesByHierarchyResponse> {
    const scope = await this.scopeService.resolve(authUser, branchId, query, {
      forCsv: false,
      fullAccessOnly: true,
    });

    return this.build(scope, query);
  }

  async executeCsv(
    authUser: JwtPayload,
    branchId: string,
    query: SalesByHierarchyQuery,
  ): Promise<CsvDownload> {
    const scope = await this.scopeService.resolve(authUser, branchId, query, {
      forCsv: true,
      fullAccessOnly: true,
    });
    const response = await this.build(scope, query);
    const locale = normalizeReportLocale(query.locale);

    async function* lines(): AsyncGenerator<CsvCell[]> {
      await Promise.resolve();

      for (const row of hierarchyToCsvRows(response, locale)) {
        yield row;
      }
    }

    return {
      filename: `jerarquia-ventas_${branchId}_${scope.from}_${scope.to}.csv`,
      stream: csvStream(
        locale === 'en'
          ? EN_CSV_HEADERS.hierarchy
          : SALES_BY_HIERARCHY_CSV_HEADERS,
        lines(),
      ),
    };
  }

  private async build(
    scope: ReportScope,
    query: SalesByHierarchyQuery,
  ): Promise<SalesByHierarchyResponse> {
    const groupBy = query.groupBy ?? 'category';
    const includeModifiers = query.includeModifiers !== 'false';
    const parentPath =
      groupBy === 'category' && query.parentId
        ? decodeCategoryNodeId(query.parentId)
        : null;
    const filter = {
      ...scope.filters,
      branchId: scope.branchId,
      start: scope.start,
      end: scope.end,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      cashierId: scope.cashierId,
      methods: scope.methods,
    };
    const [records, refunds] = await Promise.all([
      findHierarchyRecords(this.reportsRepository, filter, includeModifiers),
      this.reportsRepository.findPeriodRefundTotals(filter),
    ]);
    const view = buildHierarchyView(
      toHierarchyLines(records),
      groupBy,
      parentPath,
    );

    return {
      from: scope.from,
      to: scope.to,
      timeZone: scope.timeZone,
      businessDayStartHour: scope.businessDayStartHour,
      parentId: parentPath ? (query.parentId ?? null) : null,
      breadcrumb: view.breadcrumb,
      groupBy,
      includeModifiers,
      nodes: view.nodes,
      totals: view.totals,
      refunds: {
        consumption: new Prisma.Decimal(refunds.consumption).toFixed(0),
        tip: new Prisma.Decimal(refunds.tip).toFixed(0),
      },
    };
  }
}
