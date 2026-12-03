import { Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, TableStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { QrOrderPaymentStatusResponseDto } from '../presentation/http/dto/payments.dto';
import {
  isQrOrderSessionActive,
  TABLE_SESSION_CLOSED_MESSAGE,
} from './assert-qr-order-session-active';

const UNPAID_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

@Injectable()
export class GetQrOrderPaymentStatusService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(
    qrToken: string,
    orderId: string,
  ): Promise<QrOrderPaymentStatusResponseDto> {
    const tableFilter = {
      qrToken,
      isVirtual: false,
      status: { not: TableStatus.DISABLED },
    };

    const [order, latestAttempt] = await Promise.all([
      this.prisma.order.findFirst({
        where: {
          id: orderId,
          tableSession: { table: tableFilter },
        },
        select: {
          id: true,
          status: true,
          updatedAt: true,
          tableSession: { select: { status: true } },
        },
      }),
      this.prisma.paymentAttempt.findFirst({
        where: {
          orderId,
        },
        orderBy: {
          createdAt: 'desc',
        },
        include: {
          payment: true,
        },
      }),
    ]);

    if (!order) {
      const table = await this.prisma.table.findFirst({
        where: tableFilter,
        select: { id: true },
      });

      throw new NotFoundException(
        table
          ? 'La orden indicada no pertenece a la mesa del QR.'
          : 'El QR indicado no esta disponible.',
      );
    }

    if (
      UNPAID_ORDER_STATUSES.includes(order.status) &&
      !isQrOrderSessionActive(order.tableSession.status)
    ) {
      return {
        orderId: order.id,
        orderStatus: OrderStatus.CANCELLED,
        attemptStatus: latestAttempt?.status ?? null,
        paymentStatus: latestAttempt?.payment?.status ?? null,
        providerReference: latestAttempt?.providerReference ?? null,
        failureReason: TABLE_SESSION_CLOSED_MESSAGE,
        updatedAt: (latestAttempt?.updatedAt ?? order.updatedAt).toISOString(),
      };
    }

    return {
      orderId: order.id,
      orderStatus: order.status,
      attemptStatus: latestAttempt?.status ?? null,
      paymentStatus: latestAttempt?.payment?.status ?? null,
      providerReference: latestAttempt?.providerReference ?? null,
      failureReason: latestAttempt?.failureReason ?? null,
      updatedAt: (latestAttempt?.updatedAt ?? order.updatedAt).toISOString(),
    };
  }
}
