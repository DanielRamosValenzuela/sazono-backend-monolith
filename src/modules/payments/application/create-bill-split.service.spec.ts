import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitStatus,
  BillStatus,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { CreateBillSplitService } from './create-bill-split.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';

describe('CreateBillSplitService', () => {
  const billFindUniqueMock = jest.fn();
  const billFindUniqueOrThrowMock = jest.fn();
  const billSplitFindFirstMock = jest.fn();
  const billSplitCreateMock = jest.fn();
  const queryRawMock = jest.fn();
  const tx = {
    $queryRaw: queryRawMock,
    bill: {
      findUniqueOrThrow: billFindUniqueOrThrowMock,
    },
    billSplit: {
      findFirst: billSplitFindFirstMock,
      create: billSplitCreateMock,
    },
  };
  const prisma = {
    bill: {
      findUnique: billFindUniqueMock,
    },
    $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  } as unknown as PrismaService;

  const ensureAccessMock = jest.fn();
  const BranchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  let service: CreateBillSplitService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CreateBillSplitService(prisma, BranchAccessService);
  });

  it('creates a BY_AMOUNT split when allocations match the remaining balance', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: {
        settings: {
          splitBillEnabled: true,
        },
      },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.PARTIALLY_PAID,
      remainingAmount: new Prisma.Decimal(23600),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue(null);
    billSplitCreateMock.mockResolvedValue({
      id: 'split-1',
      billId: 'bill-1',
      splitMode: BillSplitMode.BY_AMOUNT,
      status: BillSplitStatus.OPEN,
      participants: [
        {
          id: 'participant-1',
          participantToken: 'token-1',
          displayName: 'Ana',
          allocatedAmount: new Prisma.Decimal(11800),
          paidAmount: new Prisma.Decimal(0),
          status: 'PENDING',
        },
        {
          id: 'participant-2',
          participantToken: 'token-2',
          displayName: 'Luis',
          allocatedAmount: new Prisma.Decimal(11800),
          paidAmount: new Prisma.Decimal(0),
          status: 'PENDING',
        },
      ],
    });

    const result = await service.executeForStaff(authUser, 'bill-1', {
      participants: [
        { displayName: 'Ana', amount: '11800' },
        { displayName: 'Luis', amount: '11800' },
      ],
    });

    expect(result.splitMode).toBe(BillSplitMode.BY_AMOUNT);
    expect(result.participants).toHaveLength(2);
    expect(billSplitCreateMock).toHaveBeenCalled();

    const created = (
      billSplitCreateMock.mock.calls[0][0] as {
        data: { participants: { create: Array<{ createdAt: Date }> } };
      }
    ).data.participants.create;

    expect(created.map((row) => row.createdAt.getTime())).toEqual([
      created[0].createdAt.getTime(),
      created[0].createdAt.getTime() + 1,
    ]);
  });

  it('rejects splits when allocations do not match the remaining balance', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: {
        settings: {
          splitBillEnabled: true,
        },
      },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(23600),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue(null);

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '10000' }, { amount: '10000' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects splits when the branch disabled split bill', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: {
        settings: {
          splitBillEnabled: false,
        },
      },
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '5000' }, { amount: '5000' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects creating a second active split on the same bill', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: {
        settings: {
          splitBillEnabled: true,
        },
      },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(10000),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue({ id: 'existing-split' });

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '5000' }, { amount: '5000' }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('locks the bill before reading the active split and creating', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: { settings: { splitBillEnabled: true } },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(10000),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue(null);
    billSplitCreateMock.mockResolvedValue({
      id: 'split-1',
      billId: 'bill-1',
      splitMode: BillSplitMode.BY_AMOUNT,
      status: BillSplitStatus.OPEN,
      participants: [],
    });

    await service.executeForStaff(authUser, 'bill-1', {
      participants: [{ amount: '5000' }, { amount: '5000' }],
    });

    expect(queryRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      billSplitFindFirstMock.mock.invocationCallOrder[0],
    );
    expect(billSplitFindFirstMock.mock.invocationCallOrder[0]).toBeLessThan(
      billSplitCreateMock.mock.invocationCallOrder[0],
    );
  });

  it('validates against the remaining balance read after the lock', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: { settings: { splitBillEnabled: true } },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.PARTIALLY_PAID,
      remainingAmount: new Prisma.Decimal(4000),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue(null);

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '5000' }, { amount: '5000' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(billSplitCreateMock).not.toHaveBeenCalled();
  });

  it('rejects a bill that was paid or closed while waiting for the lock', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: { settings: { splitBillEnabled: true } },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.PAID,
      remainingAmount: new Prisma.Decimal(0),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '5000' }, { amount: '5000' }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(billSplitCreateMock).not.toHaveBeenCalled();
  });

  it('maps the unique index violation of a concurrent create to the active split conflict', async () => {
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
      branch: { settings: { splitBillEnabled: true } },
    });
    billFindUniqueOrThrowMock.mockResolvedValue({
      status: BillStatus.OPEN,
      remainingAmount: new Prisma.Decimal(10000),
    });
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
    });
    billSplitFindFirstMock.mockResolvedValue(null);
    billSplitCreateMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.executeForStaff(authUser, 'bill-1', {
        participants: [{ amount: '5000' }, { amount: '5000' }],
      }),
    ).rejects.toThrow('La cuenta ya tiene un split activo.');
  });
});
