import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TableStatus } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  QR_ORDER_CANCELLED_BY_DINER_REASON,
  QR_ORDER_CANCEL_SELECT,
  cancelUnpaidQrOrder,
  recordQrOrderCancelled,
} from './cancel-unpaid-qr-order';
import { QR_ORDER_SELECT, mapQrOrder } from './order-mapper';
import type { QrOrderResponseDto } from '../presentation/http/dto/orders.dto';

export const QR_ORDER_NOT_CANCELLABLE_CODE = 'ORDER_NOT_CANCELLABLE';
export const QR_ORDER_PAYMENT_IN_PROGRESS_CODE = 'PAYMENT_IN_PROGRESS';

@Injectable()
export class CancelQrOrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async execute(qrToken: string, orderId: string): Promise<QrOrderResponseDto> {
    const order = await this.prisma.order.findFirst({
      where: {
        id: orderId,
        tableSession: {
          table: {
            qrToken,
            isVirtual: false,
            status: { not: TableStatus.DISABLED },
          },
        },
      },
      select: QR_ORDER_CANCEL_SELECT,
    });

    if (!order) {
      throw new NotFoundException(
        'La orden indicada no pertenece a la mesa del QR.',
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const outcome = await cancelUnpaidQrOrder(
        tx,
        order,
        QR_ORDER_CANCELLED_BY_DINER_REASON,
      );

      if (outcome === 'CANCELLED') {
        await recordQrOrderCancelled(this.auditService, tx, order, 'DINER');
      }

      return outcome;
    });

    if (result === 'NOT_UNPAID') {
      throw new ConflictException({
        message:
          'Este pedido ya no se puede cancelar porque no está pendiente de pago.',
        code: QR_ORDER_NOT_CANCELLABLE_CODE,
      });
    }

    if (result === 'PAYMENT_IN_PROGRESS') {
      throw new ConflictException({
        message:
          'Hay un pago en curso para este pedido. Espera a que termine antes de cancelarlo.',
        code: QR_ORDER_PAYMENT_IN_PROGRESS_CODE,
      });
    }

    const cancelled = await this.prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: QR_ORDER_SELECT,
    });

    return mapQrOrder(cancelled);
  }
}
