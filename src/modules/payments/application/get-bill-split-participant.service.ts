import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { CONNECTED_PAYMENT_ACCOUNTS } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';
import { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';
import type { BillSplitParticipantDetailResponseDto } from '../presentation/http/dto/payments.dto';
import { buildPaymentOptions } from './build-payment-options';

@Injectable()
export class GetBillSplitParticipantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentGatewayRegistry: PaymentGatewayRegistry,
  ) {}

  async execute(
    participantToken: string,
  ): Promise<BillSplitParticipantDetailResponseDto> {
    const participant = await this.prisma.billSplitParticipant.findFirst({
      where: {
        participantToken,
      },
      select: {
        id: true,
        displayName: true,
        allocatedAmount: true,
        paidAmount: true,
        status: true,
        billSplit: {
          select: {
            bill: {
              select: {
                status: true,
                branch: {
                  select: {
                    restaurant: {
                      select: {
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
    const restaurant = bill.branch.restaurant;

    return {
      participantId: participant.id,
      displayName: participant.displayName,
      allocatedAmount: participant.allocatedAmount.toString(),
      paidAmount: participant.paidAmount.toString(),
      status: participant.status,
      currency: restaurant.currency,
      billStatus: bill.status,
      options: buildPaymentOptions(
        restaurant.paymentAccounts,
        this.paymentGatewayRegistry,
      ),
    };
  }
}
