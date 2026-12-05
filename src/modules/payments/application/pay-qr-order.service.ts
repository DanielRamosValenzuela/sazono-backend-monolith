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
  type Order,
  OrderStatus,
  type Payment,
  Prisma,
  TableStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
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
import {
  applyPaymentToBill,
  type BillAfterPayment,
} from './apply-payment-to-bill';
import { ApprovedChargeCompensationService } from './approved-charge-compensation.service';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';
import { assertQrOrderSessionActive } from './assert-qr-order-session-active';
import { assertTipWithinLimit } from './assert-tip-within-limit';
import { buildCheckoutFromDto } from './build-checkout-from-dto';
import {
  ChargePaymentService,
  type ChargePaymentResult,
} from './charge-payment.service';
import { PaymentChannel } from '../domain/payment-channel';
import { FailPaymentService } from './fail-payment.service';
import {
  FinalizePaymentService,
  PaymentSource,
} from './finalize-payment.service';
import { toBillAfterPayment } from './idempotent-payment';
import {
  evaluateAttemptReplay,
  findAttemptByKey,
} from './payment-attempt-idempotency';
import { mapPaymentResult } from './payment-result-mapper';
import {
  OFFLINE_PAYMENT_RECORDER,
  type OfflinePaymentRecorderPort,
} from './ports/offline-payment-recorder.port';
import {
  assertNoPaymentInReview,
  holdPendingCharge,
} from './hold-pending-charge';
import {
  mapPaymentTransactionError,
  releaseFailedAttempt,
} from './release-failed-attempt';
import { requireSettledCharge } from './require-settled-charge';
import { reservePaymentAttempt } from './reserve-payment-attempt';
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
    private readonly approvedChargeCompensation: ApprovedChargeCompensationService,
  ) {}
  async execute(
    qrToken: string,
    orderId: string,
    dto: PayQrOrderDto,
    idempotencyKey?: string,
  ): Promise<PaymentResultResponseDto> {
    const table = await this.prisma.table.findUnique({
      where: {
        qrToken,
      },
    });

    if (!table || table.isVirtual || table.status === TableStatus.DISABLED) {
      throw new NotFoundException('El QR indicado no esta disponible.');
    }

    const tipDelta = new Prisma.Decimal(dto.tipAmount ?? 0);

    if (tipDelta.lt(0)) {
      throw new BadRequestException('La propina no puede ser negativa.');
    }

    const [order, keyedAttempt] = await Promise.all([
      this.prisma.order.findUnique({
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
      }),
      idempotencyKey
        ? findAttemptByKey(this.prisma, idempotencyKey, { tableId: table.id })
        : null,
    ]);

    if (!order || order.tableSession.tableId !== table.id) {
      throw new NotFoundException(
        'La orden indicada no pertenece a la mesa del QR.',
      );
    }

    const replay = evaluateAttemptReplay(keyedAttempt, {
      tipAmount: tipDelta,
      orderId: order.id,
    });

    if (replay) {
      const paidBill = await this.prisma.bill.findUniqueOrThrow({
        where: { id: order.billId },
      });

      return mapPaymentResult(replay.payment, toBillAfterPayment(paidBill), {
        orderId: order.id,
        status: order.status,
      });
    }

    if (!PAYABLE_ORDER_STATUSES.includes(order.status)) {
      throw new ConflictException(
        'La orden indicada no esta pendiente de pago.',
      );
    }

    assertQrOrderSessionActive(order.tableSession.status);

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
    assertTipWithinLimit(tipDelta, orderAmount);

    const paidAmount = orderAmount.add(tipDelta);
    const currency = order.branch.restaurant.currency;

    const attempt = await reservePaymentAttempt(this.prisma, {
      billId: order.billId,
      orderId: order.id,
      amount: paidAmount,
      tipAmount: tipDelta,
      provider: this.offlinePaymentRecorder.providerName,
      idempotencyKey,
    });

    let charge: ChargePaymentResult | undefined;
    let result:
      | {
          payment: Payment;
          billAfterPayment: BillAfterPayment;
          updatedOrder: Order;
          ticketIds: string[];
        }
      | undefined;

    try {
      charge = await this.chargePaymentService.execute({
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

        throw new ConflictException({
          message:
            'El pago fue rechazado por el proveedor. Puedes reintentarlo.',
          code: 'PAYMENT_REJECTED',
        });
      }

      result = await this.prisma.$transaction(async (tx) => {
        await lockBill(tx, order.billId);
        await assertNoActiveTerminalCharge(tx, order.billId);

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
    } catch (error) {
      await releaseFailedAttempt(this.prisma, {
        attemptId: attempt.id,
        offlineProvider: this.offlinePaymentRecorder.providerName,
        checkout,
        charge,
        error,
        logger: this.logger,
        compensation: {
          service: this.approvedChargeCompensation,
          billId: order.billId,
          restaurantId: order.branch.restaurantId,
          amount: paidAmount,
          currency,
        },
      });

      throw mapPaymentTransactionError(error);
    }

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
