import { Prisma } from '@prisma/client';
import {
  chooseTipAttribution,
  type TipAttributionContext,
} from './attribute-tip';
import { FinalizePaymentService } from './finalize-payment.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

const context = (
  overrides: Partial<TipAttributionContext> = {},
): TipAttributionContext => ({
  assignedStaffUserId: null,
  openedByStaffUserId: null,
  firstOrderStaffUserId: null,
  zoneAttribution: false,
  zoneStaffUserIds: [],
  activeWaiterIds: ['ana', 'beto'],
  agreement: null,
  ...overrides,
});

const agreement = (scope: 'ALL' | 'UNASSIGNED') => ({
  id: 'agreement-1',
  scope,
  members: [{ staffUserId: 'ana', acceptedAt: new Date() }],
});

describe('chooseTipAttribution', () => {
  it('takes the first candidate that is an active waiter', () => {
    expect(
      chooseTipAttribution(
        context({
          assignedStaffUserId: 'cashier',
          openedByStaffUserId: 'beto',
          firstOrderStaffUserId: 'ana',
        }),
      ).tipStaffUserId,
    ).toBe('beto');
  });

  it('uses the zone only when enabled and it has exactly one active waiter', () => {
    const zone = { zoneStaffUserIds: ['ana', 'cashier'] };

    expect(chooseTipAttribution(context(zone)).tipStaffUserId).toBeNull();
    expect(
      chooseTipAttribution(context({ ...zone, zoneAttribution: true }))
        .tipStaffUserId,
    ).toBe('ana');
    expect(
      chooseTipAttribution(
        context({ zoneAttribution: true, zoneStaffUserIds: ['ana', 'beto'] }),
      ).tipStaffUserId,
    ).toBeNull();
  });

  it('pools unknown tips under any scope and keeps non members out', () => {
    expect(
      chooseTipAttribution(context({ agreement: agreement('UNASSIGNED') })),
    ).toEqual({ tipStaffUserId: null, tipAgreementId: 'agreement-1' });
    expect(
      chooseTipAttribution(
        context({
          assignedStaffUserId: 'ana',
          agreement: agreement('UNASSIGNED'),
        }),
      ).tipAgreementId,
    ).toBeNull();
    expect(
      chooseTipAttribution(
        context({ assignedStaffUserId: 'ana', agreement: agreement('ALL') }),
      ).tipAgreementId,
    ).toBe('agreement-1');
    expect(
      chooseTipAttribution(
        context({ assignedStaffUserId: 'beto', agreement: agreement('ALL') }),
      ),
    ).toEqual({ tipStaffUserId: 'beto', tipAgreementId: null });
  });
});

describe('FinalizePaymentService tip attribution', () => {
  const run = async (tipAmount: Prisma.Decimal) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      bill: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          tableSession: {
            assignedStaffUserId: null,
            openedByStaffUserId: 'ana',
            table: { zone: null },
          },
          orders: [],
          branch: {
            settings: null,
            staffUserRoles: [{ staffUserId: 'ana' }],
            tipAgreements: [],
          },
        }),
      },
      paymentAttempt: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      payment: { create: jest.fn().mockResolvedValue({ id: 'p1' }) },
    };

    await new FinalizePaymentService().execute(tx as never, {
      attemptId: 'a1',
      billId: 'bill1',
      amount: new Prisma.Decimal(1100),
      currency: 'CLP',
      provider: 'MANUAL',
      tipAmount,
    });

    const [[{ data }]] = tx.payment.create.mock.calls as unknown as [
      [{ data: Record<string, unknown> }],
    ];

    return { tx, data };
  };

  it('freezes the waiter on the payment row when there is a tip', async () => {
    const { data } = await run(new Prisma.Decimal(100));

    expect(data.tipStaffUserId).toBe('ana');
    expect(data.tipAgreementId).toBeNull();
    expect(data.tipAssignedAt).toBeInstanceOf(Date);
  });

  it('leaves payments without a tip outside the ledger', async () => {
    const { tx, data } = await run(new Prisma.Decimal(0));

    expect(tx.bill.findUniqueOrThrow).not.toHaveBeenCalled();
    expect(data).not.toHaveProperty('tipAssignedAt');
  });
});
