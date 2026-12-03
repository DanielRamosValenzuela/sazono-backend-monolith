import { Injectable } from '@nestjs/common';
import { OrderStatus, TableSessionStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import { QR_ORDER_SELECT, mapQrOrder } from './order-mapper';
import type { QrOrderResponseDto } from '../presentation/http/dto/orders.dto';

const FINISHED_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
];

@Injectable()
export class ListQrSessionOrdersService {
  constructor(private readonly prisma: PrismaService) {}
  async execute(qrToken: string): Promise<QrOrderResponseDto[]> {
    const session = await findActiveQrSession(this.prisma, qrToken, {
      status: true,
      orders: {
        orderBy: [{ createdAt: 'asc' }],
        select: QR_ORDER_SELECT,
      },
    });

    if (!session) {
      return [];
    }

    const isFinishedParty =
      session.status === TableSessionStatus.PAYMENT_COMPLETED &&
      session.orders.every((order) =>
        FINISHED_ORDER_STATUSES.includes(order.status),
      );

    return isFinishedParty ? [] : session.orders.map(mapQrOrder);
  }
}
