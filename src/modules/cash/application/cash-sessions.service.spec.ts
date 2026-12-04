import { CashMovementType, Prisma, Role } from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { CashMovementsService } from './cash-movements.service';
import { CashSessionsService } from './cash-sessions.service';

const authUser = {
  sub: 'a',
  profileType: LoginProfileType.STAFF,
  profileId: 's1',
  restaurantId: 'r1',
};
const meta = { ip: null, userAgent: null };
const D = (value: number) => new Prisma.Decimal(value);

function sessionRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cs1',
    branchId: 'b1',
    registerLabel: 'Caja 1',
    status: 'OPEN',
    cashierStaffUserId: 's1',
    openedAt: new Date('2026-11-18T12:00:00Z'),
    closedAt: null,
    forced: false,
    openingFloat: D(20000),
    expectedCash: null,
    cashSalesAmount: null,
    movementsAmount: null,
    countedCash: null,
    difference: null,
    closingNote: null,
    denominations: null,
    cashier: { firstName: 'Ana', lastName: 'Cajera' },
    closedBy: null,
    ...overrides,
  };
}

function build(roles: Role[] = [Role.CASHIER]) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'cs1' }]),
    cashSession: {
      create: jest.fn().mockResolvedValue(sessionRecord()),
      findUniqueOrThrow: jest.fn().mockResolvedValue(sessionRecord()),
      update: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(
            sessionRecord({
              ...data,
              status: 'CLOSED',
              closedAt: new Date(),
              cashSalesAmount: data.cashSalesAmount,
            }),
          ),
        ),
    },
    payment: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: D(50000) } }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    cashMovement: {
      groupBy: jest
        .fn()
        .mockResolvedValue([
          { type: CashMovementType.CASH_OUT, _sum: { amount: D(-5000) } },
        ]),
    },
    bill: { count: jest.fn().mockResolvedValue(2) },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) =>
      cb(tx),
    ) as jest.Mock,
    cashSession: {
      ...tx.cashSession,
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const access = {
    ensureAccess: jest.fn().mockResolvedValue({
      staffUserId: 's1',
      restaurantId: 'r1',
      branchId: 'b1',
      roles,
    }),
  };
  const audit = { record: jest.fn() };
  const service = new CashSessionsService(
    prisma as never,
    access as never,
    audit as never,
  );

  return { service, tx, prisma, audit, access };
}

describe('CashSessionsService', () => {
  it('opens a session and audits it', async () => {
    const { service, audit } = build();
    const result = await service.open(
      authUser,
      'b1',
      { openingFloat: '20000' },
      meta,
    );

    expect(result.expectedCash).toBe('20000');
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'CASH_SESSION_OPENED' }),
    );
  });

  it('lets a supervisor open a caja and audits the supervisor role', async () => {
    const { service, audit, access } = build([Role.SUPERVISOR]);

    await service.open(authUser, 'b1', { openingFloat: '20000' }, meta);

    expect(access.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'b1',
      [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER],
      { fresh: true },
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'CASH_SESSION_OPENED',
        actorRole: Role.SUPERVISOR,
      }),
    );
  });

  it('returns the existing session when the same cashier retries the same opening', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    prisma.cashSession.findMany.mockResolvedValue([sessionRecord()]);
    const result = await service.open(
      authUser,
      'b1',
      { openingFloat: '20000' },
      meta,
    );

    expect(result.id).toBe('cs1');
  });

  it('rejects an opening race lost to another cashier on the same register', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    prisma.cashSession.findMany.mockResolvedValue([
      sessionRecord({ cashierStaffUserId: 's2' }),
    ]);

    await expect(
      service.open(authUser, 'b1', { openingFloat: '20000' }, meta),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_ALREADY_OPEN' },
    });
  });

  it('rejects when the cashier already has another register open', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    prisma.cashSession.findMany.mockResolvedValue([
      sessionRecord({ registerLabel: 'Barra' }),
    ]);

    await expect(
      service.open(authUser, 'b1', { openingFloat: '20000' }, meta),
    ).rejects.toMatchObject({
      response: { code: 'CASHIER_HAS_OPEN_SESSION' },
    });
  });

  it('closes with expected = float + cash sales + signed movements and stores the difference', async () => {
    const { service, tx } = build();
    const result = await service.close(
      authUser,
      'b1',
      'cs1',
      { countedCash: '64000', closingNote: 'faltaron 1000' },
      meta,
    );

    expect(tx.cashSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          expectedCash: D(65000),
          difference: D(-1000),
          movementsAmount: D(-5000),
        }),
      }),
    );
    expect(result.warnings).toEqual({
      openBills: 2,
      partialBillsCollectedInSession: 2,
    });
  });

  it('requires a note when there is a difference', async () => {
    const { service } = build();

    await expect(
      service.close(authUser, 'b1', 'cs1', { countedCash: '64000' }, meta),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_NOTE_REQUIRED' },
    });
  });

  it('closes without note when counted equals expected', async () => {
    const { service } = build();
    const result = await service.close(
      authUser,
      'b1',
      'cs1',
      { countedCash: '65000' },
      meta,
    );

    expect(result.session.difference).toBe('0');
  });

  it('blocks a cashier closing someone elses session', async () => {
    const { service, tx } = build();
    tx.cashSession.findUniqueOrThrow.mockResolvedValue(
      sessionRecord({ cashierStaffUserId: 's2' }),
    );

    await expect(
      service.close(authUser, 'b1', 'cs1', { countedCash: '65000' }, meta),
    ).rejects.toMatchObject({ response: { code: 'CASH_SESSION_NOT_OWNER' } });
  });

  it('rejects closing an already closed session', async () => {
    const { service, tx } = build();
    tx.cashSession.findUniqueOrThrow.mockResolvedValue(
      sessionRecord({ status: 'CLOSED' }),
    );

    await expect(
      service.close(authUser, 'b1', 'cs1', { countedCash: '0' }, meta),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_ALREADY_CLOSED' },
    });
  });

  it('force close needs a reason and marks the session forced', async () => {
    const { service, tx } = build([Role.SUPERVISOR]);
    tx.cashSession.findUniqueOrThrow.mockResolvedValue(
      sessionRecord({ cashierStaffUserId: 's2' }),
    );

    await expect(
      service.forceClose(authUser, 'b1', 'cs1', { countedCash: '65000' }, meta),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_NOTE_REQUIRED' },
    });

    await service.forceClose(
      authUser,
      'b1',
      'cs1',
      { countedCash: '65000', closingNote: 'turno olvidado' },
      meta,
    );

    expect(tx.cashSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ forced: true }),
      }),
    );
  });

  it('rejects invalid denominations', async () => {
    const { service } = build();

    await expect(
      service.close(
        authUser,
        'b1',
        'cs1',
        { countedCash: '65000', denominations: { abc: 2 } },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_DENOMINATIONS_INVALID' },
    });
  });
});

describe('CashSessionsService denominations', () => {
  it('rejects denominations that do not add up to the counted cash', async () => {
    const { service } = build();

    await expect(
      service.close(
        authUser,
        'b1',
        'cs1',
        { countedCash: '65000', denominations: { '20000': 2, '10000': 2 } },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_DENOMINATIONS_MISMATCH' },
    });
  });
});

describe('CashMovementsService', () => {
  function buildMovements(options: {
    session?: boolean;
    require?: boolean;
    hadSession?: boolean;
    roles?: Role[];
    expected?: { sales: number; movements: number; opening: number };
  }) {
    const created = {
      id: 'm1',
      type: CashMovementType.CASH_OUT,
      amount: D(-5000),
      reason: 'Hielo',
      cashSessionId: options.session === false ? null : 'cs1',
      staffUserId: 's1',
      createdAt: new Date('2026-11-18T13:00:00Z'),
      staffUser: { firstName: 'Ana', lastName: 'Cajera' },
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue(options.session === false ? [] : [{ id: 'cs1' }]),
      cashSession: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          openingFloat: D(options.expected?.opening ?? 20000),
        }),
      },
      payment: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: D(options.expected?.sales ?? 0) },
        }),
      },
      cashMovement: {
        create: jest.fn().mockResolvedValue(created),
        groupBy: jest.fn().mockResolvedValue([
          {
            type: CashMovementType.CASH_OUT,
            _sum: { amount: D(options.expected?.movements ?? 0) },
          },
        ]),
      },
      branchSettings: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ requireOpenCashSession: !!options.require }),
      },
    };
    const prisma = {
      cashMovement: { findFirst: jest.fn().mockResolvedValue(null) },
      cashSession: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            (options.hadSession ?? options.session !== false)
              ? { id: 'cs1' }
              : null,
          ),
      },
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const access = {
      ensureAccess: jest.fn().mockResolvedValue({
        staffUserId: 's1',
        restaurantId: 'r1',
        branchId: 'b1',
        roles: options.roles ?? [Role.CASHIER],
      }),
    };
    const audit = { record: jest.fn() };
    const service = new CashMovementsService(
      prisma as never,
      access as never,
      audit as never,
    );

    return { service, tx, prisma, audit, created, access };
  }

  it('stores CASH_OUT as a negative amount linked to the open session', async () => {
    const { service, tx, audit } = buildMovements({});
    const result = await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_OUT', amount: '5000', reason: 'Hielo' },
      meta,
    );

    expect(tx.cashMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amount: D(-5000),
          cashSessionId: 'cs1',
          idempotencyKey: 'key-12345678',
        }),
      }),
    );
    expect(result.amount).toBe('-5000');
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'CASH_MOVEMENT_CREATED' }),
    );
  });

  it('lets a supervisor register movements and audits the supervisor role', async () => {
    const { service, audit, access } = buildMovements({
      roles: [Role.SUPERVISOR],
    });

    await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_IN', amount: '3000', reason: 'Cambio' },
      meta,
    );

    expect(access.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'b1',
      [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER],
      { fresh: true },
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ actorRole: Role.SUPERVISOR }),
    );
  });

  it('rejects a CASH_OUT larger than the expected drawer cash and creates nothing', async () => {
    const { service, tx } = buildMovements({
      expected: { opening: 20000, sales: 10000, movements: -5000 },
    });

    await expect(
      service.create(
        authUser,
        'b1',
        'key-12345678',
        { type: 'CASH_OUT', amount: '25001', reason: 'Proveedor' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_OUT_EXCEEDS_DRAWER', available: '25000' },
    });
    expect(tx.cashMovement.create).not.toHaveBeenCalled();
  });

  it('accepts a CASH_OUT equal to the expected drawer cash after locking the session first', async () => {
    const { service, tx } = buildMovements({
      expected: { opening: 20000, sales: 10000, movements: -5000 },
    });

    await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_OUT', amount: '25000', reason: 'Proveedor' },
      meta,
    );

    expect(tx.cashMovement.create).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.cashMovement.create.mock.invocationCallOrder[0],
    );
  });

  it('never caps CASH_IN or a CASH_OUT without a session', async () => {
    const cashIn = buildMovements({
      expected: { opening: 0, sales: 0, movements: 0 },
    });
    await cashIn.service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_IN', amount: '900000', reason: 'Cambio' },
      meta,
    );
    expect(cashIn.tx.cashMovement.create).toHaveBeenCalled();

    const sessionless = buildMovements({ session: false });
    await sessionless.service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_OUT', amount: '900000', reason: 'Hielo' },
      meta,
    );
    expect(sessionless.tx.cashMovement.create).toHaveBeenCalled();
  });

  it('stores CASH_IN as positive', async () => {
    const { service, tx } = buildMovements({});

    await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_IN', amount: '3000', reason: 'Cambio' },
      meta,
    );

    expect(tx.cashMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount: D(3000) }),
      }),
    );
  });

  it('records without session when none is open and it is not required', async () => {
    const { service, tx } = buildMovements({ session: false });

    await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_OUT', amount: '5000', reason: 'Hielo' },
      meta,
    );

    expect(tx.cashMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cashSessionId: null }),
      }),
    );
  });

  it('rejects a movement whose session closed during the request', async () => {
    const { service, tx } = buildMovements({
      session: false,
      hadSession: true,
    });

    await expect(
      service.create(
        authUser,
        'b1',
        'key-12345678',
        { type: 'CASH_OUT', amount: '5000', reason: 'Hielo' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_ALREADY_CLOSED' },
    });
    expect(tx.cashMovement.create).not.toHaveBeenCalled();
  });

  it('requires an open session when the branch demands it', async () => {
    const { service } = buildMovements({ session: false, require: true });

    await expect(
      service.create(
        authUser,
        'b1',
        'key-12345678',
        { type: 'CASH_OUT', amount: '5000', reason: 'Hielo' },
        meta,
      ),
    ).rejects.toMatchObject({ response: { code: 'CASH_SESSION_REQUIRED' } });
  });

  it('replays an identical request and rejects a reused key with other data', async () => {
    const { service, prisma, created, tx } = buildMovements({});
    prisma.cashMovement.findFirst.mockResolvedValue(created);

    const replayed = await service.create(
      authUser,
      'b1',
      'key-12345678',
      { type: 'CASH_OUT', amount: '5000', reason: 'Hielo' },
      meta,
    );

    expect(replayed.id).toBe('m1');
    expect(tx.cashMovement.create).not.toHaveBeenCalled();

    await expect(
      service.create(
        authUser,
        'b1',
        'key-12345678',
        { type: 'CASH_OUT', amount: '9000', reason: 'Hielo' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_IDEMPOTENCY_KEY_REUSED' },
    });
  });

  it('locks and links an explicit session, and maps closed or missing ones', async () => {
    const { service, tx } = buildMovements({});

    await service.createAdjustment(
      authUser,
      'b1',
      'key-12345678',
      { amount: '-500', reason: 'Ajuste', cashSessionId: 'cs1' },
      meta,
    );

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.cashMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cashSessionId: 'cs1' }),
      }),
    );

    tx.$queryRaw.mockResolvedValue([]);
    tx.cashSession.findFirst.mockResolvedValueOnce({ id: 'cs1' });
    await expect(
      service.createAdjustment(
        authUser,
        'b1',
        'key-12345679',
        { amount: '-500', reason: 'Ajuste', cashSessionId: 'cs1' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_ALREADY_CLOSED' },
    });
    await expect(
      service.createAdjustment(
        authUser,
        'b1',
        'key-12345679',
        { amount: '-500', reason: 'Ajuste', cashSessionId: 'cs1' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_SESSION_NOT_FOUND' },
    });
  });

  it('rejects an adjustment replay that targets another session', async () => {
    const { service, prisma, created } = buildMovements({});
    prisma.cashMovement.findFirst.mockResolvedValue({
      ...created,
      type: CashMovementType.ADJUSTMENT,
      amount: D(-500),
      reason: 'Ajuste',
    });
    const body = { amount: '-500', reason: 'Ajuste' };

    await expect(
      service.createAdjustment(
        authUser,
        'b1',
        'key-12345678',
        { ...body, cashSessionId: 'cs2' },
        meta,
      ),
    ).rejects.toMatchObject({
      response: { code: 'CASH_IDEMPOTENCY_KEY_REUSED' },
    });

    const replayed = await service.createAdjustment(
      authUser,
      'b1',
      'key-12345678',
      { ...body, cashSessionId: 'cs1' },
      meta,
    );

    expect(replayed.id).toBe('m1');
  });
});

describe('CashSessionsService list', () => {
  it('computes the figures of every listed session with two grouped queries', async () => {
    const { service, prisma } = build();
    prisma.cashSession.findMany.mockResolvedValue([
      sessionRecord({ id: 'cs1', openingFloat: D(20000) }),
      sessionRecord({ id: 'cs2', openingFloat: D(10000) }),
      sessionRecord({ id: 'cs3', openingFloat: D(0) }),
    ]);
    prisma.payment.groupBy.mockResolvedValue([
      { cashSessionId: 'cs1', _sum: { amount: D(40000) } },
      { cashSessionId: 'cs2', _sum: { amount: D(5000) } },
    ]);
    prisma.cashMovement.groupBy.mockResolvedValue([
      {
        cashSessionId: 'cs1',
        type: CashMovementType.CASH_OUT,
        _sum: { amount: D(-3000) },
      },
      {
        cashSessionId: 'cs1',
        type: CashMovementType.CASH_IN,
        _sum: { amount: D(1000) },
      },
      {
        cashSessionId: 'cs2',
        type: CashMovementType.REFUND_OUT,
        _sum: { amount: D(-2000) },
      },
    ]);

    const { sessions } = await service.list(authUser, 'b1', {});

    expect(sessions.map((session) => session.expectedCash)).toEqual([
      '58000',
      '13000',
      '0',
    ]);
    expect(sessions[0]).toMatchObject({
      cashSalesAmount: '40000',
      cashInAmount: '1000',
      cashOutAmount: '-3000',
    });
    expect(sessions[1].refundOutAmount).toBe('-2000');
    expect(prisma.payment.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.cashMovement.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.payment.aggregate).not.toHaveBeenCalled();
    expect(prisma.payment.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          cashSessionId: { in: ['cs1', 'cs2', 'cs3'] },
        }),
      }),
    );
  });

  it('skips the aggregate queries when there are no sessions', async () => {
    const { service, prisma } = build();

    const { sessions } = await service.list(authUser, 'b1', {});

    expect(sessions).toEqual([]);
    expect(prisma.payment.groupBy).not.toHaveBeenCalled();
    expect(prisma.cashMovement.groupBy).not.toHaveBeenCalled();
  });
});

describe('CashSessionsService closed figures', () => {
  it('serves stored sales and movements for a closed session', async () => {
    const { service, prisma } = build();
    prisma.cashSession.findMany.mockResolvedValue([
      sessionRecord({
        status: 'CLOSED',
        cashSalesAmount: D(40000),
        movementsAmount: D(-1000),
        expectedCash: D(59000),
      }),
    ]);

    const {
      sessions: [session],
    } = await service.list(authUser, 'b1', {});

    expect(session.cashSalesAmount).toBe('40000');
    expect(session.movementsAmount).toBe('-1000');
    expect(session.expectedCash).toBe('59000');
  });
});

describe('CashSessionsService computeFigures', () => {
  function trackedClient() {
    const state = { running: 0, max: 0 };
    const read = <T>(value: T) =>
      jest.fn(async () => {
        state.running += 1;
        state.max = Math.max(state.max, state.running);
        await new Promise((resolve) => setTimeout(resolve, 2));
        state.running -= 1;

        return value;
      });

    return {
      state,
      client: {
        payment: { aggregate: read({ _sum: { amount: D(40000) } }) },
        cashMovement: {
          groupBy: read([
            { type: CashMovementType.CASH_OUT, _sum: { amount: D(-1000) } },
          ]),
        },
      },
    };
  }

  it('reads sales and movements one at a time by default, which is what a transaction needs', async () => {
    const { service } = build();
    const { client, state } = trackedClient();

    const figures = await service.computeFigures(
      client as never,
      'cs1',
      D(20000),
    );

    expect(state.max).toBe(1);
    expect(figures.expectedCash.toString()).toBe('59000');
  });

  it('reads both together when asked to, for the pooled client', async () => {
    const { service } = build();
    const { client, state } = trackedClient();

    const figures = await service.computeFigures(
      client as never,
      'cs1',
      D(20000),
      true,
    );

    expect(state.max).toBe(2);
    expect(figures.expectedCash.toString()).toBe('59000');
  });
});

describe('CashSessionsService closePreview', () => {
  function buildPreview(
    roles: Role[],
    session: Record<string, unknown> | null,
  ) {
    const built = build(roles);
    const findFirst = jest.fn().mockResolvedValue(session);
    (built.prisma.cashSession as Record<string, unknown>).findFirst = findFirst;
    built.prisma.bill.count.mockResolvedValueOnce(4).mockResolvedValueOnce(1);

    return { ...built, findFirst };
  }

  const own = { id: 'cs1', status: 'OPEN', cashierStaffUserId: 's1' };
  const other = { id: 'cs1', status: 'OPEN', cashierStaffUserId: 's2' };

  it('returns both counts for the owner without a transaction or audit', async () => {
    const { service, prisma, audit, findFirst } = buildPreview(
      [Role.CASHIER],
      own,
    );

    await expect(service.closePreview(authUser, 'b1', 'cs1')).resolves.toEqual({
      sessionId: 'cs1',
      openBills: 4,
      partialBillsCollectedInSession: 1,
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'cs1', branchId: 'b1' },
      select: { id: true, status: true, cashierStaffUserId: true },
    });
    expect(prisma.bill.count).toHaveBeenCalledTimes(2);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('counts open bills of the whole branch and partial bills of the session', async () => {
    const { service, prisma } = buildPreview([Role.CASHIER], own);

    await service.closePreview(authUser, 'b1', 'cs1');

    expect(prisma.bill.count).toHaveBeenNthCalledWith(1, {
      where: { branchId: 'b1', status: { in: ['OPEN', 'PARTIALLY_PAID'] } },
    });
    expect(prisma.bill.count).toHaveBeenNthCalledWith(2, {
      where: {
        branchId: 'b1',
        status: 'PARTIALLY_PAID',
        payments: { some: { cashSessionId: 'cs1' } },
      },
    });
  });

  it('rejects a cashier asking for someone elses session', async () => {
    const { service, prisma } = buildPreview([Role.CASHIER], other);

    await expect(
      service.closePreview(authUser, 'b1', 'cs1'),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'CASH_SESSION_NOT_OWNER' },
    });
    expect(prisma.bill.count).not.toHaveBeenCalled();
  });

  it.each([[Role.ADMIN], [Role.SUPERVISOR]])(
    'lets %s preview a session of another cashier',
    async (role) => {
      const { service } = buildPreview([role], other);

      await expect(
        service.closePreview(authUser, 'b1', 'cs1'),
      ).resolves.toMatchObject({ sessionId: 'cs1', openBills: 4 });
    },
  );

  it('rejects an already closed session with 409', async () => {
    const { service } = buildPreview([Role.CASHIER], {
      ...own,
      status: 'CLOSED',
    });

    await expect(
      service.closePreview(authUser, 'b1', 'cs1'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'CASH_SESSION_ALREADY_CLOSED' },
    });
  });

  it('answers 404 when the session is not in that branch', async () => {
    const { service } = buildPreview([Role.ADMIN], null);

    await expect(
      service.closePreview(authUser, 'b1', 'cs1'),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'CASH_SESSION_NOT_FOUND' },
    });
  });

  it('checks branch access with the cash roles', async () => {
    const { service, access } = buildPreview([Role.CASHIER], own);

    await service.closePreview(authUser, 'b1', 'cs1');

    expect(access.ensureAccess).toHaveBeenCalledWith(authUser, 'b1', [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
    ]);
  });

  it('keeps the close warnings inside the transaction', async () => {
    const { service, tx } = build([Role.CASHIER]);
    tx.cashSession.findUniqueOrThrow.mockResolvedValue(sessionRecord());

    const result = await service.close(
      authUser,
      'b1',
      'cs1',
      { countedCash: '65000' },
      meta,
    );

    expect(result.warnings).toEqual({
      openBills: 2,
      partialBillsCollectedInSession: 2,
    });
  });
});
