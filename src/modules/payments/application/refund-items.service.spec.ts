import { NotFoundException } from '@nestjs/common';
import { Prisma, RefundStatus, Role } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { RefundItemsService } from './refund-items.service';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

function setup() {
  const prisma = {
    bill: { findFirst: jest.fn() },
    billItem: { findMany: jest.fn() },
    payment: { findFirst: jest.fn() },
  };
  const branchAccess = {
    ensureAccess: jest.fn().mockResolvedValue({ staffUserId: 'staff-1' }),
  };
  const refundPayment = {
    planItems: jest.fn(),
    execute: jest.fn().mockResolvedValue({ refund: { refundId: 'r1' } }),
  };
  const service = new RefundItemsService(
    prisma as never,
    branchAccess as never,
    refundPayment as never,
  );

  return { service, prisma, branchAccess, refundPayment };
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 'line-1',
    description: 'Linea',
    quantity: 3,
    refundedQuantity: 1,
    totalPrice: new Prisma.Decimal(10000),
    discountAmount: new Prisma.Decimal(1000),
    orderItem: { nameSnapshot: 'Lomo saltado' },
    refundItems: [
      { amount: new Prisma.Decimal(2000) },
      { amount: new Prisma.Decimal(1000) },
    ],
    ...overrides,
  };
}

describe('RefundItemsService', () => {
  describe('list', () => {
    it('solo deja entrar a ADMIN y CASHIER', async () => {
      const ctx = setup();
      ctx.prisma.bill.findFirst.mockResolvedValue({ id: 'bill-1' });
      ctx.prisma.billItem.findMany.mockResolvedValue([]);

      await ctx.service.list(authUser, 'branch-1', 'bill-1');

      expect(ctx.branchAccess.ensureAccess).toHaveBeenCalledWith(
        authUser,
        'branch-1',
        [Role.ADMIN, Role.CASHIER],
      );
    });

    it('responde BILL_NOT_FOUND si la cuenta es de otra sucursal', async () => {
      const ctx = setup();
      ctx.prisma.bill.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.list(authUser, 'branch-1', 'bill-9'),
      ).rejects.toMatchObject({
        response: { code: 'BILL_NOT_FOUND' },
      });
      expect(ctx.prisma.bill.findFirst).toHaveBeenCalledWith({
        where: { id: 'bill-9', branchId: 'branch-1' },
        select: { id: true },
      });
      expect(ctx.prisma.billItem.findMany).not.toHaveBeenCalled();
    });

    it('calcula neto, cantidad disponible, monto unitario y devuelto por linea', async () => {
      const ctx = setup();
      ctx.prisma.bill.findFirst.mockResolvedValue({ id: 'bill-1' });
      ctx.prisma.billItem.findMany.mockResolvedValue([line()]);

      const result = await ctx.service.list(authUser, 'branch-1', 'bill-1');

      expect(result).toEqual({
        billId: 'bill-1',
        items: [
          {
            billItemId: 'line-1',
            name: 'Lomo saltado',
            quantity: 3,
            refundedQuantity: 1,
            availableQuantity: 2,
            unitRefundAmount: '3000',
            netAmount: '9000',
            refundedAmount: '3000',
          },
        ],
      });
    });

    it('redondea el monto unitario al peso y usa la descripcion si no hay orden', async () => {
      const ctx = setup();
      ctx.prisma.bill.findFirst.mockResolvedValue({ id: 'bill-1' });
      ctx.prisma.billItem.findMany.mockResolvedValue([
        line({
          quantity: 3,
          refundedQuantity: 0,
          totalPrice: new Prisma.Decimal(1000),
          discountAmount: new Prisma.Decimal(0),
          orderItem: null,
          refundItems: [],
        }),
      ]);

      const result = await ctx.service.list(authUser, 'branch-1', 'bill-1');

      expect(result.items[0]).toMatchObject({
        name: 'Linea',
        unitRefundAmount: '333',
        refundedAmount: '0',
        availableQuantity: 3,
      });
    });

    it('solo considera lineas abiertas y reembolsos que no fallaron', async () => {
      const ctx = setup();
      ctx.prisma.bill.findFirst.mockResolvedValue({ id: 'bill-1' });
      ctx.prisma.billItem.findMany.mockResolvedValue([]);

      await ctx.service.list(authUser, 'branch-1', 'bill-1');

      expect(ctx.prisma.billItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { billId: 'bill-1', status: 'OPEN' },
          include: expect.objectContaining({
            refundItems: {
              where: { refund: { status: { not: RefundStatus.FAILED } } },
              select: { amount: true },
            },
          }),
        }),
      );
    });
  });

  describe('preview', () => {
    const dto = {
      paymentId: 'pay-1',
      items: [{ billItemId: 'line-1', quantity: 1 }],
    };
    const payment = {
      id: 'pay-1',
      amount: new Prisma.Decimal(11000),
      tipAmount: new Prisma.Decimal(1000),
      refundedAmount: new Prisma.Decimal(0),
      refundedTipAmount: new Prisma.Decimal(0),
    };

    it('responde PAYMENT_NOT_FOUND si el pago no pertenece a la cuenta de la sucursal', async () => {
      const ctx = setup();
      ctx.prisma.payment.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.preview(authUser, 'branch-1', 'bill-1', dto),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.payment.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'pay-1',
          billId: 'bill-1',
          bill: { branchId: 'branch-1' },
        },
      });
      expect(ctx.refundPayment.planItems).not.toHaveBeenCalled();
    });

    it('devuelve las lineas planeadas, el total y el estado reembolsable del pago', async () => {
      const ctx = setup();
      ctx.prisma.payment.findFirst.mockResolvedValue(payment);
      ctx.refundPayment.planItems.mockResolvedValue({
        lines: [
          {
            billItemId: 'line-1',
            name: 'Lomo saltado',
            quantity: 1,
            amount: new Prisma.Decimal(3000),
            availableQuantity: 2,
          },
        ],
        consumptionAmount: new Prisma.Decimal(3000),
        tipAmount: new Prisma.Decimal(300),
        amount: new Prisma.Decimal(3300),
      });

      const result = await ctx.service.preview(authUser, 'branch-1', 'bill-1', {
        ...dto,
        refundTip: true,
      });

      expect(ctx.refundPayment.planItems).toHaveBeenCalledWith(
        payment,
        { billId: 'bill-1', items: dto.items },
        true,
      );
      expect(result).toMatchObject({
        paymentId: 'pay-1',
        lines: [
          {
            billItemId: 'line-1',
            name: 'Lomo saltado',
            quantity: 1,
            amount: '3000',
            availableQuantity: 2,
          },
        ],
        consumptionAmount: '3000',
        tipAmount: '300',
        total: '3300',
        payment: {
          paymentId: 'pay-1',
          amount: '11000',
          refundable: { total: '11000', consumption: '10000', tip: '1000' },
        },
      });
    });

    it('por defecto no devuelve la propina', async () => {
      const ctx = setup();
      ctx.prisma.payment.findFirst.mockResolvedValue(payment);
      ctx.refundPayment.planItems.mockResolvedValue({
        lines: [],
        consumptionAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(0),
        amount: new Prisma.Decimal(0),
      });

      await ctx.service.preview(authUser, 'branch-1', 'bill-1', dto);

      expect(ctx.refundPayment.planItems.mock.calls[0][2]).toBe(false);
    });
  });

  describe('execute', () => {
    it('delega en el reembolso del pago con el plan de items y monto cero', async () => {
      const ctx = setup();
      const meta = { ip: '127.0.0.1' };

      await ctx.service.execute(
        authUser,
        'branch-1',
        'bill-1',
        'idem-1',
        {
          paymentId: 'pay-1',
          items: [{ billItemId: 'line-1', quantity: 1 }],
          reasonCode: 'CUSTOMER_REQUEST',
        } as never,
        meta as never,
      );

      expect(ctx.refundPayment.execute).toHaveBeenCalledWith(
        authUser,
        'branch-1',
        'pay-1',
        'idem-1',
        { reasonCode: 'CUSTOMER_REQUEST', amount: '0' },
        meta,
        { billId: 'bill-1', items: [{ billItemId: 'line-1', quantity: 1 }] },
      );
    });
  });
});
