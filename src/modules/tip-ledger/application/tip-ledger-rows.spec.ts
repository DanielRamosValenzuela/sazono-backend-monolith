import { Prisma } from '@prisma/client';
import { summarizeTips, type LedgerRow } from './tip-ledger-rows';

const row = (pending: number, method: string, paidAt: string): LedgerRow => ({
  id: paidAt,
  staffUserId: 'ana',
  agreementId: null,
  method,
  paidAt: new Date(paidAt),
  amount: new Prisma.Decimal(1000),
  tipAmount: new Prisma.Decimal(100),
  refundedTipAmount: new Prisma.Decimal(0),
  pending: new Prisma.Decimal(pending),
});

const rows = [
  row(100, 'CASH', '2026-12-01T15:00:00.000Z'),
  row(200, 'DEBIT_CARD', '2026-12-04T15:00:00.000Z'),
  row(-50, 'DEBIT_CARD', '2026-12-02T15:00:00.000Z'),
];
const rules = {
  country: 'CL',
  timeZone: 'America/Santiago',
  businessDayStartHour: 4,
};

describe('summarizeTips', () => {
  it('never nets refunds after delivery against pending money', () => {
    const bucket = summarizeTips(rows, rules, new Date('2026-12-07T15:00:00Z'));

    expect(bucket).toMatchObject({
      amount: '300',
      payments: 2,
      refundedAfterDelivery: '-50',
      oldestNonCashAt: '2026-12-04T15:00:00.000Z',
      dueDate: '2026-12-16',
      overdue: false,
    });
  });

  it('marks overdue after seven business days', () => {
    expect(
      summarizeTips(rows, rules, new Date('2026-12-17T15:00:00Z')).overdue,
    ).toBe(true);
  });

  it('shows no due date outside Chile', () => {
    expect(
      summarizeTips(
        rows,
        { ...rules, country: 'PE' },
        new Date('2027-01-30T15:00:00Z'),
      ),
    ).toMatchObject({ dueDate: null, overdue: false });
  });
});
