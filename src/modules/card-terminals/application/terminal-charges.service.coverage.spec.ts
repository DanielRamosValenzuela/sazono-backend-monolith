import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentMethod,
  Prisma,
  Role,
  TerminalChargeStatus,
} from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { TerminalNotDeliveredError } from './ports/card-terminal.port';
import { TerminalChargesService } from './terminal-charges.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

const requestMeta = { ip: '127.0.0.1', userAgent: 'jest' };

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};

function uniqueViolation() {
  return new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

function makeBill(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bill-1',
    branchId: 'branch-1',
    status: BillStatus.OPEN,
    remainingAmount: new Prisma.Decimal(10000),
    branch: { restaurant: { currency: 'CLP' } },
    tableSession: { isCounter: false },
    ...overrides,
  };
}

function makeCharge(overrides: Record<string, unknown> = {}) {
  return {
    id: 'charge-1',
    branchId: 'branch-1',
    billId: 'bill-1',
    terminalId: 'terminal-1',
    amount: new Prisma.Decimal(5000),
    tipAmount: new Prisma.Decimal(0),
    currency: 'CLP',
    status: TerminalChargeStatus.SENT,
    providerReference: 'ref-1',
    authorizationCode: null,
    cardBrand: null,
    cardLast4: null,
    paymentMethod: null,
    failureReason: null,
    manualResolution: false,
    resolutionNote: null,
    paymentId: null,
    sentAt: new Date('2026-12-01T10:00:00.000Z'),
    expiresAt: new Date('2026-12-01T10:02:00.000Z'),
    completedAt: null,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    requestedByStaffId: 'staff-1',
    terminal: {
      id: 'terminal-1',
      name: 'Terminal 1',
      externalId: null,
      config: {},
      adapter: 'SIMULATED',
      branch: { restaurantId: 'restaurant-1' },
    },
    ...overrides,
  };
}

function setup(roles: Role[] = [Role.CASHIER]) {
  const prisma = {
    bill: { findFirst: jest.fn(), findUnique: jest.fn() },
    cardTerminal: { findFirst: jest.fn() },
    paymentAttempt: { findFirst: jest.fn().mockResolvedValue(null) },
    terminalCharge: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(),
  };
  prisma.bill.findUnique.mockResolvedValue({
    status: BillStatus.OPEN,
    remainingAmount: new Prisma.Decimal(10000),
  });
  prisma.$transaction.mockImplementation(
    (callback: (client: unknown) => unknown) => callback(prisma),
  );
  const branchAccess = {
    ensureAccess: jest.fn().mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles,
    }),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const port = {
    start: jest.fn().mockResolvedValue({ providerReference: 'prov-1' }),
    cancel: jest.fn().mockResolvedValue({ cancelled: true }),
  };
  const registry = { get: jest.fn().mockReturnValue(port) };
  const advance = {
    load: jest.fn(),
    advance: jest.fn(),
    transition: jest.fn().mockResolvedValue(true),
    approve: jest.fn().mockResolvedValue(undefined),
  };
  const config = { chargeTimeoutMs: 120_000, assertAdapterAllowed: jest.fn() };
  const service = new TerminalChargesService(
    prisma as never,
    branchAccess as never,
    audit as never,
    registry as never,
    advance as never,
    config as never,
    {} as never,
  );

  return { service, prisma, branchAccess, audit, port, registry, advance };
}

describe('TerminalChargesService', () => {
  describe('create', () => {
    const dto = { billId: 'bill-1', terminalId: 'terminal-1', amount: '5000' };

    function happyPath(ctx: ReturnType<typeof setup>) {
      ctx.prisma.terminalCharge.findUnique.mockResolvedValue(null);
      ctx.prisma.bill.findFirst.mockResolvedValue(makeBill());
      ctx.prisma.cardTerminal.findFirst.mockResolvedValue({
        id: 'terminal-1',
        adapter: 'SIMULATED',
        active: true,
      });
      ctx.prisma.terminalCharge.create.mockResolvedValue({ id: 'charge-1' });
      ctx.advance.load.mockResolvedValue(
        makeCharge({ status: TerminalChargeStatus.PENDING }),
      );
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(
        makeCharge({ status: TerminalChargeStatus.SENT }),
      );
    }

    it('crea el cobro, lo envia al terminal y lo deja en SENT', async () => {
      const ctx = setup();
      happyPath(ctx);

      const result = await ctx.service.create(
        authUser,
        'branch-1',
        dto,
        'key-1',
      );

      expect(ctx.prisma.terminalCharge.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            branchId: 'branch-1',
            billId: 'bill-1',
            terminalId: 'terminal-1',
            idempotencyKey: 'key-1',
            currency: 'CLP',
            requestedByStaffId: 'staff-1',
          }),
        }),
      );
      expect(ctx.port.start).toHaveBeenCalledTimes(1);
      expect(ctx.prisma.terminalCharge.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'charge-1', status: TerminalChargeStatus.PENDING },
          data: expect.objectContaining({
            status: TerminalChargeStatus.SENT,
            providerReference: 'prov-1',
          }),
        }),
      );
      expect(result.status).toBe(TerminalChargeStatus.SENT);
      expect(result.totalAmount).toBe('5000');
    });

    it('rechaza montos en cero o negativos antes de tocar la base', async () => {
      const ctx = setup();

      await expect(
        ctx.service.create(authUser, 'branch-1', { ...dto, amount: '0' }, 'k'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ctx.prisma.bill.findFirst).not.toHaveBeenCalled();
    });

    it('devuelve el cobro existente si la clave de idempotencia se repite con la misma solicitud', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findUnique.mockResolvedValue(makeCharge());
      ctx.advance.advance.mockResolvedValue(makeCharge());

      const result = await ctx.service.create(
        authUser,
        'branch-1',
        dto,
        'key-1',
      );

      expect(result.id).toBe('charge-1');
      expect(ctx.prisma.terminalCharge.create).not.toHaveBeenCalled();
      expect(ctx.port.start).not.toHaveBeenCalled();
    });

    it('rechaza reutilizar la clave de idempotencia con otro monto', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findUnique.mockResolvedValue(makeCharge());

      await expect(
        ctx.service.create(
          authUser,
          'branch-1',
          { ...dto, amount: '4000' },
          'k',
        ),
      ).rejects.toMatchObject({
        response: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });
      expect(ctx.prisma.terminalCharge.create).not.toHaveBeenCalled();
    });

    it('rechaza cuentas que no existen en la sucursal', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.bill.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.bill.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'bill-1', branchId: 'branch-1' },
        }),
      );
    });

    it('un mesero no puede cobrar con terminal una cuenta de mesa', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.branchAccess.ensureAccess.mockResolvedValue({
        staffUserId: 'staff-2',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        roles: [Role.WAITER],
      });

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(ctx.prisma.terminalCharge.create).not.toHaveBeenCalled();
    });

    it('un mesero si puede cobrar con terminal una cuenta de mostrador', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.bill.findFirst.mockResolvedValue(
        makeBill({ tableSession: { isCounter: true } }),
      );
      ctx.branchAccess.ensureAccess.mockResolvedValue({
        staffUserId: 'staff-2',
        restaurantId: 'restaurant-1',
        branchId: 'branch-1',
        roles: [Role.WAITER],
      });

      await ctx.service.create(authUser, 'branch-1', dto, 'key-1');

      expect(ctx.prisma.terminalCharge.create).toHaveBeenCalledTimes(1);
    });

    it.each([BillStatus.PAID, BillStatus.VOID, BillStatus.ABANDONED])(
      'rechaza cuentas en estado %s',
      async (status) => {
        const ctx = setup();
        happyPath(ctx);
        ctx.prisma.bill.findFirst.mockResolvedValue(makeBill({ status }));

        await expect(
          ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
        ).rejects.toBeInstanceOf(ConflictException);
      },
    );

    it('rechaza un monto mayor al saldo pendiente', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.bill.findFirst.mockResolvedValue(
        makeBill({ remainingAmount: new Prisma.Decimal(4000) }),
      );

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ctx.prisma.terminalCharge.create).not.toHaveBeenCalled();
    });

    it('rechaza terminales de otra sucursal', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.cardTerminal.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.cardTerminal.findFirst).toHaveBeenCalledWith({
        where: { id: 'terminal-1', branchId: 'branch-1' },
      });
    });

    it('rechaza terminales desactivados', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.cardTerminal.findFirst.mockResolvedValue({
        id: 'terminal-1',
        adapter: 'SIMULATED',
        active: false,
      });

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ctx.prisma.terminalCharge.create).not.toHaveBeenCalled();
    });

    it('responde TERMINAL_BUSY cuando el terminal ya tiene un cobro activo', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.terminalCharge.create.mockRejectedValue(uniqueViolation());
      ctx.prisma.terminalCharge.findUnique.mockResolvedValue(null);
      ctx.prisma.terminalCharge.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'other' });

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toMatchObject({ response: { code: 'TERMINAL_BUSY' } });
      expect(ctx.port.start).not.toHaveBeenCalled();
    });

    it('responde BILL_HAS_ACTIVE_CHARGE cuando la cuenta ya tiene un cobro activo', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.terminalCharge.create.mockRejectedValue(uniqueViolation());
      ctx.prisma.terminalCharge.findUnique.mockResolvedValue(null);
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toMatchObject({ response: { code: 'BILL_HAS_ACTIVE_CHARGE' } });
    });

    it('si la carrera de idempotencia la gano otra solicitud devuelve ese cobro', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.terminalCharge.create.mockRejectedValue(uniqueViolation());
      ctx.prisma.terminalCharge.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(makeCharge());
      ctx.advance.advance.mockResolvedValue(makeCharge());

      const result = await ctx.service.create(
        authUser,
        'branch-1',
        dto,
        'key-1',
      );

      expect(result.id).toBe('charge-1');
      expect(ctx.port.start).not.toHaveBeenCalled();
    });

    it('propaga errores de base de datos que no son de unicidad', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.prisma.terminalCharge.create.mockRejectedValue(new Error('db caida'));

      await expect(
        ctx.service.create(authUser, 'branch-1', dto, 'key-1'),
      ).rejects.toThrow('db caida');
    });

    it('si el terminal no recibio el cobro lo cancela', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.port.start.mockRejectedValue(
        new TerminalNotDeliveredError('sin red'),
      );

      await ctx.service.create(authUser, 'branch-1', dto, 'key-1');

      expect(ctx.advance.transition).toHaveBeenCalledWith(
        'charge-1',
        [TerminalChargeStatus.PENDING],
        expect.objectContaining({ status: TerminalChargeStatus.CANCELLED }),
      );
    });

    it('si no se sabe si el terminal recibio el cobro lo deja en UNKNOWN', async () => {
      const ctx = setup();
      happyPath(ctx);
      ctx.port.start.mockRejectedValue(new Error('timeout'));

      await ctx.service.create(authUser, 'branch-1', dto, 'key-1');

      expect(ctx.advance.transition).toHaveBeenCalledWith(
        'charge-1',
        [TerminalChargeStatus.PENDING],
        expect.objectContaining({ status: TerminalChargeStatus.UNKNOWN }),
      );
    });
  });

  describe('get y list', () => {
    it('get devuelve 404 para un cobro de otra sucursal', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.get(authUser, 'branch-1', 'charge-9'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.terminalCharge.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'charge-9', branchId: 'branch-1' },
        }),
      );
    });

    it('get avanza el cobro y devuelve su estado', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(makeCharge());
      ctx.advance.advance.mockResolvedValue(
        makeCharge({ status: TerminalChargeStatus.DECLINED }),
      );

      const result = await ctx.service.get(authUser, 'branch-1', 'charge-1');

      expect(result.status).toBe(TerminalChargeStatus.DECLINED);
      expect(result.active).toBe(false);
    });

    it('list filtra por sucursal, cuenta y solo activos', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findMany.mockResolvedValue([makeCharge()]);

      const result = await ctx.service.list(authUser, 'branch-1', {
        billId: 'bill-1',
        activeOnly: true,
      });

      expect(result).toHaveLength(1);
      expect(ctx.prisma.terminalCharge.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            branchId: 'branch-1',
            billId: 'bill-1',
            status: {
              in: [
                TerminalChargeStatus.PENDING,
                TerminalChargeStatus.SENT,
                TerminalChargeStatus.UNKNOWN,
              ],
            },
          },
          take: 50,
        }),
      );
    });
  });

  describe('cancel', () => {
    it('cancela un cobro SENT, lo audita y devuelve el estado final', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst
        .mockResolvedValueOnce(makeCharge())
        .mockResolvedValueOnce(
          makeCharge({ status: TerminalChargeStatus.CANCELLED }),
        );
      ctx.advance.advance.mockResolvedValue(makeCharge());

      const result = await ctx.service.cancel(authUser, 'branch-1', 'charge-1');

      expect(ctx.port.cancel).toHaveBeenCalledTimes(1);
      expect(ctx.advance.transition).toHaveBeenCalledWith(
        'charge-1',
        [TerminalChargeStatus.PENDING, TerminalChargeStatus.SENT],
        expect.objectContaining({
          status: TerminalChargeStatus.CANCELLED,
          resolvedByStaffId: 'staff-1',
        }),
      );
      expect(ctx.audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          action: 'TERMINAL_CHARGE_CANCELLED',
          entityId: 'charge-1',
        }),
      );
      expect(result.status).toBe(TerminalChargeStatus.CANCELLED);
    });

    it.each([
      TerminalChargeStatus.APPROVED,
      TerminalChargeStatus.UNKNOWN,
      TerminalChargeStatus.DECLINED,
    ])(
      'no toca el terminal si el cobro ya esta en estado %s',
      async (status) => {
        const ctx = setup();
        ctx.prisma.terminalCharge.findFirst.mockResolvedValue(
          makeCharge({ status }),
        );
        ctx.advance.advance.mockResolvedValue(makeCharge({ status }));

        const result = await ctx.service.cancel(
          authUser,
          'branch-1',
          'charge-1',
        );

        expect(result.status).toBe(status);
        expect(ctx.port.cancel).not.toHaveBeenCalled();
        expect(ctx.advance.transition).not.toHaveBeenCalled();
        expect(ctx.audit.record).not.toHaveBeenCalled();
      },
    );

    it('si el terminal no responde responde TERMINAL_UNREACHABLE y no cambia el estado', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(makeCharge());
      ctx.advance.advance.mockResolvedValue(makeCharge());
      ctx.port.cancel.mockRejectedValue(new Error('sin red'));

      await expect(
        ctx.service.cancel(authUser, 'branch-1', 'charge-1'),
      ).rejects.toMatchObject({ response: { code: 'TERMINAL_UNREACHABLE' } });
      expect(ctx.advance.transition).not.toHaveBeenCalled();
    });

    it('si el terminal ya tomo el cobro responde TERMINAL_CANCEL_REFUSED', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(makeCharge());
      ctx.advance.advance.mockResolvedValue(makeCharge());
      ctx.port.cancel.mockResolvedValue({ cancelled: false });

      await expect(
        ctx.service.cancel(authUser, 'branch-1', 'charge-1'),
      ).rejects.toMatchObject({
        response: { code: 'TERMINAL_CANCEL_REFUSED' },
      });
      expect(ctx.advance.transition).not.toHaveBeenCalled();
    });

    it('no audita si otra solicitud cambio el estado primero', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(makeCharge());
      ctx.advance.advance.mockResolvedValue(makeCharge());
      ctx.advance.transition.mockResolvedValue(false);

      await ctx.service.cancel(authUser, 'branch-1', 'charge-1');

      expect(ctx.audit.record).not.toHaveBeenCalled();
    });

    it('devuelve 404 si el cobro es de otra sucursal', async () => {
      const ctx = setup();
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.cancel(authUser, 'branch-1', 'charge-9'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.port.cancel).not.toHaveBeenCalled();
    });
  });

  describe('resolve', () => {
    function unknownCharge(ctx: ReturnType<typeof setup>) {
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(
        makeCharge({ status: TerminalChargeStatus.UNKNOWN }),
      );
      ctx.advance.load.mockResolvedValue(
        makeCharge({ status: TerminalChargeStatus.UNKNOWN }),
      );
    }

    it('solo permite resolver cobros UNKNOWN', async () => {
      const ctx = setup([Role.ADMIN]);
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(makeCharge());
      ctx.advance.load.mockResolvedValue(makeCharge());

      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'NOT_CHARGED',
          },
          requestMeta,
        ),
      ).rejects.toMatchObject({
        response: { code: 'TERMINAL_CHARGE_NOT_UNKNOWN' },
      });
      expect(ctx.advance.transition).not.toHaveBeenCalled();
      expect(ctx.advance.approve).not.toHaveBeenCalled();
    });

    it('NOT_CHARGED cancela el cobro sin registrar un pago y lo audita', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);

      await ctx.service.resolve(
        authUser,
        'branch-1',
        'charge-1',
        {
          resolution: 'NOT_CHARGED',
          note: '  el cliente se fue  ',
        },
        requestMeta,
      );

      expect(ctx.advance.approve).not.toHaveBeenCalled();
      expect(ctx.advance.transition).toHaveBeenCalledWith(
        'charge-1',
        [TerminalChargeStatus.UNKNOWN],
        expect.objectContaining({
          status: TerminalChargeStatus.CANCELLED,
          manualResolution: true,
          resolutionNote: 'el cliente se fue',
          resolvedByStaffId: 'staff-1',
        }),
      );
      expect(ctx.audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          action: 'TERMINAL_CHARGE_RESOLVED_MANUALLY',
          reason: 'el cliente se fue',
        }),
      );
    });

    it('APPROVED exige numero de operacion y metodo', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);

      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'APPROVED',
            paymentMethod: 'DEBIT_CARD',
          },
          requestMeta,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'APPROVED',
            operationNumber: '   ',
            paymentMethod: 'DEBIT_CARD',
          },
          requestMeta,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'APPROVED',
            operationNumber: '123456',
          },
          requestMeta,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(ctx.advance.approve).not.toHaveBeenCalled();
    });

    it('APPROVED registra el pago como resolucion manual con el metodo elegido', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);

      await ctx.service.resolve(
        authUser,
        'branch-1',
        'charge-1',
        {
          resolution: 'APPROVED',
          operationNumber: ' 998877 ',
          paymentMethod: 'DEBIT_CARD',
          cardLast4: '4242',
        },
        requestMeta,
      );

      expect(ctx.advance.approve).toHaveBeenCalledTimes(1);
      const [, approval, options] = ctx.advance.approve.mock.calls[0] as [
        unknown,
        Record<string, unknown>,
        Record<string, unknown>,
      ];

      expect(approval).toMatchObject({
        providerReference: '998877',
        paymentMethod: PaymentMethod.DEBIT_CARD,
        cardLast4: '4242',
      });
      expect(options).toMatchObject({
        from: [TerminalChargeStatus.UNKNOWN],
        manual: true,
        resolvedBy: 'staff-1',
      });
      expect(ctx.audit.record).toHaveBeenCalledTimes(1);
    });

    it('APPROVED con CREDIT_CARD usa tarjeta de credito', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);

      await ctx.service.resolve(
        authUser,
        'branch-1',
        'charge-1',
        {
          resolution: 'APPROVED',
          operationNumber: '1',
          paymentMethod: 'CREDIT_CARD',
        },
        requestMeta,
      );

      const approval = ctx.advance.approve.mock.calls[0][1] as {
        paymentMethod: PaymentMethod;
      };

      expect(approval.paymentMethod).toBe(PaymentMethod.CREDIT_CARD);
    });

    it('un numero de operacion repetido responde 409 y no audita', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);
      ctx.advance.approve.mockRejectedValue(uniqueViolation());

      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'APPROVED',
            operationNumber: '1',
            paymentMethod: 'CREDIT_CARD',
          },
          requestMeta,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(ctx.audit.record).not.toHaveBeenCalled();
    });

    it('propaga otros errores al registrar el pago sin auditar', async () => {
      const ctx = setup([Role.ADMIN]);
      unknownCharge(ctx);
      ctx.advance.approve.mockRejectedValue(
        new ConflictException('La cuenta ya no admite pagos.'),
      );

      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-1',
          {
            resolution: 'APPROVED',
            operationNumber: '1',
            paymentMethod: 'CREDIT_CARD',
          },
          requestMeta,
        ),
      ).rejects.toThrow('La cuenta ya no admite pagos.');
      expect(ctx.audit.record).not.toHaveBeenCalled();
    });

    it('devuelve 404 si el cobro es de otra sucursal', async () => {
      const ctx = setup([Role.ADMIN]);
      ctx.prisma.terminalCharge.findFirst.mockResolvedValue(null);

      await expect(
        ctx.service.resolve(
          authUser,
          'branch-1',
          'charge-9',
          {
            resolution: 'NOT_CHARGED',
          },
          requestMeta,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
