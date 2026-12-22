import {
  BillSplitParticipantStatus,
  BillStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentStatus,
  Prisma,
} from '@prisma/client';
import type { PaymentAttempt } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  type ApprovedChargeCompensationService,
  MANUAL_RECONCILIATION_FAILURE_REASON,
} from './approved-charge-compensation.service';
import {
  AUTO_REFUNDED_FAILURE_REASON,
  UNRECONCILED_APPROVAL_FAILURE_REASON,
} from '../domain/redirect-failure-reasons';
import { ConfirmRedirectPaymentService } from './confirm-redirect-payment.service';
import { FailPaymentService } from './fail-payment.service';
import { FinalizePaymentService } from './finalize-payment.service';
import type { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';
import type { PaymentGatewayResolverPort } from './ports/payment-gateway-resolver.port';
import type { PaymentGatewayPort } from './ports/payment-gateway.port';

jest.mock('../../printing/application/enqueue-station-ticket-print', () => ({
  enqueueStationTicketPrintsAfterCommit: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
  lockAndReadBill: jest.fn(
    (
      tx: { bill: { findUniqueOrThrow: (args: unknown) => unknown } },
      id: string,
    ) => tx.bill.findUniqueOrThrow({ where: { id } }),
  ),
}));
jest.mock('../../billing/application/refresh-bill-discounts', () => ({
  refreshBillDiscounts: jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        new (jest.requireActual<{ Prisma: typeof Prisma }>(
          '@prisma/client',
        ).Prisma.Decimal)(0),
      ),
    ),
}));

jest.mock('./attribute-tip', () => ({
  attributeTip: jest
    .fn()
    .mockResolvedValue({ tipStaffUserId: null, tipAgreementId: null }),
}));
jest.mock('../../billing/application/enqueue-boleta');

describe('ConfirmRedirectPaymentService', () => {
  const attemptFindFirstMock = jest.fn();
  const attemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
  const paymentFindFirstMock = jest.fn();
  const billFindUniqueOrThrowMock = jest.fn();
  const orderFindUniqueMock = jest.fn();
  const billFindUniqueMock = jest.fn();
  const transactionMock = jest.fn();

  const prisma = {
    paymentAttempt: {
      findFirst: attemptFindFirstMock,
      updateMany: attemptUpdateManyMock,
    },
    payment: { findFirst: paymentFindFirstMock },
    bill: {
      findUniqueOrThrow: billFindUniqueOrThrowMock,
      findUnique: billFindUniqueMock,
    },
    order: { findUnique: orderFindUniqueMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const confirmRedirectMock = jest.fn();
  const getPaymentMock = jest.fn();
  const transbankGateway: PaymentGatewayPort = {
    providerName: 'TRANSBANK',
    checkoutMode: 'redirect',
    charge: jest.fn(),
    confirmRedirect: confirmRedirectMock,
    getPayment: getPaymentMock,
  };

  const registryGetMock = jest.fn();
  const registryGetAllMock = jest.fn();
  const paymentGatewayRegistry = {
    get: registryGetMock,
    getAll: registryGetAllMock,
  } as unknown as PaymentGatewayRegistry;

  const resolveAvailableMock = jest.fn();
  const paymentGatewayResolver: PaymentGatewayResolverPort = {
    resolveAvailable: resolveAvailableMock,
    hasConnectedAccount: jest.fn().mockResolvedValue(false),
  };

  const finalizePaymentService = new FinalizePaymentService();
  const failPaymentService = new FailPaymentService();
  const compensationExecuteMock = jest.fn();

  let service: ConfirmRedirectPaymentService;

  function mockSplitApprovalTransaction() {
    transactionMock.mockImplementation(
      (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          billSplitParticipant: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'participant-1',
              billSplitId: 'split-1',
              allocatedAmount: new Prisma.Decimal(11800),
              paidAmount: new Prisma.Decimal(0),
              status: BillSplitParticipantStatus.PENDING,
            }),
            update: jest.fn().mockResolvedValue({}),
            findMany: jest
              .fn()
              .mockResolvedValue([{ status: BillSplitParticipantStatus.PAID }]),
          },
          billSplit: { updateMany: jest.fn().mockResolvedValue({}) },
          paymentAttempt: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          payment: {
            create: jest.fn().mockResolvedValue({
              id: 'payment-9',
              billId: 'bill-1',
              amount: new Prisma.Decimal(11800),
              currency: 'CLP',
              provider: 'TRANSBANK',
              providerReference: 'tbk-token-9',
              status: PaymentStatus.PAID,
              paidAt: new Date('2026-07-27T12:00:00.000Z'),
            }),
          },
          bill: {
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: 'bill-1',
              tableSessionId: 'session-1',
              status: BillStatus.PARTIALLY_PAID,
              subtotalAmount: new Prisma.Decimal(23600),
              discountAmount: new Prisma.Decimal(0),
              tipAmount: new Prisma.Decimal(0),
              taxAmount: new Prisma.Decimal(0),
              totalAmount: new Prisma.Decimal(23600),
              remainingAmount: new Prisma.Decimal(11800),
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          tableSession: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
          $executeRaw: jest.fn().mockResolvedValue(0),
          orderItem: {
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          },
        }),
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    registryGetMock.mockReturnValue(transbankGateway);
    registryGetAllMock.mockReturnValue([transbankGateway]);
    resolveAvailableMock.mockResolvedValue([
      {
        provider: 'TRANSBANK',
        gateway: transbankGateway,
        accountId: 'account-1',
        publicKey: null,
        environment: 'integration',
        checkoutMode: 'redirect',
        displayPriority: 0,
        credentials: { childCommerceCode: '597055555536' },
      },
    ]);
    billFindUniqueMock.mockResolvedValue({
      branch: {
        restaurantId: 'restaurant-1',
        restaurant: { currency: 'CLP' },
      },
    });
    compensationExecuteMock.mockResolvedValue('UNCHANGED');
    service = new ConfirmRedirectPaymentService(
      prisma,
      paymentGatewayRegistry,
      paymentGatewayResolver,
      finalizePaymentService,
      failPaymentService,
      { emit: jest.fn() } as unknown as EventEmitter2,
      {
        execute: compensationExecuteMock,
      } as unknown as ApprovedChargeCompensationService,
    );
  });

  describe('execute', () => {
    it('reports TIMEOUT and touches nothing when neither token_ws nor TBK_TOKEN are present', async () => {
      const result = await service.execute({});

      expect(result.status).toBe('TIMEOUT');
      expect(result.payment).toBeNull();
      expect(attemptFindFirstMock).not.toHaveBeenCalled();
      expect(confirmRedirectMock).not.toHaveBeenCalled();
    });

    it('reports ABORTED and fails the attempt without calling confirmRedirect when only TBK_TOKEN is present', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        amount: new Prisma.Decimal(11800),
        tipAmount: new Prisma.Decimal(0),
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.PENDING,
        failureReason: null,
      });

      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn();
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.execute({ tbkToken: 'tbk-token-1' });

      expect(result.status).toBe('ABORTED');
      expect(confirmRedirectMock).not.toHaveBeenCalled();
      expect(txAttemptUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'attempt-1', status: PaymentAttemptStatus.PENDING },
          data: expect.objectContaining({
            status: PaymentAttemptStatus.FAILED,
          }),
        }),
      );
      expect(txOrderUpdateManyMock).not.toHaveBeenCalled();
    });

    it('reports ABORTED without touching the database when no attempt matches TBK_TOKEN', async () => {
      attemptFindFirstMock.mockResolvedValue(null);

      const result = await service.execute({ tbkToken: 'unknown-token' });

      expect(result.status).toBe('ABORTED');
      expect(transactionMock).not.toHaveBeenCalled();
    });
  });

  describe('confirming token_ws for a QR order attempt', () => {
    const orderAttempt = {
      id: 'attempt-1',
      orderId: 'order-1',
      billId: 'bill-1',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(11800),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-1',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
    };

    it('finalizes the payment, charges the bill and routes the order to stations when approved', async () => {
      attemptFindFirstMock.mockResolvedValue(orderAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-1',
        rawStatus: 'AUTHORIZED',
        rawStatusDetail: '0',
      });

      const txOrderFindUniqueMock = jest.fn().mockResolvedValue({
        id: 'order-1',
        branchId: 'branch-1',
        status: OrderStatus.AWAITING_PAYMENT,
        orderItems: [
          {
            id: 'order-item-1',
            nameSnapshot: 'Pisco Sour',
            priceSnapshot: new Prisma.Decimal(5900),
            quantity: 2,
            preparationStationId: 'station-bar',
          },
        ],
      });
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txPaymentCreateMock = jest.fn().mockResolvedValue({
        id: 'payment-1',
        billId: 'bill-1',
        amount: new Prisma.Decimal(11800),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      const txBillFindUniqueOrThrowMock = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'bill-1',
          tableSessionId: 'session-1',
          status: BillStatus.OPEN,
          subtotalAmount: new Prisma.Decimal(0),
          discountAmount: new Prisma.Decimal(0),
          tipAmount: new Prisma.Decimal(0),
          taxAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(0),
          remainingAmount: new Prisma.Decimal(0),
        })
        .mockResolvedValueOnce({
          id: 'bill-1',
          tableSessionId: 'session-1',
          status: BillStatus.OPEN,
          subtotalAmount: new Prisma.Decimal(11800),
          discountAmount: new Prisma.Decimal(0),
          tipAmount: new Prisma.Decimal(0),
          taxAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(11800),
          remainingAmount: new Prisma.Decimal(11800),
        });
      const txBillItemCreateManyMock = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      const txBillUpdateMock = jest.fn().mockResolvedValue({});
      const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txStationTicketCreateMock = jest.fn().mockResolvedValue({});
      const txOrderUpdateMock = jest.fn().mockResolvedValue({
        id: 'order-1',
        status: OrderStatus.ROUTED,
      });

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            order: {
              findUnique: txOrderFindUniqueMock,
              update: txOrderUpdateMock,
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            payment: { create: txPaymentCreateMock },
            bill: {
              findUniqueOrThrow: txBillFindUniqueOrThrowMock,
              update: txBillUpdateMock,
            },
            billItem: { createMany: txBillItemCreateManyMock },
            tableSession: { updateMany: txSessionUpdateManyMock },
            $executeRaw: jest.fn().mockResolvedValue(0),
            orderItem: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            stationTicket: { createMany: txStationTicketCreateMock },
            stationTicketItem: {
              createMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(confirmRedirectMock).toHaveBeenCalledWith('tbk-token-1', {
        childCommerceCode: '597055555536',
      });
      expect(result.status).toBe('APPROVED');
      expect(result.payment?.order?.status).toBe(OrderStatus.ROUTED);
      expect(result.payment?.bill.status).toBe(BillStatus.PAID);
      expect(txStationTicketCreateMock).toHaveBeenCalledTimes(1);
      expect(txSessionUpdateManyMock).toHaveBeenCalled();
    });

    it('marks the order PAYMENT_FAILED and does not call confirmRedirect again when the gateway rejects', async () => {
      attemptFindFirstMock.mockResolvedValue(orderAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'REJECTED',
        providerReference: 'tbk-token-1',
        failureReason: 'El medio de pago rechazo el cobro, intenta con otro.',
      });

      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(result.status).toBe('REJECTED');
      expect(result.payment).toBeNull();
      expect(txOrderUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'order-1',
            status: {
              in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
            },
          },
          data: { status: OrderStatus.PAYMENT_FAILED },
        }),
      );
    });
  });

  describe('confirming token_ws for a bill split participant attempt', () => {
    const splitAttempt = {
      id: 'attempt-2',
      orderId: null,
      billId: 'bill-1',
      billSplitParticipantId: 'participant-1',
      amount: new Prisma.Decimal(6900),
      tipAmount: new Prisma.Decimal(900),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-2',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
    };

    it('updates the participant paidAmount/status and the split status when approved', async () => {
      attemptFindFirstMock.mockResolvedValue(splitAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-2',
      });

      const txParticipantFindUniqueMock = jest.fn().mockResolvedValue({
        id: 'participant-1',
        billSplitId: 'split-1',
        allocatedAmount: new Prisma.Decimal(6000),
        paidAmount: new Prisma.Decimal(0),
        status: BillSplitParticipantStatus.PENDING,
      });
      const txParticipantUpdateMock = jest.fn().mockResolvedValue({});
      const txBillSplitParticipantFindManyMock = jest
        .fn()
        .mockResolvedValue([{ status: BillSplitParticipantStatus.PAID }]);
      const txBillSplitUpdateMock = jest.fn().mockResolvedValue({});
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txPaymentCreateMock = jest.fn().mockResolvedValue({
        id: 'payment-2',
        billId: 'bill-1',
        amount: new Prisma.Decimal(6900),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-2',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      const txBillFindUniqueOrThrowMock = jest.fn().mockResolvedValue({
        id: 'bill-1',
        tableSessionId: 'session-1',
        status: BillStatus.PARTIALLY_PAID,
        subtotalAmount: new Prisma.Decimal(23600),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(900),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(24500),
        remainingAmount: new Prisma.Decimal(6900),
      });
      const txBillUpdateMock = jest.fn().mockResolvedValue({});
      const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 0 });

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            billSplitParticipant: {
              findUnique: txParticipantFindUniqueMock,
              update: txParticipantUpdateMock,
              findMany: txBillSplitParticipantFindManyMock,
            },
            billSplit: { updateMany: txBillSplitUpdateMock },
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            payment: { create: txPaymentCreateMock },
            bill: {
              findUniqueOrThrow: txBillFindUniqueOrThrowMock,
              update: txBillUpdateMock,
            },
            tableSession: { updateMany: txSessionUpdateManyMock },
            $executeRaw: jest.fn().mockResolvedValue(0),
            orderItem: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-2' });

      expect(result.status).toBe('APPROVED');
      expect(txParticipantUpdateMock).toHaveBeenCalledWith({
        where: { id: 'participant-1' },
        data: {
          paidAmount: new Prisma.Decimal(6000),
          status: BillSplitParticipantStatus.PAID,
        },
      });
      expect(txBillSplitUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'split-1', status: { not: 'CANCELLED' } },
          data: { status: 'PAID' },
        }),
      );
    });
  });

  describe('confirming a captured payment over an abandoned bill', () => {
    it('registers the payment, keeps the bill abandoned with a zero balance and audits instead of failing', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-3',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        amount: new Prisma.Decimal(6900),
        tipAmount: new Prisma.Decimal(0),
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-3',
        status: PaymentAttemptStatus.PENDING,
        failureReason: null,
      });
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-3',
      });

      const txPaymentCreateMock = jest.fn().mockResolvedValue({
        id: 'payment-3',
        billId: 'bill-1',
        amount: new Prisma.Decimal(6900),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-3',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      const txBillUpdateMock = jest.fn().mockResolvedValue({
        branchId: 'branch-1',
        branch: { restaurantId: 'restaurant-1' },
      });
      const txAuditCreateMock = jest.fn().mockResolvedValue({});
      const txExecuteRawMock = jest.fn().mockResolvedValue(0);

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            payment: { create: txPaymentCreateMock },
            bill: {
              findUniqueOrThrow: jest.fn().mockResolvedValue({
                id: 'bill-1',
                tableSessionId: 'session-1',
                status: BillStatus.ABANDONED,
                subtotalAmount: new Prisma.Decimal(2000),
                discountAmount: new Prisma.Decimal(0),
                tipAmount: new Prisma.Decimal(0),
                taxAmount: new Prisma.Decimal(0),
                totalAmount: new Prisma.Decimal(2000),
                remainingAmount: new Prisma.Decimal(2000),
              }),
              update: txBillUpdateMock,
            },
            billSplit: { findFirst: jest.fn().mockResolvedValue(null) },
            auditLog: { create: txAuditCreateMock },
            tableSession: { updateMany: jest.fn() },
            $executeRaw: txExecuteRawMock,
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-3' });

      expect(result.status).toBe('APPROVED');
      expect(txPaymentCreateMock).toHaveBeenCalledTimes(1);
      const data = (
        txBillUpdateMock.mock.calls[0] as [{ data: Record<string, unknown> }]
      )[0].data;
      expect(data).not.toHaveProperty('status');
      expect(data.remainingAmount).toEqual(new Prisma.Decimal(0));
      expect(txExecuteRawMock).not.toHaveBeenCalled();
      expect(txAuditCreateMock).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'PAYMENT_ON_RESOLVED_BILL',
          entityId: 'bill-1',
        }),
      });
    });
  });

  describe('idempotency', () => {
    it('reuses the already-finalized payment without calling confirmRedirect again', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        amount: new Prisma.Decimal(11800),
        tipAmount: new Prisma.Decimal(0),
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
      });
      paymentFindFirstMock.mockResolvedValue({
        id: 'payment-1',
        billId: 'bill-1',
        amount: new Prisma.Decimal(11800),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      billFindUniqueOrThrowMock.mockResolvedValue({
        id: 'bill-1',
        status: BillStatus.PAID,
        subtotalAmount: new Prisma.Decimal(11800),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(11800),
        remainingAmount: new Prisma.Decimal(0),
      });
      orderFindUniqueMock.mockResolvedValue(null);

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(result.status).toBe('APPROVED');
      expect(result.payment?.paymentId).toBe('payment-1');
      expect(confirmRedirectMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('finds the payment of a SUCCEEDED attempt by provider and reference even when payment_attempt_id is null', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        amount: new Prisma.Decimal(11800),
        tipAmount: new Prisma.Decimal(0),
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
      });
      paymentFindFirstMock.mockImplementation(
        (args: { where: Record<string, unknown> }) =>
          Promise.resolve(
            args.where.providerReference === 'tbk-token-1' &&
              args.where.provider === 'TRANSBANK' &&
              args.where.paymentAttemptId === undefined
              ? {
                  id: 'payment-1',
                  billId: 'bill-1',
                  paymentAttemptId: null,
                  amount: new Prisma.Decimal(11800),
                  currency: 'CLP',
                  provider: 'TRANSBANK',
                  providerReference: 'tbk-token-1',
                  status: PaymentStatus.PAID,
                  paidAt: new Date('2026-07-27T12:00:00.000Z'),
                }
              : null,
          ),
      );
      billFindUniqueOrThrowMock.mockResolvedValue({
        id: 'bill-1',
        status: BillStatus.PAID,
        subtotalAmount: new Prisma.Decimal(11800),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(11800),
        remainingAmount: new Prisma.Decimal(0),
      });
      orderFindUniqueMock.mockResolvedValue(null);

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(result.status).toBe('APPROVED');
      expect(result.failureCode).toBeUndefined();
      expect(result.payment?.paymentId).toBe('payment-1');
      expect(paymentFindFirstMock).toHaveBeenCalledWith({
        where: { provider: 'TRANSBANK', providerReference: 'tbk-token-1' },
      });
      expect(confirmRedirectMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('falls back to payment_attempt_id when the attempt has no providerReference', async () => {
      paymentFindFirstMock.mockResolvedValue(null);

      const reusable = service as unknown as {
        reuseResolvedAttempt: (attempt: unknown) => Promise<unknown>;
      };
      const result = await reusable.reuseResolvedAttempt({
        id: 'attempt-1',
        provider: 'TRANSBANK',
        providerReference: null,
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
      });

      expect(paymentFindFirstMock).toHaveBeenCalledWith({
        where: { paymentAttemptId: 'attempt-1' },
      });
      expect(result).toEqual({
        status: 'REJECTED',
        payment: null,
        failureReason: 'El pago fue rechazado por el proveedor.',
      });
    });

    it('reports REJECTED when a SUCCEEDED attempt has no payment at all, as before', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
      });
      paymentFindFirstMock.mockResolvedValue(null);

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureCode).toBe('PAYMENT_REJECTED');
    });

    it('answers APPROVED to both of two simultaneous reloads without writing anything', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.SUCCEEDED,
        failureReason: null,
      });
      paymentFindFirstMock.mockResolvedValue({
        id: 'payment-1',
        billId: 'bill-1',
        amount: new Prisma.Decimal(11800),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      billFindUniqueOrThrowMock.mockResolvedValue({
        id: 'bill-1',
        status: BillStatus.PAID,
        subtotalAmount: new Prisma.Decimal(11800),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(11800),
        remainingAmount: new Prisma.Decimal(0),
      });
      orderFindUniqueMock.mockResolvedValue(null);

      const [first, second] = await Promise.all([
        service.execute({ tokenWs: 'tbk-token-1' }),
        service.execute({ tokenWs: 'tbk-token-1' }),
      ]);

      expect(first.status).toBe('APPROVED');
      expect(second.status).toBe('APPROVED');
      expect(transactionMock).not.toHaveBeenCalled();
      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
    });

    it('reuses a previously-failed attempt as REJECTED without calling confirmRedirect again', async () => {
      attemptFindFirstMock.mockResolvedValue({
        id: 'attempt-1',
        orderId: null,
        billId: 'bill-1',
        billSplitParticipantId: null,
        amount: new Prisma.Decimal(11800),
        tipAmount: new Prisma.Decimal(0),
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-1',
        status: PaymentAttemptStatus.FAILED,
        failureReason: 'El cliente cancelo el pago en la pasarela.',
      });

      const result = await service.execute({ tokenWs: 'tbk-token-1' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureReason).toBe(
        'El cliente cancelo el pago en la pasarela.',
      );
      expect(confirmRedirectMock).not.toHaveBeenCalled();
    });
  });

  describe('reconcilePendingAttempt', () => {
    const pendingOrderAttempt = {
      id: 'attempt-5',
      orderId: 'order-5',
      billId: 'bill-5',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(11800),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-5',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
    } as unknown as PaymentAttempt;

    it('fails the attempt and marks the order PAYMENT_FAILED without calling getPayment when no adapter is registered', async () => {
      registryGetMock.mockReturnValue(undefined);
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.reconcilePendingAttempt(pendingOrderAttempt);

      expect(result).toEqual({
        kind: 'REJECTED',
        failureReason:
          'La pasarela de pago de este intento ya no esta registrada.',
      });
      expect(getPaymentMock).not.toHaveBeenCalled();
      expect(txOrderUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'order-5',
            status: {
              in: [OrderStatus.AWAITING_PAYMENT, OrderStatus.PAYMENT_FAILED],
            },
          },
          data: { status: OrderStatus.PAYMENT_FAILED },
        }),
      );
    });

    it('fails the attempt without calling getPayment when the attempt has no providerReference', async () => {
      const attemptWithoutReference = {
        ...pendingOrderAttempt,
        providerReference: null,
      } as unknown as PaymentAttempt;
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.reconcilePendingAttempt(
        attemptWithoutReference,
      );

      expect(result.kind).toBe('REJECTED');
      expect(getPaymentMock).not.toHaveBeenCalled();
    });

    it('looks up an attempt without providerReference by its id when the gateway supports it and keeps it PENDING when nothing is found', async () => {
      const findByExternalReferenceMock = jest.fn().mockResolvedValue(null);
      registryGetMock.mockReturnValue({
        ...transbankGateway,
        findByExternalReference: findByExternalReferenceMock,
      });

      const result = await service.reconcilePendingAttempt(
        { ...pendingOrderAttempt, providerReference: null },
        { rejectWhenMissingAtProvider: false },
      );

      expect(findByExternalReferenceMock).toHaveBeenCalledWith(
        'attempt-5',
        expect.anything(),
      );
      expect(getPaymentMock).not.toHaveBeenCalled();
      expect(result).toEqual({ kind: 'STILL_PENDING' });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('fails the attempt with a clear reason when Transbank has no record of the transaction', async () => {
      getPaymentMock.mockResolvedValue(null);
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.reconcilePendingAttempt(pendingOrderAttempt);

      expect(getPaymentMock).toHaveBeenCalledWith('tbk-token-5', {
        childCommerceCode: '597055555536',
      });
      expect(result).toEqual({
        kind: 'REJECTED',
        failureReason:
          'La pasarela de pago no tiene un registro de esta transaccion. El intento se marca como fallido.',
      });
      expect(txOrderUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: OrderStatus.PAYMENT_FAILED },
        }),
      );
    });

    it('keeps the attempt PENDING instead of failing it when the provider lookup returns nothing and rejectWhenMissingAtProvider is false', async () => {
      getPaymentMock.mockResolvedValue(null);

      const result = await service.reconcilePendingAttempt(
        pendingOrderAttempt,
        { rejectWhenMissingAtProvider: false },
      );

      expect(result).toEqual({ kind: 'STILL_PENDING' });
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it.each(['refunded', 'charged_back'])(
      'never finalizes or fails the attempt when the provider reports %s',
      async (rawStatus) => {
        getPaymentMock.mockResolvedValue({
          providerReference: 'tbk-token-5',
          outcome: 'PENDING',
          rawStatus,
        });

        const result =
          await service.reconcilePendingAttempt(pendingOrderAttempt);

        expect(result).toEqual({ kind: 'STILL_PENDING' });
        expect(transactionMock).not.toHaveBeenCalled();
      },
    );

    it('approves and finalizes the order exactly like the normal confirmation flow when Transbank reports AUTHORIZED late', async () => {
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-5',
        outcome: 'APPROVED',
        rawStatus: 'AUTHORIZED',
        rawStatusDetail: '0',
      });

      const txOrderFindUniqueMock = jest.fn().mockResolvedValue({
        id: 'order-5',
        branchId: 'branch-1',
        status: OrderStatus.AWAITING_PAYMENT,
        orderItems: [
          {
            id: 'order-item-1',
            nameSnapshot: 'Pisco Sour',
            priceSnapshot: new Prisma.Decimal(5900),
            quantity: 2,
            preparationStationId: 'station-bar',
          },
        ],
      });
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txPaymentCreateMock = jest.fn().mockResolvedValue({
        id: 'payment-5',
        billId: 'bill-5',
        amount: new Prisma.Decimal(11800),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-5',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      const txBillFindUniqueOrThrowMock = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'bill-5',
          tableSessionId: 'session-5',
          status: BillStatus.OPEN,
          subtotalAmount: new Prisma.Decimal(0),
          discountAmount: new Prisma.Decimal(0),
          tipAmount: new Prisma.Decimal(0),
          taxAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(0),
          remainingAmount: new Prisma.Decimal(0),
        })
        .mockResolvedValueOnce({
          id: 'bill-5',
          tableSessionId: 'session-5',
          status: BillStatus.OPEN,
          subtotalAmount: new Prisma.Decimal(11800),
          discountAmount: new Prisma.Decimal(0),
          tipAmount: new Prisma.Decimal(0),
          taxAmount: new Prisma.Decimal(0),
          totalAmount: new Prisma.Decimal(11800),
          remainingAmount: new Prisma.Decimal(11800),
        });
      const txBillItemCreateManyMock = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      const txBillUpdateMock = jest.fn().mockResolvedValue({});
      const txSessionUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txStationTicketCreateMock = jest.fn().mockResolvedValue({});
      const txOrderUpdateMock = jest.fn().mockResolvedValue({
        id: 'order-5',
        status: OrderStatus.ROUTED,
      });

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            order: {
              findUnique: txOrderFindUniqueMock,
              update: txOrderUpdateMock,
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            payment: { create: txPaymentCreateMock },
            bill: {
              findUniqueOrThrow: txBillFindUniqueOrThrowMock,
              update: txBillUpdateMock,
            },
            billItem: { createMany: txBillItemCreateManyMock },
            tableSession: { updateMany: txSessionUpdateManyMock },
            $executeRaw: jest.fn().mockResolvedValue(0),
            orderItem: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            stationTicket: { createMany: txStationTicketCreateMock },
            stationTicketItem: {
              createMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );

      const result = await service.reconcilePendingAttempt(pendingOrderAttempt);

      expect(confirmRedirectMock).not.toHaveBeenCalled();
      expect(result.kind).toBe('APPROVED');
      if (result.kind === 'APPROVED') {
        expect(result.payment.order?.status).toBe(OrderStatus.ROUTED);
        expect(result.payment.bill.status).toBe(BillStatus.PAID);
      }
      expect(txStationTicketCreateMock).toHaveBeenCalledTimes(1);
    });

    it('rejects and marks the order PAYMENT_FAILED when Transbank reports the payment as rejected', async () => {
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-5',
        outcome: 'REJECTED',
        rawStatus: 'FAILED',
        rawStatusDetail: '-1',
      });

      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const txOrderUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            order: { updateMany: txOrderUpdateManyMock },
          }),
      );

      const result = await service.reconcilePendingAttempt(pendingOrderAttempt);

      expect(result).toEqual({
        kind: 'REJECTED',
        failureReason: 'El pago fue rechazado por el proveedor.',
      });
      expect(txOrderUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: OrderStatus.PAYMENT_FAILED },
        }),
      );
    });

    it('leaves the attempt untouched and reports STILL_PENDING when the gateway snapshot is still pending', async () => {
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-5',
        outcome: 'PENDING',
        rawStatus: 'INITIALIZED',
      });

      const result = await service.reconcilePendingAttempt(pendingOrderAttempt);

      expect(result).toEqual({ kind: 'STILL_PENDING' });
      expect(transactionMock).not.toHaveBeenCalled();
    });
  });

  describe('return info (failureCode and context)', () => {
    const attemptBill = {
      branch: {
        name: 'Providencia',
        restaurantId: 'restaurant-1',
        restaurant: { name: 'Belifest', currency: 'CLP' },
      },
      tableSession: { isCounter: false, table: { code: 'M01' } },
    };
    const baseAttempt = {
      id: 'attempt-9',
      orderId: null,
      billId: 'bill-1',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(11800),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-9',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
      bill: attemptBill,
    };

    function mockFailTransaction() {
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            order: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            billSplitParticipant: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );
    }

    it('reports TIMEOUT with PAYMENT_TIMEOUT, no context and no queries when there are no tokens', async () => {
      const result = await service.execute({});

      expect(result).toEqual({
        status: 'TIMEOUT',
        payment: null,
        failureReason:
          'La sesion de pago expiro antes de que el cliente completara el pago.',
        failureCode: 'PAYMENT_TIMEOUT',
        context: null,
      });
      expect(attemptFindFirstMock).not.toHaveBeenCalled();
      expect(billFindUniqueMock).not.toHaveBeenCalled();
    });

    it('reports an unknown token_ws as REJECTED with PAYMENT_NOT_FOUND and no context', async () => {
      attemptFindFirstMock.mockResolvedValue(null);

      const result = await service.execute({ tokenWs: 'unknown' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureCode).toBe('PAYMENT_NOT_FOUND');
      expect(result.context).toBeNull();
    });

    it('reports an unknown TBK_TOKEN as ABORTED with PAYMENT_ABORTED and no context', async () => {
      attemptFindFirstMock.mockResolvedValue(null);

      const result = await service.execute({ tbkToken: 'unknown' });

      expect(result.status).toBe('ABORTED');
      expect(result.failureCode).toBe('PAYMENT_ABORTED');
      expect(result.context).toBeNull();
    });

    it('loads the bill context in the same statement as the attempt', async () => {
      attemptFindFirstMock.mockResolvedValue(null);

      await service.execute({ tokenWs: 'tbk-token-9' });

      expect(attemptFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({
          relationLoadStrategy: 'join',
          include: {
            bill: {
              select: {
                branch: {
                  select: {
                    name: true,
                    restaurantId: true,
                    restaurant: { select: { name: true, currency: true } },
                  },
                },
                tableSession: {
                  select: {
                    isCounter: true,
                    table: { select: { code: true } },
                  },
                },
              },
            },
          },
        }),
      );
    });

    it('reports ABORTED with the place of the bill when TBK_TOKEN matches an attempt', async () => {
      attemptFindFirstMock.mockResolvedValue(baseAttempt);
      mockFailTransaction();

      const result = await service.execute({ tbkToken: 'tbk-token-9' });

      expect(result.status).toBe('ABORTED');
      expect(result.failureCode).toBe('PAYMENT_ABORTED');
      expect(result.context).toEqual({
        kind: 'BILL',
        restaurantName: 'Belifest',
        branchName: 'Providencia',
        tableLabel: 'M01',
      });
    });

    it('returns a null tableLabel for the virtual counter table', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...baseAttempt,
        bill: {
          ...attemptBill,
          tableSession: { isCounter: true, table: { code: 'MOSTRADOR' } },
        },
      });
      mockFailTransaction();

      const result = await service.execute({ tbkToken: 'tbk-token-9' });

      expect(result.context?.tableLabel).toBeNull();
    });

    it.each([
      ['ORDER', { orderId: 'order-9', billSplitParticipantId: null }],
      ['SPLIT_PARTICIPANT', { orderId: null, billSplitParticipantId: 'p-1' }],
      ['BILL', { orderId: null, billSplitParticipantId: null }],
    ])(
      'reports kind %s according to the attempt owner',
      async (kind, owner) => {
        attemptFindFirstMock.mockResolvedValue({ ...baseAttempt, ...owner });
        mockFailTransaction();

        const result = await service.execute({ tbkToken: 'tbk-token-9' });

        expect(result.context?.kind).toBe(kind);
      },
    );

    it('reports a provider rejection with an arbitrary reason as PAYMENT_REJECTED', async () => {
      attemptFindFirstMock.mockResolvedValue(baseAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'REJECTED',
        providerReference: 'tbk-token-9',
        failureReason: 'Fondos insuficientes',
      });
      mockFailTransaction();

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureReason).toBe('Fondos insuficientes');
      expect(result.failureCode).toBe('PAYMENT_REJECTED');
      expect(result.context?.restaurantName).toBe('Belifest');
    });

    it('reports an approval without billId as PAYMENT_APPROVED_UNRECONCILED', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...baseAttempt,
        billId: null,
        bill: null,
      });
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-9',
      });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureCode).toBe('PAYMENT_APPROVED_UNRECONCILED');
      expect(result.context).toBeNull();
    });

    it('reports a missing adapter as GATEWAY_UNAVAILABLE', async () => {
      attemptFindFirstMock.mockResolvedValue(baseAttempt);
      registryGetMock.mockReturnValue(undefined);
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureCode).toBe('GATEWAY_UNAVAILABLE');
    });

    it('does not query the bill again on the approval path and adds the context to the APPROVED result', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...baseAttempt,
        billSplitParticipantId: 'participant-1',
      });
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-9',
      });
      mockSplitApprovalTransaction();

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('APPROVED');
      expect(result.failureCode).toBeUndefined();
      expect(result.context).toEqual({
        kind: 'SPLIT_PARTICIPANT',
        restaurantName: 'Belifest',
        branchName: 'Providencia',
        tableLabel: 'M01',
      });
      expect(billFindUniqueMock).not.toHaveBeenCalled();
      expect(resolveAvailableMock).toHaveBeenCalledWith('restaurant-1');
    });
  });

  describe('network error while committing and concurrent returns', () => {
    const attemptBill = {
      branch: {
        name: 'Providencia',
        restaurantId: 'restaurant-1',
        restaurant: { name: 'Belifest', currency: 'CLP' },
      },
      tableSession: { isCounter: false, table: { code: 'M01' } },
    };
    const pendingAttempt = {
      id: 'attempt-9',
      orderId: null,
      billId: 'bill-1',
      billSplitParticipantId: 'participant-1',
      amount: new Prisma.Decimal(11800),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-9',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
      bill: attemptBill,
    };
    const networkError = {
      kind: 'SETTLED',
      result: 'REJECTED',
      providerReference: 'tbk-token-9',
      failureReason:
        'No pudimos comunicarnos con la pasarela de pago. Intenta nuevamente.',
    };

    it('registers the payment when the commit response was lost but Transbank reports AUTHORIZED', async () => {
      attemptFindFirstMock.mockResolvedValue(pendingAttempt);
      confirmRedirectMock.mockResolvedValue(networkError);
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-9',
        outcome: 'APPROVED',
        rawStatus: 'AUTHORIZED',
        rawStatusDetail: '0',
      });
      mockSplitApprovalTransaction();

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(getPaymentMock).toHaveBeenCalledWith('tbk-token-9', {
        childCommerceCode: '597055555536',
      });
      expect(result.status).toBe('APPROVED');
      expect(result.payment?.paymentId).toBe('payment-9');
      expect(result.failureCode).toBeUndefined();
      expect(result.context?.kind).toBe('SPLIT_PARTICIPANT');
      expect(transactionMock).toHaveBeenCalledTimes(1);
    });

    it('fails the attempt when Transbank reports the payment as rejected after the lost response', async () => {
      attemptFindFirstMock.mockResolvedValue(pendingAttempt);
      confirmRedirectMock.mockResolvedValue(networkError);
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-9',
        outcome: 'REJECTED',
        rawStatus: 'FAILED',
        rawStatusDetail: '-1',
      });
      const txAttemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: { updateMany: txAttemptUpdateManyMock },
            billSplitParticipant: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('REJECTED');
      expect(result.failureCode).toBe('PAYMENT_REJECTED');
      expect(txAttemptUpdateManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: PaymentAttemptStatus.FAILED,
          }),
        }),
      );
    });

    it('keeps the attempt PENDING and answers GATEWAY_UNAVAILABLE when Transbank cannot be asked', async () => {
      attemptFindFirstMock.mockResolvedValue(pendingAttempt);
      confirmRedirectMock.mockResolvedValue(networkError);
      getPaymentMock.mockResolvedValue(null);

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('REJECTED');
      expect(result.payment).toBeNull();
      expect(result.failureCode).toBe('GATEWAY_UNAVAILABLE');
      expect(result.context?.restaurantName).toBe('Belifest');
      expect(transactionMock).not.toHaveBeenCalled();
      expect(attemptUpdateManyMock).not.toHaveBeenCalled();
    });

    it('returns the result of the attempt another request already resolved when finalizing conflicts', async () => {
      attemptFindFirstMock
        .mockResolvedValueOnce(pendingAttempt)
        .mockResolvedValueOnce({
          ...pendingAttempt,
          status: PaymentAttemptStatus.SUCCEEDED,
        });
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-9',
      });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            billSplitParticipant: {
              findUnique: jest.fn().mockResolvedValue(null),
            },
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
          }),
      );
      paymentFindFirstMock.mockResolvedValue({
        id: 'payment-9',
        billId: 'bill-1',
        amount: new Prisma.Decimal(11800),
        currency: 'CLP',
        provider: 'TRANSBANK',
        providerReference: 'tbk-token-9',
        status: PaymentStatus.PAID,
        paidAt: new Date('2026-07-27T12:00:00.000Z'),
      });
      billFindUniqueOrThrowMock.mockResolvedValue({
        id: 'bill-1',
        status: BillStatus.PAID,
        subtotalAmount: new Prisma.Decimal(11800),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(11800),
        remainingAmount: new Prisma.Decimal(0),
      });

      const result = await service.execute({ tokenWs: 'tbk-token-9' });

      expect(result.status).toBe('APPROVED');
      expect(result.payment?.paymentId).toBe('payment-9');
      expect(result.context?.tableLabel).toBe('M01');
      expect(attemptFindFirstMock).toHaveBeenCalledTimes(2);
    });

    it('rethrows the conflict when the attempt is still PENDING after rereading it', async () => {
      attemptFindFirstMock.mockResolvedValue(pendingAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-9',
      });
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            billSplitParticipant: {
              findUnique: jest.fn().mockResolvedValue(null),
            },
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
          }),
      );

      await expect(service.execute({ tokenWs: 'tbk-token-9' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('does not swallow errors other than a conflict', async () => {
      attemptFindFirstMock.mockResolvedValue(pendingAttempt);
      confirmRedirectMock.mockRejectedValue(new Error('boom'));

      await expect(service.execute({ tokenWs: 'tbk-token-9' })).rejects.toThrow(
        'boom',
      );
      expect(attemptFindFirstMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('confirming token_ws for a whole bill attempt with an active split', () => {
    const billAttempt = {
      id: 'attempt-3',
      orderId: null,
      billId: 'bill-1',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(9000),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-3',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
    };

    const runApproved = async (remainingAfterPayment: number) => {
      attemptFindFirstMock.mockResolvedValue(billAttempt);
      confirmRedirectMock.mockResolvedValue({
        kind: 'SETTLED',
        result: 'APPROVED',
        providerReference: 'tbk-token-3',
      });

      const txBillSplitFindFirstMock = jest.fn().mockResolvedValue({
        id: 'split-1',
        participants: [
          {
            status: BillSplitParticipantStatus.PENDING,
            allocatedAmount: new Prisma.Decimal(4500),
            paidAmount: new Prisma.Decimal(0),
          },
          {
            status: BillSplitParticipantStatus.PENDING,
            allocatedAmount: new Prisma.Decimal(4500),
            paidAmount: new Prisma.Decimal(0),
          },
        ],
      });
      const txBillSplitUpdateMock = jest.fn().mockResolvedValue({});
      const txParticipantUpdateManyMock = jest
        .fn()
        .mockResolvedValue({ count: 2 });
      const billRow = (remainingAmount: number) => ({
        id: 'bill-1',
        tableSessionId: 'session-1',
        status: BillStatus.OPEN,
        subtotalAmount: new Prisma.Decimal(9000),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        taxAmount: new Prisma.Decimal(0),
        totalAmount: new Prisma.Decimal(9000),
        remainingAmount: new Prisma.Decimal(remainingAmount),
      });
      const txBillFindUniqueOrThrowMock = jest
        .fn()
        .mockResolvedValueOnce(billRow(9000))
        .mockResolvedValue(billRow(remainingAfterPayment));

      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            billSplit: {
              findFirst: txBillSplitFindFirstMock,
              update: txBillSplitUpdateMock,
            },
            billSplitParticipant: { updateMany: txParticipantUpdateManyMock },
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            payment: {
              create: jest.fn().mockResolvedValue({
                id: 'payment-3',
                billId: 'bill-1',
                amount: new Prisma.Decimal(9000),
                currency: 'CLP',
                provider: 'TRANSBANK',
                providerReference: 'tbk-token-3',
                status: PaymentStatus.PAID,
                paidAt: new Date('2026-07-27T12:00:00.000Z'),
              }),
            },
            bill: {
              findUniqueOrThrow: txBillFindUniqueOrThrowMock,
              update: jest.fn().mockResolvedValue({}),
            },
            tableSession: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            $executeRaw: jest.fn().mockResolvedValue(0),
            orderItem: {
              updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
          }),
      );

      const result = await service.execute({ tokenWs: 'tbk-token-3' });

      return {
        result,
        txBillSplitUpdateMock,
        txParticipantUpdateManyMock,
      };
    };

    it('cancels the unpaid shares of the active split when the whole bill was paid', async () => {
      const { result, txBillSplitUpdateMock, txParticipantUpdateManyMock } =
        await runApproved(0);

      expect(result.status).toBe('APPROVED');
      expect(txBillSplitUpdateMock).toHaveBeenCalledWith({
        where: { id: 'split-1' },
        data: { status: 'CANCELLED' },
      });
      expect(txParticipantUpdateManyMock).toHaveBeenCalledWith({
        where: {
          billSplitId: 'split-1',
          status: { in: expect.arrayContaining(['PENDING']) as string[] },
        },
        data: { status: BillSplitParticipantStatus.CANCELLED },
      });
    });

    it('keeps the split untouched when what remains matches what the shares owe', async () => {
      const { result, txBillSplitUpdateMock } = await runApproved(9000);

      expect(result.status).toBe('APPROVED');
      expect(txBillSplitUpdateMock).not.toHaveBeenCalled();
    });
  });

  describe('Transbank approved a charge the bill can no longer take', () => {
    const billAttempt = {
      id: 'attempt-7',
      orderId: null,
      billId: 'bill-1',
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(9000),
      tipAmount: new Prisma.Decimal(0),
      provider: 'TRANSBANK',
      providerReference: 'tbk-token-7',
      status: PaymentAttemptStatus.PENDING,
      failureReason: null,
    };
    const approved = {
      kind: 'SETTLED',
      result: 'APPROVED',
      providerReference: 'tbk-token-7',
      gatewayMeta: { buy_order: 'bo-7', childCommerceCode: '597055555536' },
    };
    const paidBill = {
      id: 'bill-1',
      tableSessionId: 'session-1',
      status: BillStatus.PAID,
      subtotalAmount: new Prisma.Decimal(9000),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(0),
      taxAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(9000),
      remainingAmount: new Prisma.Decimal(0),
    };

    const mockTransaction = (
      txOverrides: Record<string, unknown> = {},
      bill: unknown = paidBill,
    ) => {
      transactionMock.mockImplementation(
        (callback: (tx: unknown) => Promise<unknown>) =>
          callback({
            paymentAttempt: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findFirst: jest.fn().mockResolvedValue(null),
            },
            payment: {
              create: jest.fn().mockResolvedValue({
                id: 'payment-7',
                billId: 'bill-1',
                amount: new Prisma.Decimal(9000),
                currency: 'CLP',
                provider: 'TRANSBANK',
                providerReference: 'tbk-token-7',
                status: PaymentStatus.PAID,
                paidAt: new Date('2026-07-27T12:00:00.000Z'),
              }),
            },
            bill: {
              findUniqueOrThrow: jest.fn().mockResolvedValue(bill),
              update: jest.fn().mockResolvedValue({}),
            },
            $executeRaw: jest.fn().mockResolvedValue(0),
            ...txOverrides,
          }),
      );
    };

    beforeEach(() => {
      attemptFindFirstMock.mockResolvedValue(billAttempt);
      confirmRedirectMock.mockResolvedValue(approved);
    });

    it('reverses the charge and tells the diner when Transbank already authorized a bill with no balance left', async () => {
      mockTransaction();
      compensationExecuteMock.mockResolvedValue('REFUNDED');

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(compensationExecuteMock).toHaveBeenCalledTimes(1);
      expect(compensationExecuteMock).toHaveBeenCalledWith({
        attemptId: 'attempt-7',
        billId: 'bill-1',
        restaurantId: 'restaurant-1',
        amount: new Prisma.Decimal(9000),
        currency: 'CLP',
        charge: {
          kind: 'SETTLED',
          approved: true,
          providerName: 'TRANSBANK',
          providerReference: 'tbk-token-7',
          paymentMethod: undefined,
          gatewayMeta: { buy_order: 'bo-7', childCommerceCode: '597055555536' },
        },
        error: expect.objectContaining({
          response: expect.objectContaining({
            code: 'PAYMENT_EXCEEDS_REMAINING',
          }) as unknown,
        }) as unknown,
      });
      expect(result).toMatchObject({
        status: 'REJECTED',
        payment: null,
        failureReason: AUTO_REFUNDED_FAILURE_REASON,
        failureCode: 'PAYMENT_REJECTED',
      });
    });

    it('answers APPROVED_UNRECONCILED when the reversal failed and the attempt was left for manual reconciliation', async () => {
      mockTransaction();
      compensationExecuteMock.mockResolvedValue('MANUAL_RECONCILIATION');

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(result).toMatchObject({
        status: 'REJECTED',
        payment: null,
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
        failureCode: 'PAYMENT_APPROVED_UNRECONCILED',
      });
    });

    it('never answers APPROVED nor swallows the problem when the attempt could not be compensated', async () => {
      mockTransaction();
      compensationExecuteMock.mockResolvedValue('UNCHANGED');

      await expect(service.execute({ tokenWs: 'tbk-token-7' })).rejects.toThrow(
        ConflictException,
      );
    });

    it('hands transient database errors to the compensation and rethrows them so the reconciler retries', async () => {
      transactionMock.mockRejectedValue(new Error('pool timeout'));
      compensationExecuteMock.mockResolvedValue('UNCHANGED');

      await expect(service.execute({ tokenWs: 'tbk-token-7' })).rejects.toThrow(
        'pool timeout',
      );

      expect(compensationExecuteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          attemptId: 'attempt-7',
          error: expect.objectContaining({
            message: 'pool timeout',
          }) as unknown,
        }),
      );
    });

    it('reverses the charge in the reconciliation path too and reports it as rejected', async () => {
      getPaymentMock.mockResolvedValue({
        providerReference: 'tbk-token-7',
        outcome: 'APPROVED',
        rawStatus: 'AUTHORIZED',
        rawStatusDetail: '0',
        gatewayMeta: { buy_order: 'bo-7', childCommerceCode: '597055555536' },
      });
      mockTransaction();
      compensationExecuteMock.mockResolvedValue('REFUNDED');

      const outcome = await service.reconcilePendingAttempt(
        billAttempt as unknown as PaymentAttempt,
      );

      expect(outcome).toEqual({
        kind: 'REJECTED',
        failureReason: AUTO_REFUNDED_FAILURE_REASON,
      });
      expect(compensationExecuteMock).toHaveBeenCalledTimes(1);
    });

    it('reports a flagged attempt as needing manual review from the reconciler without asking Transbank again', async () => {
      const outcome = await service.reconcilePendingAttempt({
        ...billAttempt,
        failureReason: MANUAL_RECONCILIATION_FAILURE_REASON,
      } as unknown as PaymentAttempt);

      expect(outcome).toEqual({
        kind: 'REJECTED',
        failureReason: UNRECONCILED_APPROVAL_FAILURE_REASON,
      });
      expect(getPaymentMock).not.toHaveBeenCalled();
      expect(compensationExecuteMock).not.toHaveBeenCalled();
    });

    it('does not commit again nor refund again when the diner returns to an attempt already flagged for manual review', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...billAttempt,
        failureReason: MANUAL_RECONCILIATION_FAILURE_REASON,
      });

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(result).toMatchObject({
        status: 'REJECTED',
        failureCode: 'PAYMENT_APPROVED_UNRECONCILED',
      });
      expect(confirmRedirectMock).not.toHaveBeenCalled();
      expect(transactionMock).not.toHaveBeenCalled();
      expect(compensationExecuteMock).not.toHaveBeenCalled();
    });

    it('does not let a TBK_TOKEN abort wipe the manual reconciliation flag', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...billAttempt,
        failureReason: MANUAL_RECONCILIATION_FAILURE_REASON,
      });

      const result = await service.execute({ tbkToken: 'tbk-token-7' });

      expect(result.failureCode).toBe('PAYMENT_APPROVED_UNRECONCILED');
      expect(transactionMock).not.toHaveBeenCalled();
    });

    it('reverses a second authorization of an order another attempt already paid', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...billAttempt,
        orderId: 'order-1',
      });
      mockTransaction({
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'order-1',
            branchId: 'branch-1',
            status: OrderStatus.ROUTED,
            orderItems: [],
          }),
        },
        paymentAttempt: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findFirst: jest.fn().mockResolvedValue({ id: 'attempt-first' }),
        },
      });
      compensationExecuteMock.mockResolvedValue('REFUNDED');

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(result.failureReason).toBe(AUTO_REFUNDED_FAILURE_REASON);
      expect(compensationExecuteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            response: expect.objectContaining({
              code: 'ORDER_ALREADY_PAID',
            }) as unknown,
          }) as unknown,
        }),
      );
    });

    it('still records a payment for an order that was cancelled while the diner paid (nobody else paid it)', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...billAttempt,
        orderId: 'order-1',
      });
      mockTransaction(
        {
          order: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'order-1',
              branchId: 'branch-1',
              status: OrderStatus.CANCELLED,
              orderItems: [],
            }),
          },
        },
        { ...paidBill, status: BillStatus.OPEN, remainingAmount: 9000 },
      );
      billFindUniqueOrThrowMock.mockResolvedValue(paidBill);

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(compensationExecuteMock).not.toHaveBeenCalled();
      expect(result.status).toBe('APPROVED');
    });

    it('reverses a second authorization for a split participant who already paid everything they owed', async () => {
      attemptFindFirstMock.mockResolvedValue({
        ...billAttempt,
        billSplitParticipantId: 'participant-1',
      });
      mockTransaction({
        billSplitParticipant: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'participant-1',
            billSplitId: 'split-1',
            allocatedAmount: new Prisma.Decimal(9000),
            paidAmount: new Prisma.Decimal(9000),
            status: BillSplitParticipantStatus.PAID,
          }),
        },
      });
      compensationExecuteMock.mockResolvedValue('REFUNDED');

      const result = await service.execute({ tokenWs: 'tbk-token-7' });

      expect(result.failureReason).toBe(AUTO_REFUNDED_FAILURE_REASON);
      expect(compensationExecuteMock).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            response: expect.objectContaining({
              code: 'PARTICIPANT_NOT_PAYABLE',
            }) as unknown,
          }) as unknown,
        }),
      );
    });
  });
});
