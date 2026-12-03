import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderItemStatus,
  OrderStatus,
  Role,
  StationTicketStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ORDER_INCLUDE, mapOrder } from './order-mapper';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type {
  DeliverOrderDto,
  OrderResponseDto,
} from '../presentation/http/dto/orders.dto';

const PARTIAL_DELIVERY_STATUSES: OrderStatus[] = [
  OrderStatus.PARTIALLY_READY,
  OrderStatus.READY,
];

@Injectable()
export class DeliverOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}
  async execute(
    authUser: JwtPayload,
    orderId: string,
    dto?: DeliverOrderDto,
  ): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUnique({
      where: {
        id: orderId,
      },
    });

    if (!order) {
      throw new NotFoundException({
        message: 'La orden indicada no existe.',
        code: 'ORDER_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(authUser, order.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
      Role.WAITER,
      Role.KITCHEN,
      Role.BAR,
    ]);

    if (order.status === OrderStatus.DELIVERED) {
      return this.loadOrder(order.id);
    }

    if (dto?.stationTicketIds?.length) {
      await this.deliverStations(order, dto.stationTicketIds);
      return this.loadOrder(order.id);
    }

    if (order.status !== OrderStatus.READY) {
      throw new ConflictException(
        'Solo se puede entregar una orden cuando todas sus estaciones la marcaron lista.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: order.id,
          status: OrderStatus.READY,
        },
        data: {
          status: OrderStatus.DELIVERED,
        },
      });

      if (claim.count === 0) {
        throw new ConflictException(
          'La orden ya no está lista: fue entregada o anulada mientras la procesabas.',
        );
      }

      await tx.orderItem.updateMany({
        where: {
          orderId: order.id,
          status: {
            not: OrderItemStatus.CANCELLED,
          },
        },
        data: {
          status: OrderItemStatus.DELIVERED,
        },
      });
    });

    return this.loadOrder(order.id);
  }

  private async deliverStations(
    order: { id: string; branchId: string; status: OrderStatus },
    stationTicketIds: string[],
  ): Promise<void> {
    const settings = await this.prisma.branchSettings.findUnique({
      where: { branchId: order.branchId },
      select: { partialDeliveryEnabled: true },
    });

    if (!(settings?.partialDeliveryEnabled ?? true)) {
      throw new ConflictException(
        'La entrega parcial no está activada en esta sucursal.',
      );
    }

    if (!PARTIAL_DELIVERY_STATUSES.includes(order.status)) {
      throw new ConflictException(
        'Solo se pueden entregar estaciones de una orden que tenga estaciones listas.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.order.update({
        where: { id: order.id },
        data: { updatedAt: new Date() },
        select: { status: true },
      });

      if (locked.status === OrderStatus.DELIVERED) {
        return;
      }

      if (!PARTIAL_DELIVERY_STATUSES.includes(locked.status)) {
        throw new ConflictException(
          'Solo se pueden entregar estaciones de una orden que tenga estaciones listas.',
        );
      }

      const tickets = await tx.stationTicket.findMany({
        where: { orderId: order.id, id: { in: stationTicketIds } },
        select: {
          id: true,
          status: true,
          stationTicketItems: { select: { orderItemId: true } },
        },
      });

      if (tickets.length !== stationTicketIds.length) {
        throw new BadRequestException(
          'Alguno de los tickets indicados no pertenece a la orden.',
        );
      }

      if (
        tickets.some((ticket) => ticket.status !== StationTicketStatus.READY)
      ) {
        throw new ConflictException(
          'Solo se pueden entregar tickets que ya están listos.',
        );
      }

      await tx.stationTicketItem.updateMany({
        where: {
          stationTicketId: { in: stationTicketIds },
          status: OrderItemStatus.READY,
        },
        data: { status: OrderItemStatus.DELIVERED },
      });

      await tx.orderItem.updateMany({
        where: {
          id: {
            in: tickets.flatMap((ticket) =>
              ticket.stationTicketItems.map((item) => item.orderItemId),
            ),
          },
          status: OrderItemStatus.READY,
        },
        data: { status: OrderItemStatus.DELIVERED },
      });

      const undelivered = await tx.orderItem.count({
        where: {
          orderId: order.id,
          status: {
            notIn: [OrderItemStatus.DELIVERED, OrderItemStatus.CANCELLED],
          },
        },
      });

      if (undelivered === 0) {
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.DELIVERED },
        });
      }
    });
  }

  private async loadOrder(orderId: string): Promise<OrderResponseDto> {
    const order = await this.prisma.order.findUniqueOrThrow({
      relationLoadStrategy: 'join',
      where: {
        id: orderId,
      },
      include: ORDER_INCLUDE,
    });

    return mapOrder(order);
  }
}
