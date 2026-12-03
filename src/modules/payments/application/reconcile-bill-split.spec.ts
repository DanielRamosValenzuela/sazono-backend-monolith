import {
  BillSplitParticipantStatus,
  BillSplitStatus,
  Prisma,
} from '@prisma/client';
import { reconcileBillSplit } from './reconcile-bill-split';
import { updateBillSplitStatus } from './update-bill-split-status';

const d = (value: number) => new Prisma.Decimal(value);

type ParticipantRow = {
  status: BillSplitParticipantStatus;
  allocatedAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
};

function buildTx(options: {
  split: { id: string; participants: ParticipantRow[] } | null;
  remainingAmount: number;
}) {
  const splitUpdate = jest.fn().mockResolvedValue({});
  const participantUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = {
    billSplit: {
      findFirst: jest.fn().mockResolvedValue(options.split),
      update: splitUpdate,
    },
    billSplitParticipant: { updateMany: participantUpdateMany },
    bill: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ remainingAmount: d(options.remainingAmount) }),
    },
  };

  return { tx: tx as never, splitUpdate, participantUpdateMany, raw: tx };
}

const pending = (amount: number): ParticipantRow => ({
  status: BillSplitParticipantStatus.PENDING,
  allocatedAmount: d(amount),
  paidAmount: d(0),
});

describe('reconcileBillSplit', () => {
  it('does nothing when the bill has no active split', async () => {
    const { tx, splitUpdate } = buildTx({ split: null, remainingAmount: 9000 });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(false);

    expect(splitUpdate).not.toHaveBeenCalled();
  });

  it('leaves a split alone while the unpaid shares add up to the bill balance', async () => {
    const { tx, splitUpdate } = buildTx({
      split: { id: 'split-1', participants: [pending(5000), pending(4000)] },
      remainingAmount: 9000,
    });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(false);

    expect(splitUpdate).not.toHaveBeenCalled();
  });

  it('cancels the unpaid shares when more items raised the balance', async () => {
    const { tx, splitUpdate, participantUpdateMany } = buildTx({
      split: {
        id: 'split-1',
        participants: [pending(17400), pending(17400)],
      },
      remainingAmount: 37800,
    });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(true);

    expect(splitUpdate).toHaveBeenCalledWith({
      where: { id: 'split-1' },
      data: { status: BillSplitStatus.CANCELLED },
    });
    expect(participantUpdateMany).toHaveBeenCalledWith({
      where: {
        billSplitId: 'split-1',
        status: {
          in: [
            BillSplitParticipantStatus.PENDING,
            BillSplitParticipantStatus.PARTIALLY_PAID,
            BillSplitParticipantStatus.FAILED,
          ],
        },
      },
      data: { status: BillSplitParticipantStatus.CANCELLED },
    });
  });

  it('cancels the split when staff collected part of the balance', async () => {
    const { tx, splitUpdate } = buildTx({
      split: { id: 'split-1', participants: [pending(5000), pending(5000)] },
      remainingAmount: 5000,
    });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(true);

    expect(splitUpdate).toHaveBeenCalledTimes(1);
  });

  it('cancels the split when the bill was fully paid by staff', async () => {
    const { tx, splitUpdate } = buildTx({
      split: { id: 'split-1', participants: [pending(5000), pending(5000)] },
      remainingAmount: 0,
    });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(true);

    expect(splitUpdate).toHaveBeenCalledTimes(1);
  });

  it('keeps paid participants untouched and only counts what is still owed', async () => {
    const paid: ParticipantRow = {
      status: BillSplitParticipantStatus.PAID,
      allocatedAmount: d(5000),
      paidAmount: d(5000),
    };
    const inSync = buildTx({
      split: { id: 'split-1', participants: [paid, pending(4000)] },
      remainingAmount: 4000,
    });

    await expect(reconcileBillSplit(inSync.tx, 'bill-1')).resolves.toBe(false);

    const stale = buildTx({
      split: { id: 'split-1', participants: [paid, pending(4000)] },
      remainingAmount: 7000,
    });

    await expect(reconcileBillSplit(stale.tx, 'bill-1')).resolves.toBe(true);

    expect(
      (
        stale.participantUpdateMany.mock.calls[0] as [
          { where: { status: { in: string[] } } },
        ]
      )[0].where.status.in,
    ).not.toContain(BillSplitParticipantStatus.PAID);
  });

  it('counts a partially paid participant by what is left of the share', async () => {
    const partial: ParticipantRow = {
      status: BillSplitParticipantStatus.PARTIALLY_PAID,
      allocatedAmount: d(6000),
      paidAmount: d(2000),
    };
    const { tx } = buildTx({
      split: { id: 'split-1', participants: [partial, pending(3000)] },
      remainingAmount: 7000,
    });

    await expect(reconcileBillSplit(tx, 'bill-1')).resolves.toBe(false);
  });
});

describe('updateBillSplitStatus', () => {
  it('never revives a cancelled split when a late payment is booked', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const tx = {
      billSplitParticipant: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { status: BillSplitParticipantStatus.PAID },
            { status: BillSplitParticipantStatus.CANCELLED },
          ]),
      },
      billSplit: { updateMany },
    };

    await updateBillSplitStatus(tx as never, 'split-1');

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'split-1', status: { not: BillSplitStatus.CANCELLED } },
      data: { status: BillSplitStatus.PARTIALLY_PAID },
    });
  });
});
