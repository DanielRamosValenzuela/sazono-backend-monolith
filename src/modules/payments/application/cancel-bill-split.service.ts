import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { lockAndReadBill, lockBill } from '../../billing/application/lock-bill';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import { BILL_SPLIT_SOURCE_DINER } from '../domain/bill-split-source';
import type { DinerBillSplitResponseDto } from '../presentation/http/dto/diner-split.dto';
import type { BillSplitResponseDto } from '../presentation/http/dto/payments.dto';
import type { RequestMeta } from '../presentation/http/request-meta';
import { BILL_SPLIT_INCLUDE, mapBillSplit } from './bill-split-mapper';
import {
  DINER_BILL_SPLIT_SELECT,
  mapDinerBillSplit,
} from './diner-bill-split-mapper';
import {
  ACTIVE_SPLIT_STATUSES,
  assertNoSplitPaymentInProgress,
  cancelUnpaidSplitShares,
} from './reconcile-bill-split';
import { qrBillNotFound } from './qr-bill-not-found';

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
      throw new NotFoundException({
        code: 'BILL_NOT_FOUND',
        message: 'La cuenta indicada no existe.',
      });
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

      await assertNoSplitPaymentInProgress(
        tx,
        split.participants.map((participant) => participant.id),
      );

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

  async executeForDiner(
    qrToken: string,
    requestMeta: RequestMeta,
  ): Promise<DinerBillSplitResponseDto> {
    const session = await findActiveQrSession(this.prisma, qrToken, {
      branchId: true,
      branch: { select: { restaurantId: true } },
      bill: { select: { id: true } },
    });

    if (!session?.bill) {
      throw qrBillNotFound();
    }

    const billId = session.bill.id;

    return this.prisma.$transaction(async (tx) => {
      const lockedBill = await lockAndReadBill(tx, billId);
      const split = await tx.billSplit.findFirst({
        where: { billId, status: { in: ACTIVE_SPLIT_STATUSES } },
        select: DINER_BILL_SPLIT_SELECT,
      });

      if (!split) {
        throw new ConflictException({
          message: 'La cuenta no tiene una división activa para cancelar.',
          code: 'NO_ACTIVE_SPLIT',
        });
      }

      if (split.createdBySource !== BILL_SPLIT_SOURCE_DINER) {
        throw new ConflictException({
          message:
            'Esta división la creó el personal. Pídele al personal que la cancele.',
          code: 'SPLIT_CANCEL_NOT_ALLOWED',
        });
      }

      await assertNoSplitPaymentInProgress(
        tx,
        split.participants.map((participant) => participant.id),
      );

      await cancelUnpaidSplitShares(tx, split.id);

      await this.auditService.record(tx, {
        restaurantId: session.branch.restaurantId,
        branchId: session.branchId,
        actorStaffUserId: null,
        actorRole: null,
        action: 'BILL_SPLIT_CANCELLED_BY_DINER',
        entityType: 'BillSplit',
        entityId: split.id,
        after: { billId, origin: BILL_SPLIT_SOURCE_DINER },
        ip: requestMeta.ip,
        userAgent: requestMeta.userAgent,
      });

      const cancelled = await tx.billSplit.findUniqueOrThrow({
        where: { id: split.id },
        select: DINER_BILL_SPLIT_SELECT,
      });

      return mapDinerBillSplit(cancelled, lockedBill.remainingAmount);
    });
  }
}
