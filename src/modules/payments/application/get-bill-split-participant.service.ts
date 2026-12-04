import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BranchTipConfigService } from '../../branches/application/branch-tip-config.service';
import { CONNECTED_PAYMENT_ACCOUNTS } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';
import { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';
import type { BillSplitParticipantDetailResponseDto } from '../presentation/http/dto/payments.dto';
import { buildPaymentOptions } from './build-payment-options';
import { PAYABLE_PARTICIPANT_STATUSES } from './reconcile-bill-split';

@Injectable()
export class GetBillSplitParticipantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentGatewayRegistry: PaymentGatewayRegistry,
    private readonly branchTipConfigService: BranchTipConfigService,
  ) {}

  async execute(
    participantToken: string,
  ): Promise<BillSplitParticipantDetailResponseDto> {
    const participant = await this.prisma.billSplitParticipant.findUnique({
      where: {
        participantToken,
      },
      relationLoadStrategy: 'join',
      select: {
        id: true,
        displayName: true,
        allocatedAmount: true,
        paidAmount: true,
        status: true,
        items: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            quantity: true,
            amount: true,
            billItem: { select: { description: true } },
          },
        },
        billSplit: {
          select: {
            splitMode: true,
            bill: {
              select: {
                branchId: true,
                status: true,
                totalAmount: true,
                remainingAmount: true,
                tableSession: {
                  select: {
                    isCounter: true,
                    table: { select: { code: true } },
                  },
                },
                branch: {
                  select: {
                    name: true,
                    restaurant: {
                      select: {
                        name: true,
                        currency: true,
                        paymentAccounts: {
                          ...CONNECTED_PAYMENT_ACCOUNTS,
                          select: {
                            provider: true,
                            publicKey: true,
                            environment: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!participant) {
      throw new NotFoundException(
        'El participante del split indicado no existe.',
      );
    }

    const bill = participant.billSplit.bill;
    const pending = PAYABLE_PARTICIPANT_STATUSES.includes(participant.status)
      ? Prisma.Decimal.max(
          participant.allocatedAmount.sub(participant.paidAmount),
          0,
        )
      : new Prisma.Decimal(0);
    const payableAmount = Prisma.Decimal.min(pending, bill.remainingAmount);
    const restaurant = bill.branch.restaurant;
    const tipConfig = await this.branchTipConfigService.readOne(bill.branchId);

    return {
      participantId: participant.id,
      splitMode: participant.billSplit.splitMode,
      items: participant.items.map((item) => ({
        description: item.billItem.description,
        quantity: item.quantity,
        amount: item.amount.toString(),
      })),
      displayName: participant.displayName,
      allocatedAmount: participant.allocatedAmount.toString(),
      paidAmount: participant.paidAmount.toString(),
      status: participant.status,
      currency: restaurant.currency,
      billStatus: bill.status,
      restaurantName: restaurant.name,
      branchName: bill.branch.name,
      tableLabel: bill.tableSession.isCounter
        ? null
        : bill.tableSession.table.code,
      billTotal: bill.totalAmount.toString(),
      groupPaidAmount: Prisma.Decimal.max(
        bill.totalAmount.sub(bill.remainingAmount),
        0,
      ).toString(),
      payableAmount: payableAmount.toString(),
      outOfSync: pending.gt(bill.remainingAmount),
      options: buildPaymentOptions(
        restaurant.paymentAccounts,
        this.paymentGatewayRegistry,
      ),
      ...(tipConfig ?? {}),
    };
  }
}
