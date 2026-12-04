import { BillStatus, PaymentMethod, Prisma, Role } from '@prisma/client';
import type { ApprovalPinService } from '../../../common/approval/approval-pin.service';
import { lockBill } from '../../billing/application/lock-bill';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { cardTerminalActivity } from '../domain/card-terminal-activity';
import type { CardTerminalRegistry } from '../infrastructure/card-terminal-registry.service';
import type { AdvanceTerminalChargeService } from './advance-terminal-charge.service';
import type { CardTerminalsConfigService } from './card-terminals-config.service';
import { TerminalChargesService } from './terminal-charges.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

const d = (value: number) => new Prisma.Decimal(value);

describe('TerminalChargesService.create', () => {
  const chargeFindUniqueMock = jest.fn();
  const chargeFindFirstMock = jest.fn();
  const chargeCreateMock = jest.fn();
  const billFindFirstMock = jest.fn();
  const billFindUniqueMock = jest.fn();
  const terminalFindFirstMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const advanceLoadMock = jest.fn();
  const transactionMock = jest.fn((callback: (client: unknown) => unknown) =>
    callback(tx),
  );
  const tx = {
    bill: { findUnique: billFindUniqueMock },
    paymentAttempt: { findFirst: attemptFindFirstMock },
    terminalCharge: { create: chargeCreateMock },
  };
  const prisma = {
    terminalCharge: {
      findUnique: chargeFindUniqueMock,
      findFirst: chargeFindFirstMock,
    },
    bill: { findFirst: billFindFirstMock },
    cardTerminal: { findFirst: terminalFindFirstMock },
    $transaction: transactionMock,
  } as unknown as PrismaService;
  const branchAccess = {
    ensureAccess: jest
      .fn()
      .mockResolvedValue({ staffUserId: 'staff-1', roles: [Role.CASHIER] }),
  } as unknown as BranchAccessService;

  const service = new TerminalChargesService(
    prisma,
    branchAccess,
    { record: jest.fn() } as unknown as AuditService,
    { get: jest.fn() } as unknown as CardTerminalRegistry,
    { load: advanceLoadMock } as unknown as AdvanceTerminalChargeService,
    {
      chargeTimeoutMs: 60000,
      assertAdapterAllowed: jest.fn(),
    } as unknown as CardTerminalsConfigService,
    {} as unknown as ApprovalPinService,
  );

  const dto = { billId: 'bill-1', terminalId: 'terminal-1', amount: '5000' };
  const run = () =>
    service.create({ sub: 'user-1' } as JwtPayload, 'branch-1', dto, 'key-1');

  beforeEach(() => {
    jest.clearAllMocks();
    chargeFindUniqueMock.mockResolvedValue(null);
    billFindFirstMock.mockResolvedValue({
      id: 'bill-1',
      status: BillStatus.OPEN,
      remainingAmount: d(9000),
      branch: { restaurant: { currency: 'CLP' } },
      tableSession: { isCounter: true },
    });
    billFindUniqueMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: d(9000),
    });
    terminalFindFirstMock.mockResolvedValue({
      id: 'terminal-1',
      active: true,
      adapter: 'SIMULATED',
    });
    attemptFindFirstMock.mockResolvedValue(null);
    chargeCreateMock.mockResolvedValue({ id: 'charge-1' });
    advanceLoadMock.mockResolvedValue(null);
  });

  it('locks the bill before inserting the charge', async () => {
    await expect(run()).rejects.toMatchObject({
      message: 'No se pudo crear el cobro.',
    });

    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(jest.mocked(lockBill).mock.invocationCallOrder[0]).toBeLessThan(
      chargeCreateMock.mock.invocationCallOrder[0],
    );
    expect(chargeCreateMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a tip above the amount to charge before touching the bill', async () => {
    await expect(
      service.create(
        { sub: 'user-1' } as JwtPayload,
        'branch-1',
        { ...dto, tipAmount: '5001' },
        'key-1',
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TIP_TOO_HIGH' },
    });

    expect(billFindFirstMock).not.toHaveBeenCalled();
    expect(chargeCreateMock).not.toHaveBeenCalled();
  });

  it('refuses the charge when a manual payment took part of the balance after the first read', async () => {
    billFindUniqueMock.mockResolvedValue({
      status: BillStatus.PARTIALLY_PAID,
      remainingAmount: d(3000),
    });

    await expect(run()).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'PAYMENT_EXCEEDS_REMAINING',
        remainingAmount: '3000',
      },
    });

    expect(chargeCreateMock).not.toHaveBeenCalled();
  });

  it('refuses the charge when the bill was closed after the first read', async () => {
    billFindUniqueMock.mockResolvedValue({
      status: BillStatus.PAID,
      remainingAmount: d(0),
    });

    await expect(run()).rejects.toMatchObject({ status: 409 });

    expect(chargeCreateMock).not.toHaveBeenCalled();
  });

  it('refuses the charge while a manual payment attempt is being recorded on the bill', async () => {
    attemptFindFirstMock.mockResolvedValue({ id: 'attempt-1' });

    await expect(run()).rejects.toMatchObject({
      status: 409,
      response: { code: 'PAYMENT_IN_PROGRESS' },
    });

    expect(attemptFindFirstMock).toHaveBeenCalledWith({
      where: expect.objectContaining({
        billId: 'bill-1',
        providerReference: null,
        createdAt: { gte: expect.any(Date) },
      }),
      select: { id: true },
    });
    expect(chargeCreateMock).not.toHaveBeenCalled();
  });

  describe('reconciler wake-up signal', () => {
    const seen = jest.fn();
    let off: () => void;

    beforeEach(() => {
      seen.mockClear();
      off = cardTerminalActivity.on(seen);
    });

    afterEach(() => {
      off();
    });

    it('emits one kick once the charge row is committed', async () => {
      await expect(run()).rejects.toMatchObject({
        message: 'No se pudo crear el cobro.',
      });

      expect(seen.mock.calls).toEqual([['kick']]);
      expect(chargeCreateMock.mock.invocationCallOrder[0]).toBeLessThan(
        seen.mock.invocationCallOrder[0],
      );
    });

    it('emits nothing when the charge cannot be created', async () => {
      billFindUniqueMock.mockResolvedValue({
        status: BillStatus.PAID,
        remainingAmount: d(0),
      });

      await expect(run()).rejects.toMatchObject({ status: 409 });

      expect(seen).not.toHaveBeenCalled();
    });
  });

  describe('when the active charge unique index rejects the insert', () => {
    const uniqueViolation = () =>
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      });

    beforeEach(() => {
      transactionMock.mockImplementationOnce(() =>
        Promise.reject(uniqueViolation()),
      );
    });

    it('reports BILL_HAS_ACTIVE_CHARGE with the charge to resume when the bill already has one, even on the same terminal', async () => {
      chargeFindFirstMock.mockResolvedValueOnce({ id: 'charge-9' });

      await expect(run()).rejects.toMatchObject({
        status: 409,
        response: { code: 'BILL_HAS_ACTIVE_CHARGE', chargeId: 'charge-9' },
      });

      expect(chargeFindFirstMock).toHaveBeenCalledTimes(1);
      expect(chargeFindFirstMock).toHaveBeenCalledWith({
        where: { billId: 'bill-1', status: { in: expect.any(Array) } },
        select: { id: true },
      });
    });

    it('reports TERMINAL_BUSY when only the terminal is occupied by another bill', async () => {
      chargeFindFirstMock
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'charge-8' });

      await expect(run()).rejects.toMatchObject({
        status: 409,
        response: { code: 'TERMINAL_BUSY' },
      });

      expect(chargeFindFirstMock).toHaveBeenLastCalledWith({
        where: { terminalId: 'terminal-1', status: { in: expect.any(Array) } },
        select: { id: true },
      });
    });
  });
});

describe('TerminalChargesService.cancel', () => {
  const chargeFindFirstMock = jest.fn();
  const advanceAdvanceMock = jest.fn();
  const advanceTransitionMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const portCancelMock = jest.fn();
  const auditRecordMock = jest.fn();
  const prisma = {
    terminalCharge: { findFirst: chargeFindFirstMock },
  } as unknown as PrismaService;

  const service = new TerminalChargesService(
    prisma,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { record: auditRecordMock } as unknown as AuditService,
    {
      get: jest.fn().mockReturnValue({ cancel: portCancelMock }),
    } as unknown as CardTerminalRegistry,
    {
      advance: advanceAdvanceMock,
      transition: advanceTransitionMock,
    } as unknown as AdvanceTerminalChargeService,
    {
      chargeTimeoutMs: 60000,
      assertAdapterAllowed: jest.fn(),
    } as unknown as CardTerminalsConfigService,
    {} as unknown as ApprovalPinService,
  );

  const charge = {
    id: 'charge-1',
    status: 'SENT',
    requestedByStaffId: 'cashier-1',
    terminal: {
      adapter: 'SIMULATED',
      name: 'Terminal 1',
      config: null,
      externalId: null,
      branch: { restaurantId: 'restaurant-1' },
    },
    amount: d(5000),
    tipAmount: d(0),
    currency: 'CLP',
    createdAt: new Date('2026-12-01T12:00:00.000Z'),
  };
  const run = () =>
    service.cancel({ sub: 'user-1' } as JwtPayload, 'branch-1', 'charge-1');
  const accessAs = (staffUserId: string, ...roles: Role[]) =>
    ensureAccessMock.mockResolvedValue({
      staffUserId,
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    chargeFindFirstMock.mockResolvedValue(charge);
    advanceAdvanceMock.mockResolvedValue(charge);
    advanceTransitionMock.mockResolvedValue(true);
    portCancelMock.mockResolvedValue({ cancelled: true });
    auditRecordMock.mockResolvedValue(undefined);
  });

  it('does not let a waiter cancel a charge another person started', async () => {
    accessAs('waiter-1', Role.WAITER);

    await expect(run()).rejects.toMatchObject({
      status: 403,
      response: { code: 'TERMINAL_CANCEL_FORBIDDEN' },
    });

    expect(advanceAdvanceMock).not.toHaveBeenCalled();
    expect(portCancelMock).not.toHaveBeenCalled();
    expect(advanceTransitionMock).not.toHaveBeenCalled();
  });

  it('lets a waiter cancel the charge they started themselves', async () => {
    accessAs('waiter-1', Role.WAITER);
    chargeFindFirstMock.mockResolvedValue({
      ...charge,
      requestedByStaffId: 'waiter-1',
    });

    await run();

    expect(portCancelMock).toHaveBeenCalledTimes(1);
    expect(advanceTransitionMock).toHaveBeenCalledWith(
      'charge-1',
      expect.any(Array),
      expect.objectContaining({ resolvedByStaffId: 'waiter-1' }),
    );
  });

  it.each([Role.CASHIER, Role.SUPERVISOR, Role.ADMIN])(
    'lets a %s cancel a charge started by someone else',
    async (role) => {
      accessAs('other-1', role);

      await run();

      expect(portCancelMock).toHaveBeenCalledTimes(1);
      expect(advanceTransitionMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe('TerminalChargesService.resolve', () => {
  const chargeFindFirstMock = jest.fn();
  const advanceLoadMock = jest.fn();
  const advanceApproveMock = jest.fn();
  const advanceTransitionMock = jest.fn();
  const auditRecordMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const listApproversMock = jest.fn();
  const verifyMock = jest.fn();
  const prisma = {
    terminalCharge: { findFirst: chargeFindFirstMock },
  } as unknown as PrismaService;

  const service = new TerminalChargesService(
    prisma,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { record: auditRecordMock } as unknown as AuditService,
    { get: jest.fn() } as unknown as CardTerminalRegistry,
    {
      load: advanceLoadMock,
      approve: advanceApproveMock,
      transition: advanceTransitionMock,
    } as unknown as AdvanceTerminalChargeService,
    {
      chargeTimeoutMs: 60000,
      assertAdapterAllowed: jest.fn(),
    } as unknown as CardTerminalsConfigService,
    {
      listApprovers: listApproversMock,
      verify: verifyMock,
    } as unknown as ApprovalPinService,
  );

  const meta = { ip: '10.0.0.1', userAgent: 'jest' };
  const charge = {
    id: 'charge-1',
    status: 'UNKNOWN',
    terminal: { adapter: 'SIMULATED', name: 'Terminal 1' },
    amount: d(5000),
    tipAmount: d(0),
    currency: 'CLP',
    createdAt: new Date('2026-12-01T12:00:00.000Z'),
  };
  const approvedDto = {
    resolution: 'APPROVED' as const,
    operationNumber: '123456',
    paymentMethod: PaymentMethod.CREDIT_CARD as 'CREDIT_CARD',
    cardLast4: '4242',
  };
  const notChargedDto = { resolution: 'NOT_CHARGED' as const };
  const run = (dto: Parameters<TerminalChargesService['resolve']>[3]) =>
    service.resolve(
      { sub: 'user-1' } as JwtPayload,
      'branch-1',
      'charge-1',
      dto,
      meta,
    );

  const accessAs = (...roles: Role[]) =>
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    accessAs(Role.CASHIER);
    chargeFindFirstMock.mockResolvedValue(charge);
    advanceLoadMock.mockResolvedValue(charge);
    advanceApproveMock.mockResolvedValue(undefined);
    advanceTransitionMock.mockResolvedValue(true);
    auditRecordMock.mockResolvedValue(undefined);
    listApproversMock.mockResolvedValue([
      { staffUserId: 'admin-1', name: 'Ana Admin' },
    ]);
    verifyMock.mockResolvedValue('admin-1');
  });

  it.each([Role.CASHIER, Role.SUPERVISOR])(
    'asks a %s for an administrator PIN before confirming the charge as paid',
    async (role) => {
      accessAs(role);

      await expect(run(approvedDto)).rejects.toMatchObject({
        status: 403,
        response: {
          code: 'TERMINAL_RESOLVE_NEEDS_APPROVAL',
          approvers: [{ staffUserId: 'admin-1', name: 'Ana Admin' }],
        },
      });

      expect(advanceApproveMock).not.toHaveBeenCalled();
      expect(auditRecordMock).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          action: 'TERMINAL_RESOLVE_DENIED',
          entityId: 'charge-1',
          actorStaffUserId: 'staff-1',
        }),
      );
    },
  );

  it('also asks for approval before declaring a charge as not charged', async () => {
    await expect(run(notChargedDto)).rejects.toMatchObject({
      response: { code: 'TERMINAL_RESOLVE_NEEDS_APPROVAL' },
    });

    expect(advanceTransitionMock).not.toHaveBeenCalled();
  });

  it('confirms the payment when a cashier brings a valid administrator PIN and audits the approver', async () => {
    await run({
      ...approvedDto,
      approverStaffUserId: 'admin-1',
      approverPin: '1234',
    });

    expect(verifyMock).toHaveBeenCalledWith(
      expect.objectContaining({ staffUserId: 'staff-1' }),
      'branch-1',
      'admin-1',
      '1234',
      meta,
      expect.objectContaining({
        failureAction: 'TERMINAL_RESOLVE_APPROVAL_FAILED',
        codePrefix: 'TERMINAL_RESOLVE',
      }),
    );
    expect(advanceApproveMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        action: 'TERMINAL_CHARGE_RESOLVED_MANUALLY',
        after: expect.objectContaining({
          resolution: 'APPROVED',
          operationNumber: '123456',
          approverStaffUserId: 'admin-1',
        }),
      }),
    );
  });

  it('does not confirm anything when the administrator PIN is rejected', async () => {
    verifyMock.mockRejectedValue(
      Object.assign(new Error('PIN invalido.'), { status: 403 }),
    );

    await expect(
      run({
        ...approvedDto,
        approverStaffUserId: 'admin-1',
        approverPin: '0000',
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(advanceApproveMock).not.toHaveBeenCalled();
    expect(auditRecordMock).not.toHaveBeenCalled();
  });

  it('lets an ADMIN resolve directly without approver', async () => {
    accessAs(Role.ADMIN);

    await run(approvedDto);

    expect(verifyMock).not.toHaveBeenCalled();
    expect(listApproversMock).not.toHaveBeenCalled();
    expect(advanceApproveMock).toHaveBeenCalledTimes(1);
    expect(auditRecordMock).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        after: expect.objectContaining({ approverStaffUserId: null }),
      }),
    );
  });

  it('lets an ADMIN declare the charge as not charged directly', async () => {
    accessAs(Role.ADMIN, Role.CASHIER);

    await run(notChargedDto);

    expect(verifyMock).not.toHaveBeenCalled();
    expect(advanceTransitionMock).toHaveBeenCalledTimes(1);
  });

  it('refuses to resolve a charge that is not UNKNOWN before asking for any PIN', async () => {
    advanceLoadMock.mockResolvedValue({ ...charge, status: 'APPROVED' });

    await expect(run(approvedDto)).rejects.toMatchObject({
      response: { code: 'TERMINAL_CHARGE_NOT_UNKNOWN' },
    });

    expect(listApproversMock).not.toHaveBeenCalled();
    expect(verifyMock).not.toHaveBeenCalled();
  });
});

describe('TerminalChargesService.list', () => {
  const listUser = { profileId: 'staff-1' } as unknown as JwtPayload;
  const CURSOR_ID = '11111111-1111-1111-1111-111111111111';

  function build() {
    const listPrisma = {
      terminalCharge: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const listAccess = { ensureAccess: jest.fn().mockResolvedValue({}) };
    const listService = new TerminalChargesService(
      listPrisma as never,
      listAccess as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    return { listService, listPrisma, listAccess };
  }

  it('keeps the old defaults: newest 50, scoped to the branch, id as tie-break', async () => {
    const { listService, listPrisma, listAccess } = build();

    await listService.list(listUser, 'br-1', {});

    expect(listAccess.ensureAccess).toHaveBeenCalledWith(
      listUser,
      'br-1',
      expect.arrayContaining([Role.ADMIN, Role.CASHIER]),
    );
    expect(listPrisma.terminalCharge.findMany).toHaveBeenCalledWith({
      where: { branchId: 'br-1' },
      include: { terminal: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
  });

  it('pages with a (createdAt, id) keyset and honours the page size', async () => {
    const { listService, listPrisma } = build();
    const before = '2026-11-19T15:00:00.000Z';

    await listService.list(listUser, 'br-1', {
      billId: 'bill-1',
      before,
      beforeId: CURSOR_ID,
      limit: 20,
    });

    expect(listPrisma.terminalCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId: 'br-1',
          billId: 'bill-1',
          AND: [
            {
              OR: [
                { createdAt: { lt: new Date(before) } },
                { createdAt: new Date(before), id: { lt: CURSOR_ID } },
              ],
            },
          ],
        },
        take: 20,
      }),
    );
  });

  it('accepts a bare before cursor', async () => {
    const { listService, listPrisma } = build();
    const before = '2026-11-19T15:00:00.000Z';

    await listService.list(listUser, 'br-1', { before });

    expect(listPrisma.terminalCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId: 'br-1',
          AND: [{ createdAt: { lt: new Date(before) } }],
        },
      }),
    );
  });
});
