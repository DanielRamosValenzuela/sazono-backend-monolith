import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OrderStatus,
  PaymentAttemptStatus,
  Prisma,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  applyOrderChargeToBill,
  computeOrderChargeDelta,
} from '../../orders/application/apply-order-charge-to-bill';
import {
  ORDER_CREATED_EVENT,
  type OrderCreatedEvent,
} from '../../orders/domain/order-events';
import { routeOrderToStations } from '../../orders/application/route-order-to-stations';
import { enqueueStationTicketPrintsAfterCommit } from '../../printing/application/enqueue-station-ticket-print';
import { applyPaymentToBill } from './apply-payment-to-bill';
import { buildCheckoutFromDto } from './build-checkout-from-dto';
import { ChargePaymentService } from './charge-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { mapPaymentResult } from './payment-result-mapper';
import {
  OFFLINE_PAYMENT_RECORDER,
  type OfflinePaymentRecorderPort,
} from './ports/offline-payment-recorder.port';
import {
  assertNoPaymentInReview,
  holdPendingCharge,
} from './hold-pending-charge';
import { requireSettledCharge } from './require-settled-charge';
import type {
  PayQrOrderDto,
  PaymentResultResponseDto,
} from '../presentation/http/dto/payments.dto';

const PAYABLE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.AWAITING_PAYMENT,
  OrderStatus.PAYMENT_FAILED,
];

@Injectable()
export class PayQrOrderService {
  private readonly logger = new Logger(PayQrOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OFFLINE_PAYMENT_RECORDER)
    private readonly offlinePaymentRecorder: OfflinePaymentRecorderPort,
    private readonly chargePaymentService: ChargePaymentService,
    private readonly finalizePaymentService: FinalizePaymentService,
    private readonly failPaymentService: FailPaymentService,
    private readonly eventEmitter: EventEmitter2,
  ) {}
  async execute(
    qrToken: string,
    orderId: string,
    dto: PayQrOrderDto,
  ): Promise<PaymentResultResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
    });

    if (!table || table.isVirtual || table.status === TableStatus.DISABLED) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const order = await this.prisma.order.findUnique({
      where: {
        id: orderId,
      },
      include: {
        orderItems: true,
        tableSession: true,
        branch: {
          include: {
            restaurant: true,
          },
        },
      },
    });

    if (!order || order.tableSession.tableId !== table.id) {
      throw new NotFoundException(
        'La orden indicada no pertenece a la mesa del QR.',
      );
    }

    if (!PAYABLE_ORDER_STATUSES.includes(order.status)) {
      throw new ConflictException(
        'La orden indicada no esta pendiente de pago.',
      );
    }

    const tipDelta = new Prisma.Decimal(dto.tipAmount ?? 0);

    if (tipDelta.lt(0)) {
      throw new BadRequestException('La propina no puede ser negativa.');
    }

    const checkout = buildCheckoutFromDto(dto);

    await assertNoPaymentInReview(this.prisma, order.billId);

    const orderAmount = await computeOrderChargeDelta(
      this.prisma,
      order.billId,
      order.orderItems.map((item) => ({
        orderItemId: item.id,
        price: item.priceSnapshot,
        quantity: item.quantity,
      })),
    );
    const paidAmount = orderAmount.add(tipDelta);
    const currency = order.branch.restaurant.currency;

    const attempt = await this.prisma.paymentAttempt.create({
      data: {
        orderId: order.id,
        billId: order.billId,
        amount: paidAmount,
        tipAmount: tipDelta,
        provider: this.offlinePaymentRecorder.providerName,
        status: PaymentAttemptStatus.PENDING,
      },
    });

    const charge = await this.chargePaymentService.execute({
      channel: PaymentChannel.QR_ONLINE,
      restaurantId: order.branch.restaurantId,
      attemptId: attempt.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      currency,
      description: `Orden QR ${order.id}`,
      checkout,
    });

    if (charge.kind === 'PENDING') {
      await holdPendingCharge(this.prisma, attempt.id, charge);
    }

    const chargeResult = requireSettledCharge(charge);

    if (!chargeResult.approved) {
      await this.prisma.$transaction(async (tx) => {
        await this.failPaymentService.execute(tx, {
          attemptId: attempt.id,
          providerReference: chargeResult.providerReference,
          failureReason:
            chargeResult.failureReason ?? 'Pago rechazado por el proveedor.',
        });

        await tx.order.update({
          where: {
            id: order.id,
          },
          data: {
            status: OrderStatus.PAYMENT_FAILED,
          },
        });
      });

      throw new ConflictException(
        'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: order.id,
          status: { in: PAYABLE_ORDER_STATUSES },
        },
        data: {
          status: OrderStatus.ROUTED,
        },
      });

      if (claim.count === 0) {
        throw new ConflictException('La orden ya fue pagada o cancelada.');
      }

      const payment = await this.finalizePaymentService.execute(tx, {
        attemptId: attempt.id,
        billId: order.billId,
        amount: paidAmount,
        currency,
        provider: chargeResult.providerName,
        providerReference: chargeResult.providerReference,
        tipAmount: tipDelta,
        method: chargeResult.paymentMethod,
        source: PaymentSource.WEB_QR,
        gatewayMeta: chargeResult.gatewayMeta,
      });

      const chargeItems = order.orderItems.map((item) => ({
        orderItemId: item.id,
        name: item.nameSnapshot,
        price: item.priceSnapshot,
        quantity: item.quantity,
        preparationStationId: item.preparationStationId,
      }));

      await applyOrderChargeToBill(tx, order.billId, chargeItems);

      const billAfterPayment = await applyPaymentToBill(
        tx,
        order.billId,
        paidAmount,
        tipDelta,
      );

      const ticketIds = await routeOrderToStations(
        tx,
        { id: order.id, branchId: order.branchId },
        chargeItems,
      );

      const updatedOrder = await tx.order.findUniqueOrThrow({
        where: {
          id: order.id,
        },
      });

      return { payment, billAfterPayment, updatedOrder, ticketIds };
    });

    await enqueueStationTicketPrintsAfterCommit(this.prisma, result.ticketIds);

    const event: OrderCreatedEvent = {
      orderId: order.id,
      branchId: order.branchId,
    };

    try {
      this.eventEmitter.emit(ORDER_CREATED_EVENT, event);
    } catch (error) {
      this.logger.error(
        `No se pudo emitir ${ORDER_CREATED_EVENT} para la orden ${order.id}.`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    return mapPaymentResult(result.payment, result.billAfterPayment, {
      orderId: result.updatedOrder.id,
      status: result.updatedOrder.status,
    });
  }
}
