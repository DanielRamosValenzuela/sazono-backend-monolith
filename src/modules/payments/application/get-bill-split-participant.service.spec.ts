import { NotFoundException } from '@nestjs/common';
import {
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAccountStatus,
  PaymentGatewayProvider,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetBillSplitParticipantService } from './get-bill-split-participant.service';
import type { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';

describe('GetBillSplitParticipantService', () => {
  const findFirstMock = jest.fn();
  const prisma = {
    billSplitParticipant: {
      findFirst: findFirstMock,
    },
  } as unknown as PrismaService;

  const gateways = {
    [PaymentGatewayProvider.MERCADO_PAGO]: { checkoutMode: 'embedded' },
    [PaymentGatewayProvider.TRANSBANK]: { checkoutMode: 'redirect' },
  };
  const registry = {
    get: (provider: PaymentGatewayProvider) => gateways[provider],
  } as unknown as PaymentGatewayRegistry;

  let service: GetBillSplitParticipantService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetBillSplitParticipantService(prisma, registry);
  });

  const participantWith = (paymentAccounts: unknown[]) => ({
    id: 'participant-1',
    displayName: 'Ana',
    allocatedAmount: new Prisma.Decimal(11800),
    paidAmount: new Prisma.Decimal(0),
    status: BillSplitParticipantStatus.PENDING,
    billSplit: {
      bill: {
        status: BillStatus.PARTIALLY_PAID,
        branch: {
          restaurant: {
            currency: 'CLP',
            paymentAccounts,
          },
        },
      },
    },
  });

  const expectedDetail = {
    participantId: 'participant-1',
    displayName: 'Ana',
    allocatedAmount: '11800',
    paidAmount: '0',
    status: BillSplitParticipantStatus.PENDING,
    currency: 'CLP',
    billStatus: BillStatus.PARTIALLY_PAID,
  };

  it('returns no options when there is no connected account', async () => {
    findFirstMock.mockResolvedValue(participantWith([]));

    const result = await service.execute('participant-token-1');

    expect(result).toEqual({ ...expectedDetail, options: [] });
  });

  it('reads the participant, the bill status, the currency and the connected accounts in a single query', async () => {
    findFirstMock.mockResolvedValue(participantWith([]));

    await service.execute('participant-token-1');

    expect(findFirstMock).toHaveBeenCalledTimes(1);
    const args = findFirstMock.mock.calls[0][0] as {
      where: unknown;
      select: {
        billSplit: {
          select: {
            bill: {
              select: {
                branch: {
                  select: {
                    restaurant: {
                      select: { paymentAccounts: Record<string, unknown> };
                    };
                  };
                };
              };
            };
          };
        };
      };
    };

    expect(args.where).toEqual({ participantToken: 'participant-token-1' });
    expect(
      args.select.billSplit.select.bill.select.branch.select.restaurant.select
        .paymentAccounts,
    ).toEqual({
      where: { status: PaymentAccountStatus.CONNECTED },
      orderBy: [
        { displayPriority: 'desc' },
        { connectedAt: 'asc' },
        { id: 'asc' },
      ],
      select: { provider: true, publicKey: true, environment: true },
    });
  });

  it('returns an embedded option for a connected Mercado Pago account', async () => {
    findFirstMock.mockResolvedValue(
      participantWith([
        {
          provider: PaymentGatewayProvider.MERCADO_PAGO,
          publicKey: 'public-key-1',
          environment: 'sandbox',
        },
      ]),
    );

    const result = await service.execute('participant-token-1');

    expect(result).toEqual({
      ...expectedDetail,
      options: [
        {
          provider: PaymentGatewayProvider.MERCADO_PAGO,
          checkoutMode: 'embedded',
          publicKey: 'public-key-1',
          environment: 'sandbox',
          isPreferred: true,
        },
      ],
    });
  });

  it('returns a redirect option for a restaurant connected only to Transbank', async () => {
    findFirstMock.mockResolvedValue(
      participantWith([
        {
          provider: PaymentGatewayProvider.TRANSBANK,
          publicKey: null,
          environment: 'integration',
        },
      ]),
    );

    const result = await service.execute('participant-token-1');

    expect(result.options).toEqual([
      {
        provider: PaymentGatewayProvider.TRANSBANK,
        checkoutMode: 'redirect',
        publicKey: undefined,
        environment: 'integration',
        isPreferred: true,
      },
    ]);
  });

  it('throws NotFoundException when the token does not match any participant', async () => {
    findFirstMock.mockResolvedValue(null);

    await expect(service.execute('bad-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
