import { Injectable, NotFoundException } from '@nestjs/common';
import { BillSplitStatus, BillStatus, Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BILL_SPLIT_INCLUDE, mapBillSplit } from './bill-split-mapper';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { BillSplitResponseDto } from '../presentation/http/dto/payments.dto';

const ACTIVE_SPLIT_STATUSES: BillSplitStatus[] = [
  BillSplitStatus.OPEN,
  BillSplitStatus.PARTIALLY_PAID,
];

@Injectable()
export class GetCurrentBillSplitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async executeForStaff(
    authUser: JwtPayload,
    billId: string,
  ): Promise<BillSplitResponseDto | null> {
    const bill = await this.prisma.bill.findUnique({
      where: {
        id: billId,
      },
    });

    if (!bill) {
      throw new NotFoundException({
        message: 'La cuenta indicada no existe.',
        code: 'BILL_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(authUser, bill.branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
    ]);

    return this.findActiveSplit(bill.id);
  }

  private async findActiveSplit(
    billId: string,
  ): Promise<BillSplitResponseDto | null> {
    const split = await this.prisma.billSplit.findFirst({
      where: {
        billId,
        status: {
          in: ACTIVE_SPLIT_STATUSES,
        },
        bill: {
          status: { in: [BillStatus.OPEN, BillStatus.PARTIALLY_PAID] },
        },
      },
      include: BILL_SPLIT_INCLUDE,
    });

    return split ? mapBillSplit(split) : null;
  }
}
