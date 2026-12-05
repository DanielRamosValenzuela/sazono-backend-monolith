import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  Prisma,
  TableSessionStatus,
  TableStatus,
} from '@prisma/client';
import { PaymentChannel } from '../domain/payment-channel';
import { PayQrBillService } from './pay-qr-bill.service';

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    bill: {
      id: 'bill-1',
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(8000),
    },
    branch: {
      restaurantId: 'restaurant-1',
      restaurant: { currency: 'CLP' },
    },
    ...overrides,
  };
}

function setup() {
  const prisma = {
    table: { findUnique: jest.fn() },
    tableSession: { findFirst: jest.fn() },
    paymentAttempt: { findFirst: jest.fn().mockResolvedValue(null) },
    bill: { findUniqueOrThrow: jest.fn() },
    billSplit: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const settle = {
    execute: jest.fn().mockResolvedValue({ status: 'PAID' }),
  };
  const service = new PayQrBillService(prisma as never, settle as never);

  return { service, prisma, settle };
}

describe('PayQrBillService', () => {
  it('responde 404 si el QR no existe', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue(null);

    await expect(
      ctx.service.execute('qr-x', { amount: 1000 } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.settle.execute).not.toHaveBeenCalled();
  });

  it('responde 404 si el QR es de la mesa virtual del mostrador', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: true,
      status: TableStatus.AVAILABLE,
    });

    await expect(
      ctx.service.execute('qr-1', { amount: 1000 } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.prisma.tableSession.findFirst).not.toHaveBeenCalled();
  });

  it('responde 404 si la mesa esta deshabilitada', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.DISABLED,
    });

    await expect(
      ctx.service.execute('qr-1', { amount: 1000 } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.settle.execute).not.toHaveBeenCalled();
  });

  it('responde 404 si la mesa no tiene sesion activa o cuenta', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(null);

    await expect(
      ctx.service.execute('qr-1', { amount: 1000 } as never),
    ).rejects.toBeInstanceOf(NotFoundException);

    ctx.prisma.tableSession.findFirst.mockResolvedValue(
      makeSession({ bill: null }),
    );

    await expect(
      ctx.service.execute('qr-1', { amount: 1000 } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.settle.execute).not.toHaveBeenCalled();
  });

  it('busca solo sesiones activas de la mesa del QR', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());

    await ctx.service.execute('qr-1', { amount: 1000 } as never);

    expect(ctx.prisma.table.findUnique).toHaveBeenCalledWith({
      where: { qrToken: 'qr-1' },
    });
    const where = ctx.prisma.tableSession.findFirst.mock.calls[0][0].where as {
      tableId: string;
      status: { in: TableSessionStatus[] };
    };

    expect(where.tableId).toBe('t1');
    expect(where.status.in).toContain(TableSessionStatus.OPEN);
    expect(where.status.in).not.toContain(TableSessionStatus.CLOSED);
  });

  it('delega en el cobro QR_ONLINE con la cuenta, el monto y la propina', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());

    const result = await ctx.service.execute('qr-1', {
      amount: 5000,
      tipAmount: 500,
    } as never);

    expect(result).toEqual({ status: 'PAID' });
    const args = ctx.settle.execute.mock.calls[0] as unknown[];

    expect(args[0]).toBe(PaymentChannel.QR_ONLINE);
    expect(args[1]).toEqual({
      id: 'bill-1',
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(8000),
      currency: 'CLP',
      restaurantId: 'restaurant-1',
    });
    expect((args[2] as Prisma.Decimal).toString()).toBe('5000');
    expect((args[3] as Prisma.Decimal).toString()).toBe('500');
    expect(args[4]).toBeUndefined();
    expect(args[5]).toBeUndefined();
  });

  it('sin propina envia cero y nunca un colector de staff', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());

    await ctx.service.execute('qr-1', { amount: 5000 } as never);

    const args = ctx.settle.execute.mock.calls[0] as unknown[];

    expect((args[3] as Prisma.Decimal).toString()).toBe('0');
    expect(args[5]).toBeUndefined();
    expect(args[6]).toBeUndefined();
  });

  it('arma el checkout con tarjeta a partir del DTO', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());

    await ctx.service.execute('qr-1', {
      amount: 5000,
      cardToken: 'tok',
      paymentMethodId: 'visa',
      installments: 1,
      payerEmail: 'a@b.cl',
    } as never);

    expect(ctx.settle.execute.mock.calls[0][4]).toEqual({
      cardToken: 'tok',
      paymentMethodId: 'visa',
      paymentTypeId: undefined,
      installments: 1,
      issuerId: undefined,
      payerEmail: 'a@b.cl',
    });
  });

  it('rechaza un cardToken sin paymentMethodId antes de cobrar', async () => {
    const ctx = setup();
    ctx.prisma.table.findUnique.mockResolvedValue({
      id: 't1',
      isVirtual: false,
      status: TableStatus.AVAILABLE,
    });
    ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());

    await expect(
      ctx.service.execute('qr-1', { amount: 5000, cardToken: 'tok' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(ctx.settle.execute).not.toHaveBeenCalled();
  });

  describe('con una division activa', () => {
    const open = (ctx: ReturnType<typeof setup>) => {
      ctx.prisma.table.findUnique.mockResolvedValue({
        id: 't1',
        isVirtual: false,
        status: TableStatus.AVAILABLE,
      });
      ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());
      ctx.prisma.billSplit.findFirst.mockResolvedValue({ id: 'split-1' });
    };

    it('bloquea un pago parcial antes de cobrar', async () => {
      const ctx = setup();
      open(ctx);

      const error: unknown = await ctx.service
        .execute('qr-1', { amount: '1000' })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'SPLIT_ACTIVE_PARTIAL_BLOCKED',
      });
      expect(ctx.settle.execute).not.toHaveBeenCalled();
    });

    it('permite pagar el saldo completo sin consultar divisiones', async () => {
      const ctx = setup();
      open(ctx);

      await ctx.service.execute('qr-1', { amount: '8000' });

      expect(ctx.prisma.billSplit.findFirst).not.toHaveBeenCalled();
      expect(ctx.settle.execute).toHaveBeenCalledTimes(1);
    });

    it('sigue permitiendo un pago parcial cuando no hay division activa', async () => {
      const ctx = setup();
      open(ctx);
      ctx.prisma.billSplit.findFirst.mockResolvedValue(null);

      await ctx.service.execute('qr-1', { amount: '1000' });

      expect(ctx.settle.execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('con Idempotency-Key', () => {
    const KEY = 'diner-key-0001';
    const open = (ctx: ReturnType<typeof setup>) => {
      ctx.prisma.table.findUnique.mockResolvedValue({
        id: 't1',
        isVirtual: false,
        status: TableStatus.AVAILABLE,
      });
      ctx.prisma.tableSession.findFirst.mockResolvedValue(makeSession());
    };
    const succeededAttempt = (overrides: Record<string, unknown> = {}) => ({
      id: 'attempt-1',
      billId: 'bill-1',
      orderId: null,
      billSplitParticipantId: null,
      amount: new Prisma.Decimal(5500),
      tipAmount: new Prisma.Decimal(500),
      status: PaymentAttemptStatus.SUCCEEDED,
      providerReference: 'ORD1',
      payment: {
        id: 'payment-1',
        billId: 'bill-1',
        amount: new Prisma.Decimal(5500),
        currency: 'CLP',
        provider: 'MERCADO_PAGO',
        providerReference: 'ORD1',
        status: 'SUCCEEDED',
        paidAt: new Date('2026-12-05T12:00:00.000Z'),
      },
      ...overrides,
    });
    const paidBill = {
      id: 'bill-1',
      status: BillStatus.PAID,
      subtotalAmount: new Prisma.Decimal(5000),
      discountAmount: new Prisma.Decimal(0),
      tipAmount: new Prisma.Decimal(500),
      totalAmount: new Prisma.Decimal(5500),
      remainingAmount: new Prisma.Decimal(0),
    };

    it('busca el intento por la mesa del QR y no cobra de nuevo en un replay aunque la cuenta ya no este abierta', async () => {
      const ctx = setup();
      open(ctx);
      ctx.prisma.tableSession.findFirst.mockResolvedValue(null);
      ctx.prisma.paymentAttempt.findFirst.mockResolvedValue(succeededAttempt());
      ctx.prisma.bill.findUniqueOrThrow.mockResolvedValue(paidBill);

      const result = await ctx.service.execute(
        'qr-1',
        { amount: 5000, tipAmount: 500 } as never,
        KEY,
      );

      const where = (
        ctx.prisma.paymentAttempt.findFirst.mock.calls[0][0] as {
          where: Record<string, unknown>;
        }
      ).where;

      expect(where).toMatchObject({
        idempotencyKey: KEY,
        bill: { tableSession: { tableId: 't1' } },
      });
      expect(result).toMatchObject({
        paymentId: 'payment-1',
        providerReference: 'ORD1',
        bill: {
          billId: 'bill-1',
          status: BillStatus.PAID,
          remainingAmount: '0',
        },
        order: null,
      });
      expect(ctx.settle.execute).not.toHaveBeenCalled();
    });

    it('con otro monto y la misma clave responde 409 PAYMENT_IDEMPOTENCY_KEY_REUSED', async () => {
      const ctx = setup();
      open(ctx);
      ctx.prisma.paymentAttempt.findFirst.mockResolvedValue(succeededAttempt());

      const error: unknown = await ctx.service
        .execute('qr-1', { amount: 4000, tipAmount: 500 } as never, KEY)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'PAYMENT_IDEMPOTENCY_KEY_REUSED',
      });
      expect(ctx.settle.execute).not.toHaveBeenCalled();
    });

    it('sin intento previo pasa la clave como septimo parametro al cobro', async () => {
      const ctx = setup();
      open(ctx);

      await ctx.service.execute('qr-1', { amount: 5000 } as never, KEY);

      const args = ctx.settle.execute.mock.calls[0] as unknown[];

      expect(args[5]).toBeUndefined();
      expect(args[6]).toBe(KEY);
    });

    it('sin clave no consulta intentos', async () => {
      const ctx = setup();
      open(ctx);

      await ctx.service.execute('qr-1', { amount: 5000 } as never);

      expect(ctx.prisma.paymentAttempt.findFirst).not.toHaveBeenCalled();
    });

    it('lanza la lectura del intento sin esperar a la de la sesion', async () => {
      const ctx = setup();
      open(ctx);
      let releaseSession: (value: unknown) => void = () => undefined;
      ctx.prisma.tableSession.findFirst.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseSession = resolve;
          }),
      );
      ctx.prisma.paymentAttempt.findFirst.mockImplementation(() => {
        releaseSession(makeSession());

        return Promise.resolve(null);
      });

      await ctx.service.execute('qr-1', { amount: 5000 } as never, KEY);

      expect(ctx.settle.execute).toHaveBeenCalledTimes(1);
    });
  });
});
