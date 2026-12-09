import { BillStatus, Prisma, Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { GetCurrentBillSplitService } from './get-current-bill-split.service';

describe('GetCurrentBillSplitService', () => {
  const billFindUniqueMock = jest.fn();
  const splitFindFirstMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const service = new GetCurrentBillSplitService(
    {
      bill: { findUnique: billFindUniqueMock },
      billSplit: { findFirst: splitFindFirstMock },
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    billFindUniqueMock.mockResolvedValue({
      id: 'bill-1',
      branchId: 'branch-1',
    });
    ensureAccessMock.mockResolvedValue({ roles: [Role.CASHIER] });
    splitFindFirstMock.mockResolvedValue(null);
  });

  it('hides the participant tokens from a support session and keeps them for staff', async () => {
    const split = {
      id: 'split-1',
      billId: 'bill-1',
      splitMode: 'EQUAL',
      status: 'OPEN',
      createdBySource: 'STAFF',
      participants: [
        {
          id: 'participant-1',
          participantToken: 'secret-token-1',
          displayName: 'Ana',
          allocatedAmount: new Prisma.Decimal(1000),
          paidAmount: new Prisma.Decimal(0),
          status: 'PENDING',
        },
      ],
    };

    splitFindFirstMock.mockResolvedValue(split);

    const asSupport = await service.executeForStaff(
      {
        ...authUser,
        imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
      },
      'bill-1',
    );
    const asStaff = await service.executeForStaff(authUser, 'bill-1');

    expect(asSupport?.participants[0]).toMatchObject({
      participantId: 'participant-1',
      participantToken: '[oculto]',
      displayName: 'Ana',
      allocatedAmount: '1000',
    });
    expect(JSON.stringify(asSupport)).not.toContain('secret-token-1');
    expect(asStaff?.participants[0].participantToken).toBe('secret-token-1');
  });

  it('ignores active splits that belong to a bill that is no longer payable', async () => {
    await expect(
      service.executeForStaff(authUser, 'bill-1'),
    ).resolves.toBeNull();

    expect(splitFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          billId: 'bill-1',
          bill: {
            status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
          },
        }),
      }),
    );
  });
});
