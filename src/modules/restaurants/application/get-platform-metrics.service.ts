import { Injectable } from '@nestjs/common';
import {
  LeadStatus,
  PaymentStatus,
  PlatformFeeStatementStatus,
  Prisma,
  RefundStatus,
  RestaurantStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  DEFAULT_RESTAURANT_TIMEZONE,
  zonedDateKey,
} from '../../../common/time/restaurant-time';
import { shiftPeriod } from '../../platform-billing/domain/fee-calculation';
import type {
  MonthlyPaymentsMetricDto,
  PlatformMetricsResponseDto,
  TopRestaurantMetricDto,
} from '../presentation/http/dto/platform-metrics.dto';

type MonthlyPaymentsRow = {
  month: string;
  amount: Prisma.Decimal | null;
  count: number;
};

type TopRestaurantRow = {
  restaurantId: string;
  name: string;
  amount: Prisma.Decimal | null;
  count: number;
};

const MONTHLY_PAYMENTS_MONTHS = 12;
const TOP_RESTAURANTS_LIMIT = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const BILLED_STATUSES = [
  PlatformFeeStatementStatus.DRAFT,
  PlatformFeeStatementStatus.ISSUED,
  PlatformFeeStatementStatus.PAID,
];

const decimal = (value: Prisma.Decimal | null | undefined): Prisma.Decimal =>
  value ?? new Prisma.Decimal(0);

@Injectable()
export class GetPlatformMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    includePlatformRevenue: boolean,
    now = new Date(),
  ): Promise<PlatformMetricsResponseDto> {
    const currentPeriod = zonedDateKey(now, DEFAULT_RESTAURANT_TIMEZONE).slice(
      0,
      7,
    );
    const months = Array.from({ length: MONTHLY_PAYMENTS_MONTHS }, (_, index) =>
      shiftPeriod(currentPeriod, index + 1 - MONTHLY_PAYMENTS_MONTHS),
    );
    const lastClosedMonthPeriod = shiftPeriod(currentPeriod, -1);
    const monthlyRangeStart = new Date(
      new Date(`${months[0]}-01T00:00:00.000Z`).getTime() - DAY_MS,
    );

    const [
      restaurants,
      activeRestaurants,
      branches,
      staffUsers,
      paymentsAggregate,
      refundsAggregate,
      monthlyRows,
      topRestaurantRows,
      lastClosedMonthFee,
      pendingStatementsCount,
      newLeadsCount,
    ] = await Promise.all([
      this.prisma.restaurant.count(),
      this.prisma.restaurant.count({
        where: {
          status: RestaurantStatus.ACTIVE,
        },
      }),
      this.prisma.branch.count(),
      this.prisma.staffUser.count(),
      this.prisma.payment.aggregate({
        where: {
          status: PaymentStatus.PAID,
        },
        _sum: {
          amount: true,
          tipAmount: true,
        },
        _count: {
          _all: true,
        },
      }),
      this.prisma.refund.aggregate({
        where: {
          status: RefundStatus.SUCCEEDED,
        },
        _sum: {
          amount: true,
          tipAmount: true,
        },
      }),
      this.prisma.$queryRaw<MonthlyPaymentsRow[]>`
        WITH paid AS (
          SELECT
            to_char(p.paid_at AT TIME ZONE r.timezone, 'YYYY-MM') AS month,
            SUM(p.amount - p.tip_amount) AS amount,
            COUNT(p.id)::int AS count
          FROM payments p
          INNER JOIN bills b ON b.id = p.bill_id
          INNER JOIN branches br ON br.id = b.branch_id
          INNER JOIN restaurants r ON r.id = br.restaurant_id
          WHERE p.status = 'PAID'
            AND p.paid_at >= ${monthlyRangeStart}
          GROUP BY 1
        ), refunded AS (
          SELECT
            to_char(rf.completed_at AT TIME ZONE r.timezone, 'YYYY-MM') AS month,
            SUM(rf.amount - rf.tip_amount) AS amount
          FROM refunds rf
          INNER JOIN branches br ON br.id = rf.branch_id
          INNER JOIN restaurants r ON r.id = br.restaurant_id
          WHERE rf.status = 'SUCCEEDED'
            AND rf.completed_at >= ${monthlyRangeStart}
          GROUP BY 1
        )
        SELECT
          COALESCE(paid.month, refunded.month) AS month,
          COALESCE(paid.amount, 0) - COALESCE(refunded.amount, 0) AS amount,
          COALESCE(paid.count, 0) AS count
        FROM paid
        FULL JOIN refunded ON refunded.month = paid.month
        ORDER BY 1
      `,
      this.prisma.$queryRaw<TopRestaurantRow[]>`
        SELECT
          r.id AS "restaurantId",
          r.name AS name,
          paid.amount - COALESCE(refunded.amount, 0) AS amount,
          paid.count AS count
        FROM restaurants r
        INNER JOIN (
          SELECT
            br.restaurant_id,
            SUM(p.amount - p.tip_amount) AS amount,
            COUNT(p.id)::int AS count
          FROM payments p
          INNER JOIN bills b ON b.id = p.bill_id
          INNER JOIN branches br ON br.id = b.branch_id
          WHERE p.status = 'PAID'
          GROUP BY br.restaurant_id
        ) paid ON paid.restaurant_id = r.id
        LEFT JOIN (
          SELECT
            br.restaurant_id,
            SUM(rf.amount - rf.tip_amount) AS amount
          FROM refunds rf
          INNER JOIN branches br ON br.id = rf.branch_id
          WHERE rf.status = 'SUCCEEDED'
          GROUP BY br.restaurant_id
        ) refunded ON refunded.restaurant_id = r.id
        ORDER BY amount DESC
        LIMIT ${TOP_RESTAURANTS_LIMIT}
      `,
      includePlatformRevenue
        ? this.prisma.platformFeeStatement.aggregate({
            where: {
              periodMonth: new Date(
                `${lastClosedMonthPeriod}-01T00:00:00.000Z`,
              ),
              status: { in: BILLED_STATUSES },
            },
            _sum: { feeAmount: true },
          })
        : null,
      includePlatformRevenue
        ? this.prisma.platformFeeStatement.count({
            where: { status: PlatformFeeStatementStatus.ISSUED },
          })
        : null,
      this.prisma.lead.count({ where: { status: LeadStatus.NEW } }),
    ]);

    return {
      totals: {
        restaurants,
        activeRestaurants,
        branches,
        staffUsers,
        paymentsAmount: decimal(paymentsAggregate._sum.amount)
          .minus(decimal(paymentsAggregate._sum.tipAmount))
          .minus(
            decimal(refundsAggregate._sum.amount).minus(
              decimal(refundsAggregate._sum.tipAmount),
            ),
          )
          .toFixed(2),
        paymentsCount: paymentsAggregate._count._all,
        lastClosedMonthPeriod,
        ...(lastClosedMonthFee && pendingStatementsCount !== null
          ? {
              lastClosedMonthFee: decimal(
                lastClosedMonthFee._sum.feeAmount,
              ).toFixed(2),
              pendingStatementsCount,
            }
          : {}),
        newLeadsCount,
      },
      monthlyPayments: this.buildMonthlyPayments(months, monthlyRows),
      topRestaurants: topRestaurantRows.map((row): TopRestaurantMetricDto => ({
        restaurantId: row.restaurantId,
        name: row.name,
        amount: decimal(row.amount).toFixed(2),
        count: row.count,
      })),
    };
  }

  private buildMonthlyPayments(
    months: string[],
    rows: MonthlyPaymentsRow[],
  ): MonthlyPaymentsMetricDto[] {
    const rowsByMonth = new Map(rows.map((row) => [row.month, row]));

    return months.map((month) => {
      const row = rowsByMonth.get(month);

      return {
        month,
        amount: decimal(row?.amount).toFixed(2),
        count: row?.count ?? 0,
      };
    });
  }
}
