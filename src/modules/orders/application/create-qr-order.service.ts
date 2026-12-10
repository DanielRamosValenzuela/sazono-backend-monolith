import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  OrderSource,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  TableSessionOpenedBySource,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { safeTimeZone } from '../../../common/time/restaurant-time';
import { lockBill } from '../../billing/application/lock-bill';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import {
  isQrBranchAvailable,
  isQrOrderingEnabled,
} from '../../floor/domain/qr-branch-availability';
import { evaluateQrOrdering } from '../../menus/domain/availability-schedule';
import { ORDER_INCLUDE, QR_ORDER_SELECT, mapQrOrder } from './order-mapper';
import { UNPAID_QR_ORDER_STATUSES } from './cancel-unpaid-qr-order';
import { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';
import { insertOrderItems } from './insert-order-items';
import type {
  CreateQrOrderDto,
  QrOrderResponseDto,
} from '../presentation/http/dto/orders.dto';
import { allocateBillNumber } from '../../billing/application/allocate-bill-number';
import {
  assertSameOrderPayload,
  idempotencyKeyReused,
  isUniqueViolation,
} from './order-idempotency';

const MAX_SESSION_ATTEMPTS = 3;
export const MAX_UNPAID_QR_ORDERS_PER_SESSION = 10;
export const QR_PENDING_ORDERS_LIMIT_CODE = 'QR_PENDING_ORDERS_LIMIT';

class QrSessionClosedError extends Error {}

type ResolvedOrderItems = Awaited<
  ReturnType<OrderableMenuItemResolverService['resolve']>
>;

type QrOrderTable = { id: string; branchId: string };

const isRetryableSessionRace = (error: unknown): boolean =>
  error instanceof QrSessionClosedError || isUniqueViolation(error);

const REPLAY_INCLUDE = {
  ...ORDER_INCLUDE,
  tableSession: { select: { tableId: true } },
} satisfies Prisma.OrderInclude;

type ReplayableOrder = Prisma.OrderGetPayload<{
  include: typeof REPLAY_INCLUDE;
}>;

@Injectable()
export class CreateQrOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orderableMenuItemResolverService: OrderableMenuItemResolverService,
  ) {}
  async execute(
    qrToken: string,
    dto: CreateQrOrderDto,
    idempotencyKey?: string,
  ): Promise<QrOrderResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
      include: {
        branch: {
          include: {
            settings: true,
            restaurant: { select: { status: true, timezone: true } },
          },
        },
      },
    });

    if (
      !table ||
      table.isVirtual ||
      table.status === TableStatus.DISABLED ||
      !isQrBranchAvailable(table.branch)
    ) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const ordering = evaluateQrOrdering({
      manualEnabled: isQrOrderingEnabled(table.branch.settings),
      openingHours: table.branch.settings?.openingHours,
      now: new Date(),
      timeZone: safeTimeZone(table.branch.restaurant.timezone),
    });

    if (!ordering.open) {
      if (idempotencyKey) {
        const existing = await this.findByKey(table.branchId, idempotencyKey);

        if (existing) {
          return this.replay(existing, table.id, dto);
        }
      }

      throw new BadRequestException(
        ordering.closedReason === 'OUTSIDE_HOURS'
          ? {
              code: 'QR_ORDERING_CLOSED',
              reason: 'OUTSIDE_HOURS',
              nextOpenAt: ordering.nextOpenAt?.toISOString() ?? null,
              message:
                'Ahora estamos fuera de horario y no recibimos pedidos por QR.',
            }
          : {
              code: 'QR_ORDERING_CLOSED',
              reason: 'MANUAL',
              message: 'La sucursal no tiene habilitados los pedidos por QR.',
            },
      );
    }

    const [resolveResult, existingResult] = await Promise.allSettled([
      this.orderableMenuItemResolverService.resolve(table.branchId, dto.items),
      idempotencyKey
        ? this.findByKey(table.branchId, idempotencyKey)
        : Promise.resolve(null),
    ]);

    if (existingResult.status === 'rejected') {
      throw existingResult.reason;
    }

    if (existingResult.value) {
      return this.replay(existingResult.value, table.id, dto);
    }

    if (resolveResult.status === 'rejected') {
      throw resolveResult.reason;
    }

    const orderId = await this.createOrderInSession(
      table,
      resolveResult.value,
      dto,
      idempotencyKey,
    );

    const order = await this.prisma.order.findUniqueOrThrow({
      where: {
        id: orderId,
      },
      select: QR_ORDER_SELECT,
    });

    return mapQrOrder(order);
  }

  private async createOrderInSession(
    table: QrOrderTable,
    resolvedItems: ResolvedOrderItems,
    dto: CreateQrOrderDto,
    idempotencyKey?: string,
  ): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction((tx) =>
          this.insertOrder(tx, table, resolvedItems, dto, idempotencyKey),
        );
      } catch (error) {
        if (idempotencyKey && isUniqueViolation(error)) {
          const raced = await this.findByKey(table.branchId, idempotencyKey);

          if (raced) {
            this.assertReplayable(raced, table.id, dto);

            return raced.id;
          }
        }

        if (attempt >= MAX_SESSION_ATTEMPTS || !isRetryableSessionRace(error)) {
          throw error;
        }
      }
    }
  }

  private findByKey(
    branchId: string,
    idempotencyKey: string,
  ): Promise<ReplayableOrder | null> {
    return this.prisma.order.findFirst({
      where: { branchId, idempotencyKey },
      include: REPLAY_INCLUDE,
    });
  }

  private assertReplayable(
    existing: ReplayableOrder,
    tableId: string,
    dto: CreateQrOrderDto,
  ): void {
    if (existing.tableSession.tableId !== tableId) {
      throw idempotencyKeyReused();
    }

    assertSameOrderPayload(existing, dto);
  }

  private replay(
    existing: ReplayableOrder,
    tableId: string,
    dto: CreateQrOrderDto,
  ): QrOrderResponseDto {
    this.assertReplayable(existing, tableId, dto);

    return mapQrOrder(existing);
  }

  private async insertOrder(
    tx: Prisma.TransactionClient,
    table: QrOrderTable,
    resolvedItems: ResolvedOrderItems,
    dto: CreateQrOrderDto,
    idempotencyKey?: string,
  ): Promise<string> {
    const existingSession = await tx.tableSession.findFirst({
      where: {
        tableId: table.id,
        status: {
          in: ACTIVE_TABLE_SESSION_STATUSES,
        },
      },
      include: {
        bill: true,
      },
    });

    let tableSessionId: string;
    let billId: string;

    if (existingSession) {
      if (existingSession.bill) {
        await lockBill(tx, existingSession.bill.id);

        const stillActive = await tx.tableSession.count({
          where: {
            id: existingSession.id,
            tableId: table.id,
            status: {
              in: ACTIVE_TABLE_SESSION_STATUSES,
            },
          },
        });

        if (stillActive === 0) {
          throw new QrSessionClosedError();
        }
      }

      const unpaidOrders = await tx.order.count({
        where: {
          tableSessionId: existingSession.id,
          source: OrderSource.QR,
          status: { in: UNPAID_QR_ORDER_STATUSES },
        },
      });

      if (unpaidOrders >= MAX_UNPAID_QR_ORDERS_PER_SESSION) {
        throw new ConflictException({
          code: QR_PENDING_ORDERS_LIMIT_CODE,
          message: `Esta mesa ya tiene ${MAX_UNPAID_QR_ORDERS_PER_SESSION} pedidos sin pagar. Paga o cancela alguno antes de pedir más.`,
          maxPendingOrders: MAX_UNPAID_QR_ORDERS_PER_SESSION,
        });
      }

      tableSessionId = existingSession.id;
      billId =
        existingSession.bill?.id ??
        (
          await tx.bill.create({
            data: {
              tableSessionId: existingSession.id,
              branchId: table.branchId,
              number: await allocateBillNumber(tx, table.branchId),
              status: BillStatus.OPEN,
            },
          })
        ).id;
    } else {
      const createdSession = await tx.tableSession.create({
        data: {
          tableId: table.id,
          branchId: table.branchId,
          openedBySource: TableSessionOpenedBySource.QR,
        },
      });

      const createdBill = await tx.bill.create({
        data: {
          tableSessionId: createdSession.id,
          branchId: table.branchId,
          number: await allocateBillNumber(tx, table.branchId),
          status: BillStatus.OPEN,
        },
      });

      await tx.table.update({
        where: {
          id: table.id,
        },
        data: {
          status: TableStatus.OCCUPIED,
        },
      });

      tableSessionId = createdSession.id;
      billId = createdBill.id;
    }

    const order = await tx.order.create({
      data: {
        tableSessionId,
        billId,
        branchId: table.branchId,
        source: OrderSource.QR,
        paymentPolicy: PaymentPolicy.PREPAID,
        status: OrderStatus.AWAITING_PAYMENT,
        submittedAt: new Date(),
        notes: dto.notes?.trim() || null,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
    });

    await insertOrderItems(tx, order.id, resolvedItems);

    return order.id;
  }
}
