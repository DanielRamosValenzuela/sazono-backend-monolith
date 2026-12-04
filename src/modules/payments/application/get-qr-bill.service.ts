import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import type { QrBillSummaryResponseDto } from '../presentation/http/dto/diner-split.dto';
import {
  ACTIVE_SPLIT_SUMMARY_RELATION,
  mapBillSplitSummary,
} from './diner-bill-split-mapper';

@Injectable()
export class GetQrBillService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(qrToken: string): Promise<QrBillSummaryResponseDto | null> {
    const activeSession = await findActiveQrSession(this.prisma, qrToken, {
      bill: { include: { billSplits: ACTIVE_SPLIT_SUMMARY_RELATION } },
      branch: { select: { settings: { select: { splitBillEnabled: true } } } },
    });

    if (!activeSession?.bill) {
      return null;
    }

    const bill = activeSession.bill;

    return {
      billId: bill.id,
      status: bill.status,
      subtotalAmount: bill.subtotalAmount.toString(),
      discountAmount: bill.discountAmount.toString(),
      tipAmount: bill.tipAmount.toString(),
      totalAmount: bill.totalAmount.toString(),
      remainingAmount: bill.remainingAmount.toString(),
      splitBillEnabled:
        activeSession.branch.settings?.splitBillEnabled === true,
      activeSplit: mapBillSplitSummary(bill),
    };
  }
}
