import { BillStatus, Prisma, Role } from '@prisma/client';
import { lockBill } from '../../billing/application/lock-bill';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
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
  const chargeCreateMock = jest.fn();
  const billFindFirstMock = jest.fn();
  const billFindUniqueMock = jest.fn();
  const terminalFindFirstMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const advanceLoadMock = jest.fn();
  const tx = {
    bill: { findUnique: billFindUniqueMock },
    paymentAttempt: { findFirst: attemptFindFirstMock },
    terminalCharge: { create: chargeCreateMock },
  };
  const prisma = {
    terminalCharge: { findUnique: chargeFindUniqueMock },
    bill: { findFirst: billFindFirstMock },
    cardTerminal: { findFirst: terminalFindFirstMock },
    $transaction: jest.fn((callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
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
    { chargeTimeoutMs: 60000 } as unknown as CardTerminalsConfigService,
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
});
