import { ForbiddenException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  PaymentAttemptStatus,
  Role,
} from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { lockBill } from '../../billing/application/lock-bill';
import { CancelBillSplitService } from './cancel-bill-split.service';

jest.mock('../../billing/application/lock-bill', () => ({
  lockBill: jest.fn().mockResolvedValue(undefined),
}));

describe('CancelBillSplitService', () => {
  const billFindUniqueMock = jest.fn();
  const splitFindFirstMock = jest.fn();
  const splitFindUniqueOrThrowMock = jest.fn();
  const splitUpdateMock = jest.fn();
  const participantUpdateManyMock = jest.fn();
  const attemptFindFirstMock = jest.fn();
  const auditRecordMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const tx = {
    billSplit: {
      findFirst: splitFindFirstMock,
      findUniqueOrThrow: splitFindUniqueOrThrowMock,
      update: splitUpdateMock,
    },
    billSplitParticipant: { updateMany: participantUpdateManyMock },
    paymentAttempt: { findFirst: attemptFindFirstMock },
  };
  const prisma = {
    bill: { findUnique: billFindUniqueMock },
    $transaction: jest.fn((callback: (client: unknown) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;
  const service = new CancelBillSplitService(
    prisma,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { record: auditRecordMock } as unknown as AuditService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const activeSplit = {
    id: 'split-1',
    billId: 'bill-1',
    splitMode: BillSplitMode.BY_AMOUNT,
    status: BillSplitStatus.PARTIALLY_PAID,
    participants: [
      {
        id: 'participant-1',
        participantToken: 'token-1',
        displayName: 'Ana',
        allocatedAmount: { toString: () => '5000' },
        paidAmount: { toString: () => '5000' },
        status: BillSplitParticipantStatus.PAID,
      },
      {
        id: 'participant-2',
        participantToken: 'token-2',
        displayName: 'Beto',
        allocatedAmount: { toString: () => '5000' },
        paidAmount: { toString: () => '0' },
        status: BillSplitParticipantStatus.PENDING,
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      roles: [Role.CASHIER],
    });
    splitFindFirstMock.mockResolvedValue(activeSplit);
    attemptFindFirstMock.mockResolvedValue(null);
    splitUpdateMock.mockResolvedValue({});
    participantUpdateManyMock.mockResolvedValue({ count: 1 });
    splitFindUniqueOrThrowMock.mockResolvedValue({
      ...activeSplit,
      status: BillSplitStatus.CANCELLED,
      participants: [
        activeSplit.participants[0],
        {
          ...activeSplit.participants[1],
          status: BillSplitParticipantStatus.CANCELLED,
        },
      ],
    });
  });

  it('cancels only the unpaid shares, keeps the paid one and audits the action', async () => {
    const result = await service.execute(authUser, 'bill-1');

    expect(lockBill).toHaveBeenCalledWith(tx, 'bill-1');
    expect(splitUpdateMock).toHaveBeenCalledWith({
      where: { id: 'split-1' },
      data: { status: BillSplitStatus.CANCELLED },
    });
    expect(participantUpdateManyMock).toHaveBeenCalledWith({
      where: {
        billSplitId: 'split-1',
        status: {
          in: expect.not.arrayContaining([BillSplitParticipantStatus.PAID]),
        },
      },
      data: { status: BillSplitParticipantStatus.CANCELLED },
    });
    expect(auditRecordMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: 'BILL_SPLIT_CANCELLED',
        entityId: 'split-1',
        actorStaffUserId: 'staff-1',
        actorRole: Role.CASHIER,
      }),
    );
    expect(result.status).toBe(BillSplitStatus.CANCELLED);
    expect(result.participants.map((p) => p.status)).toEqual([
      BillSplitParticipantStatus.PAID,
      BillSplitParticipantStatus.CANCELLED,
    ]);
  });

  it('only lets caja, supervisor and admin cancel', async () => {
    await service.execute(authUser, 'bill-1');

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
    ]);
  });

  it('rejects a waiter with 403 before touching the split', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(service.execute(authUser, 'bill-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    expect(splitUpdateMock).not.toHaveBeenCalled();
  });

  it('answers 404 when the bill does not exist', async () => {
    billFindUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'bill-1')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('answers 409 NO_ACTIVE_SPLIT when there is nothing to cancel', async () => {
    splitFindFirstMock.mockResolvedValue(null);

    await expect(service.execute(authUser, 'bill-1')).rejects.toMatchObject({
      status: 409,
      response: { code: 'NO_ACTIVE_SPLIT' },
    });

    expect(splitUpdateMock).not.toHaveBeenCalled();
  });

  it('refuses while a diner is completing an online payment', async () => {
    attemptFindFirstMock.mockResolvedValue({ id: 'attempt-1' });

    await expect(service.execute(authUser, 'bill-1')).rejects.toMatchObject({
      status: 409,
      response: { code: 'SPLIT_PAYMENT_PENDING' },
    });

    expect(attemptFindFirstMock).toHaveBeenCalledWith({
      where: {
        status: PaymentAttemptStatus.PENDING,
        billSplitParticipantId: { in: ['participant-1', 'participant-2'] },
        providerReference: { not: null },
        createdAt: { gte: expect.any(Date) },
      },
      select: { id: true },
    });
    expect(splitUpdateMock).not.toHaveBeenCalled();
  });
});
