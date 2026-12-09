import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillStatus, Role, TableSessionStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { BillResponseDto } from '../presentation/http/dto/billing.dto';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  ACTIVE_SPLIT_SUMMARY_RELATION,
  mapBillSplitSummary,
} from '../../payments/application/diner-bill-split-mapper';
import { allocateBillNumber } from './allocate-bill-number';

@Injectable()
export class GetCurrentBillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    tableSessionId: string,
  ): Promise<BillResponseDto> {
    const tableSession = await this.prisma.tableSession.findUnique({
      where: {
        id: tableSessionId,
      },
      include: {
        bill: { include: { billSplits: ACTIVE_SPLIT_SUMMARY_RELATION } },
      },
      relationLoadStrategy: 'join',
    });

    if (!tableSession) {
      throw new NotFoundException({
        message: 'La sesión indicada no existe.',
        code: 'TABLE_SESSION_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      tableSession.branchId,
      [Role.ADMIN, Role.SUPERVISOR, Role.WAITER, Role.CASHIER],
    );

    const bill =
      tableSession.bill ??
      (authUser.imp ||
      tableSession.status === TableSessionStatus.CLOSED ||
      tableSession.status === TableSessionStatus.ABANDONED
        ? null
        : await this.prisma.$transaction(async (tx) =>
            tx.bill.create({
              data: {
                tableSessionId: tableSession.id,
                branchId: tableSession.branchId,
                number: await allocateBillNumber(tx, tableSession.branchId),
                status: BillStatus.OPEN,
              },
            }),
          ));

    if (!bill) {
      throw new BadRequestException({
        message: 'La sesion indicada no tiene una cuenta operativa disponible.',
        code: 'BILL_NOT_AVAILABLE',
      });
    }

    return {
      billId: bill.id,
      tableSessionId: bill.tableSessionId,
      branchId: bill.branchId,
      status: bill.status,
      subtotalAmount: bill.subtotalAmount.toString(),
      taxAmount: bill.taxAmount.toString(),
      discountAmount: bill.discountAmount.toString(),
      consumptionAmount: bill.subtotalAmount
        .sub(bill.discountAmount)
        .toString(),
      tipAmount: bill.tipAmount.toString(),
      totalAmount: bill.totalAmount.toString(),
      remainingAmount: bill.remainingAmount.toString(),
      openedAt: bill.openedAt.toISOString(),
      closedAt: bill.closedAt?.toISOString() ?? null,
      closeReason: bill.closeReason,
      activeSplit: tableSession.bill
        ? mapBillSplitSummary(tableSession.bill)
        : null,
    };
  }
}
