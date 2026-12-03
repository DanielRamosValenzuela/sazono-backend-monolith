import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PaymentAttemptStatus, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { PAYMENT_IN_PROGRESS_WINDOW_MS } from '../../billing/application/bill-discount-support';
import { lockBill } from '../../billing/application/lock-bill';
import type { BillSplitResponseDto } from '../presentation/http/dto/payments.dto';
import { BILL_SPLIT_INCLUDE, mapBillSplit } from './bill-split-mapper';
import {
  ACTIVE_SPLIT_STATUSES,
  cancelUnpaidSplitShares,
} from './reconcile-bill-split';

const CANCEL_SPLIT_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];

@Injectable()
export class CancelBillSplitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    billId: string,
  ): Promise<BillSplitResponseDto> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      select: { id: true, branchId: true },
    });

    if (!bill) {
      throw new NotFoundException('La cuenta indicada no existe.');
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      bill.branchId,
      CANCEL_SPLIT_ROLES,
    );
    const actorRole =
      context.roles.find((role) => CANCEL_SPLIT_ROLES.includes(role)) ?? null;

    return this.prisma.$transaction(async (tx) => {
      await lockBill(tx, bill.id);

      const split = await tx.billSplit.findFirst({
        where: { billId: bill.id, status: { in: ACTIVE_SPLIT_STATUSES } },
        include: BILL_SPLIT_INCLUDE,
      });

      if (!split) {
        throw new ConflictException({
          message: 'La cuenta no tiene una división activa para cancelar.',
          code: 'NO_ACTIVE_SPLIT',
        });
      }

      const payingNow = await tx.paymentAttempt.findFirst({
        where: {
          status: PaymentAttemptStatus.PENDING,
          billSplitParticipantId: {
            in: split.participants.map((participant) => participant.id),
          },
          providerReference: { not: null },
          createdAt: {
            gte: new Date(Date.now() - PAYMENT_IN_PROGRESS_WINDOW_MS),
          },
        },
        select: { id: true },
      });

      if (payingNow) {
        throw new ConflictException({
          message:
            'Un comensal está completando un pago en línea. Espera unos minutos y vuelve a intentar.',
          code: 'SPLIT_PAYMENT_PENDING',
        });
      }

      await cancelUnpaidSplitShares(tx, split.id);

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: bill.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole,
        action: 'BILL_SPLIT_CANCELLED',
        entityType: 'BillSplit',
        entityId: split.id,
        after: { billId: bill.id },
      });

      const cancelled = await tx.billSplit.findUniqueOrThrow({
        where: { id: split.id },
        include: BILL_SPLIT_INCLUDE,
      });

      return mapBillSplit(cancelled);
    });
  }
}
