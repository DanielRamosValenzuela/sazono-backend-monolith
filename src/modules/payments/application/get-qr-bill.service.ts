import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import type { BillSummaryResponseDto } from '../presentation/http/dto/payments.dto';

@Injectable()
export class GetQrBillService {
  constructor(private readonly prisma: PrismaService) {}

  async execute(qrToken: string): Promise<BillSummaryResponseDto | null> {
    const activeSession = await findActiveQrSession(this.prisma, qrToken, {
      bill: true,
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
    };
  }
}
