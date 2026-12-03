import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  BillStatus,
  OrderSource,
  OrderStatus,
  PaymentPolicy,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import { reconcileBillSplit } from '../../payments/application/reconcile-bill-split';
import { applyOrderChargeToBill } from './apply-order-charge-to-bill';
import { ORDER_CREATED_EVENT } from '../domain/order-events';
import type { OrderCreatedEvent } from '../domain/order-events';
import { ORDER_INCLUDE, mapOrder } from './order-mapper';
import { OrderableMenuItemResolverService } from './orderable-menu-item-resolver.service';
import { insertOrderItems } from './insert-order-items';
import { ORDER_TAKING_ROLES } from '../../menus/application/menu-access-roles';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { routeOrderToStations } from './route-order-to-stations';
import type {
  CreateWaiterOrderDto,
  OrderResponseDto,
} from '../presentation/http/dto/orders.dto';
import { allocateBillNumber } from '../../billing/application/allocate-bill-number';
import { lockBill } from '../../billing/application/lock-bill';
import { mapBillLockConflict } from '../../billing/application/map-bill-lock-conflict';
import { enqueueStationTicketPrintsAfterCommit } from '../../printing/application/enqueue-station-ticket-print';

@Injectable()
export class CreateWaiterOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly orderableMenuItemResolverService: OrderableMenuItemResolverService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async execute(
    authUser: JwtPayload,
    dto: CreateWaiterOrderDto,
  ): Promise<OrderResponseDto> {
    const tableSession = await this.prisma.tableSession.findUnique({
      where: {
        id: dto.tableSessionId,
      },
      include: {
        bill: true,
      },
    });

    if (!tableSession) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    if (!ACTIVE_TABLE_SESSION_STATUSES.includes(tableSession.status)) {
      throw new BadRequestException(
        'La sesion indicada no esta activa y no puede recibir ordenes.',
      );
    }

    if (tableSession.bill?.status === BillStatus.PAID) {
      throw new BadRequestException(
        'La cuenta ya fue pagada; no se pueden agregar ordenes. Cierra la mesa.',
      );
    }

    const [accessResult, resolveResult] = await Promise.allSettled([
      this.branchAccessService.ensureAccess(
        authUser,
        tableSession.branchId,
        ORDER_TAKING_ROLES,
      ),
      this.orderableMenuItemResolverService.resolve(
        tableSession.branchId,
        dto.items,
      ),
    ]);

    if (accessResult.status === 'rejected') {
      throw accessResult.reason;
    }

    if (resolveResult.status === 'rejected') {
      throw resolveResult.reason;
    }

    const context = accessResult.value;
    const resolvedItems = resolveResult.value;

    const placed = await mapBillLockConflict(
      this.prisma.$transaction(async (tx) => {
        if (tableSession.bill) {
          await lockBill(tx, tableSession.bill.id);
        }

        const current = await tx.tableSession.findUniqueOrThrow({
          where: { id: tableSession.id },
          select: { status: true, bill: { select: { status: true } } },
        });

        if (!ACTIVE_TABLE_SESSION_STATUSES.includes(current.status)) {
          throw new ConflictException({
            message: 'La mesa se cerró mientras enviabas el pedido.',
            code: 'TABLE_SESSION_NOT_ACTIVE',
          });
        }

        if (current.bill?.status === BillStatus.PAID) {
          throw new BadRequestException(
            'La cuenta ya fue pagada; no se pueden agregar órdenes. Cierra la mesa.',
          );
        }

        const bill =
          tableSession.bill ??
          (await tx.bill.create({
            data: {
              tableSessionId: tableSession.id,
              branchId: tableSession.branchId,
              number: await allocateBillNumber(tx, tableSession.branchId),
              status: BillStatus.OPEN,
            },
          }));

        const order = await tx.order.create({
          data: {
            tableSessionId: tableSession.id,
            billId: bill.id,
            branchId: tableSession.branchId,
            source: OrderSource.WAITER,
            paymentPolicy: PaymentPolicy.POSTPAID,
            status: OrderStatus.ROUTED,
            createdByStaffUserId: context.staffUserId,
            submittedAt: new Date(),
            notes: dto.notes?.trim() || null,
          },
        });

        const orderItemsWithIds = await insertOrderItems(
          tx,
          order.id,
          resolvedItems,
        );

        await applyOrderChargeToBill(tx, bill.id, orderItemsWithIds);
        await reconcileBillSplit(tx, bill.id);
        const ticketIds = await routeOrderToStations(
          tx,
          order,
          orderItemsWithIds,
        );

        return { orderId: order.id, ticketIds };
      }),
    );

    await enqueueStationTicketPrintsAfterCommit(this.prisma, placed.ticketIds);

    const event: OrderCreatedEvent = {
      orderId: placed.orderId,
      branchId: tableSession.branchId,
    };

    this.eventEmitter.emit(ORDER_CREATED_EVENT, event);

    const order = await this.prisma.order.findUniqueOrThrow({
      where: {
        id: placed.orderId,
      },
      include: ORDER_INCLUDE,
    });

    return mapOrder(order);
  }
}
