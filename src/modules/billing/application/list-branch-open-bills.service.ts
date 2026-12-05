import { Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../../floor/domain/active-table-session-statuses';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { COUNTER_TABLE_CODE } from '../../floor/domain/counter-table';
import {
  ACTIVE_SPLIT_SUMMARY_RELATION,
  mapBillSplitSummary,
} from '../../payments/application/diner-bill-split-mapper';
import type { BranchOpenBillResponseDto } from '../presentation/http/dto/billing.dto';

@Injectable()
export class ListBranchOpenBillsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
  ): Promise<BranchOpenBillResponseDto[]> {
    await this.branchAccessService.ensureAccess(authUser, branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
    ]);

    const sessions = await this.prisma.tableSession.findMany({
      where: {
        branchId,
        status: {
          in: ACTIVE_TABLE_SESSION_STATUSES,
        },
      },
      include: {
        table: true,
        bill: { include: { billSplits: ACTIVE_SPLIT_SUMMARY_RELATION } },
      },
      relationLoadStrategy: 'join',
      orderBy: [{ openedAt: 'asc' }],
    });

    return sessions
      .filter((session) => session.bill !== null)
      .map((session) => ({
        tableId: session.table.id,
        tableCode: session.isCounter ? COUNTER_TABLE_CODE : session.table.code,
        isCounter: session.isCounter,
        ticketNumber: session.ticketNumber,
        customerLabel: session.customerLabel,
        tableName: session.table.name,
        tableSessionId: session.id,
        sessionStatus: session.status,
        sessionOpenedAt: session.openedAt.toISOString(),
        billId: session.bill!.id,
        discountAmount: session.bill!.discountAmount.toString(),
        totalAmount: session.bill!.totalAmount.toString(),
        remainingAmount: session.bill!.remainingAmount.toString(),
        activeSplit: mapBillSplitSummary(session.bill!),
      }));
  }
}
