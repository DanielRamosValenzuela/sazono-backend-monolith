import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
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
    expect(args).toHaveLength(5);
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
});
