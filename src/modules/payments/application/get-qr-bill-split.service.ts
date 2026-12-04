import { Injectable } from '@nestjs/common';
import {
  BillItemStatus,
  BillSplitParticipantStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import type {
  DinerBillSplitResponseDto,
  QrBillItemsResponseDto,
} from '../presentation/http/dto/diner-split.dto';
import {
  buildAmountByQuantity,
  lineAvailability,
  type SplitLineAmounts,
} from './bill-split-allocation';
import {
  DINER_BILL_SPLIT_SELECT,
  SPLITTABLE_BILL_STATUSES,
  mapDinerBillSplit,
} from './diner-bill-split-mapper';
import { ACTIVE_SPLIT_STATUSES } from './reconcile-bill-split';

const MAX_SELECTABLE_LINES = 300;

@Injectable()
export class GetQrBillSplitService {
  constructor(private readonly prisma: PrismaService) {}

  async executeCurrent(
    qrToken: string,
  ): Promise<DinerBillSplitResponseDto | null> {
    const session = await findActiveQrSession(this.prisma, qrToken, {
      bill: {
        select: {
          id: true,
          status: true,
          remainingAmount: true,
          billSplits: {
            where: { status: { in: ACTIVE_SPLIT_STATUSES } },
            take: 1,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: DINER_BILL_SPLIT_SELECT,
          },
        },
      },
    });
    const bill = session?.bill;
    const split = bill?.billSplits[0];

    if (!bill || !split || !SPLITTABLE_BILL_STATUSES.includes(bill.status)) {
      return null;
    }

    return mapDinerBillSplit(split, bill.remainingAmount);
  }

  async executeItems(qrToken: string): Promise<QrBillItemsResponseDto> {
    const session = await findActiveQrSession(this.prisma, qrToken, {
      bill: { select: { id: true, status: true, remainingAmount: true } },
    });
    const bill = session?.bill;

    if (!bill || !SPLITTABLE_BILL_STATUSES.includes(bill.status)) {
      return { billId: null, billRemainingAmount: '0', items: [] };
    }

    const lines = await this.prisma.billItem.findMany({
      where: {
        billId: bill.id,
        status: BillItemStatus.OPEN,
        refundedQuantity: 0,
      },
      relationLoadStrategy: 'join',
      select: {
        id: true,
        description: true,
        quantity: true,
        totalPrice: true,
        discountAmount: true,
        splitClaims: {
          where: {
            participant: {
              status: { not: BillSplitParticipantStatus.CANCELLED },
            },
          },
          select: { quantity: true, amount: true },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_SELECTABLE_LINES,
    });

    const items = lines.flatMap((line) => {
      const amounts: SplitLineAmounts = {
        quantity: line.quantity,
        totalPrice: line.totalPrice,
        discountAmount: line.discountAmount,
        reservedQuantity: line.splitClaims.reduce(
          (total, claim) => total + claim.quantity,
          0,
        ),
        reservedAmount: line.splitClaims.reduce(
          (total, claim) => total.add(claim.amount),
          new Prisma.Decimal(0),
        ),
      };
      const { availableQuantity, availableAmount } = lineAvailability(amounts);

      if (availableQuantity < 1 || availableAmount.lte(0)) {
        return [];
      }

      return [
        {
          billItemId: line.id,
          description: line.description,
          quantity: line.quantity,
          availableQuantity,
          amountByQuantity: buildAmountByQuantity(amounts),
        },
      ];
    });

    return {
      billId: bill.id,
      billRemainingAmount: bill.remainingAmount.toString(),
      items,
    };
  }
}
