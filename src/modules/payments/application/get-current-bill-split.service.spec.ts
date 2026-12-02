import { BillStatus, Role } from '@prisma/client';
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
