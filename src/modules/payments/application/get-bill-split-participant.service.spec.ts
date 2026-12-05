import { NotFoundException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillStatus,
  PaymentAccountStatus,
  PaymentGatewayProvider,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { BranchTipConfigService } from '../../branches/application/branch-tip-config.service';
import { GetBillSplitParticipantService } from './get-bill-split-participant.service';
import type { PaymentGatewayRegistry } from '../infrastructure/payment-gateway-registry.service';

describe('GetBillSplitParticipantService', () => {
  const findUniqueMock = jest.fn();
  const prisma = {
    billSplitParticipant: {
      findUnique: findUniqueMock,
    },
  } as unknown as PrismaService;

  const gateways = {
    [PaymentGatewayProvider.MERCADO_PAGO]: { checkoutMode: 'embedded' },
    [PaymentGatewayProvider.TRANSBANK]: { checkoutMode: 'redirect' },
  };
  const registry = {
    get: (provider: PaymentGatewayProvider) => gateways[provider],
  } as unknown as PaymentGatewayRegistry;

  const readTipConfigMock = jest.fn();
  const tipConfigService = {
    readOne: readTipConfigMock,
  } as unknown as BranchTipConfigService;

  let service: GetBillSplitParticipantService;

  beforeEach(() => {
    jest.clearAllMocks();
    readTipConfigMock.mockResolvedValue(null);
    service = new GetBillSplitParticipantService(
      prisma,
      registry,
      tipConfigService,
    );
  });

  const participantWith = (paymentAccounts: unknown[]) => ({
    id: 'participant-1',
    displayName: 'Ana',
    allocatedAmount: new Prisma.Decimal(11800),
    paidAmount: new Prisma.Decimal(0),
    status: BillSplitParticipantStatus.PENDING,
    payments: [] as unknown[],
    items: [] as unknown[],
    billSplit: {
      splitMode: BillSplitMode.BY_AMOUNT,
      bill: {
        branchId: 'branch-1',
        status: BillStatus.PARTIALLY_PAID,
        totalAmount: new Prisma.Decimal(35400),
        remainingAmount: new Prisma.Decimal(11800),
        tableSession: { isCounter: false, table: { code: 'M01' } },
        branch: {
          name: 'Providencia',
          restaurant: {
            name: 'Bistro Sazono',
            currency: 'CLP',
            paymentAccounts,
          },
        },
      },
    },
  });

  const expectedDetail = {
    participantId: 'participant-1',
    splitMode: BillSplitMode.BY_AMOUNT,
    items: [],
    displayName: 'Ana',
    allocatedAmount: '11800',
    paidAmount: '0',
    status: BillSplitParticipantStatus.PENDING,
    currency: 'CLP',
    billStatus: BillStatus.PARTIALLY_PAID,
    restaurantName: 'Bistro Sazono',
    branchName: 'Providencia',
    tableLabel: 'M01',
    billTotal: '35400',
    groupPaidAmount: '23600',
    payableAmount: '11800',
    outOfSync: false,
    paidAt: null,
    tipAmount: '0',
    paymentReference: null,
    receiptCode: null,
  };

  const participant = participantWith([]);

  it('caps the payable amount and flags the link when the bill owes less than the share', async () => {
    findUniqueMock.mockResolvedValue({
      ...participant,
      billSplit: {
        ...participant.billSplit,
        bill: {
          ...participant.billSplit.bill,
          remainingAmount: new Prisma.Decimal(4000),
        },
      },
    });

    const result = await service.execute('participant-token-1');

    expect(result).toMatchObject({ payableAmount: '4000', outOfSync: true });
  });

  it('omits the table label for counter bills and never reports a negative group payment', async () => {
    findUniqueMock.mockResolvedValue({
      ...participant,
      billSplit: {
        ...participant.billSplit,
        bill: {
          ...participant.billSplit.bill,
          totalAmount: new Prisma.Decimal(1000),
          remainingAmount: new Prisma.Decimal(1500),
          tableSession: { isCounter: true, table: { code: 'MOSTRADOR' } },
        },
      },
    });

    const result = await service.execute('participant-token-1');

    expect(result).toMatchObject({
      tableLabel: null,
      billTotal: '1000',
      groupPaidAmount: '0',
    });
  });

  it('reports a cancelled participant with an unpaid share as not payable', async () => {
    findUniqueMock.mockResolvedValue({
      ...participant,
      status: BillSplitParticipantStatus.CANCELLED,
    });

    const result = await service.execute('participant-token-1');

    expect(result).toMatchObject({
      status: BillSplitParticipantStatus.CANCELLED,
      payableAmount: '0',
      outOfSync: false,
    });
  });

  it('reports a cancelled participant that already paid as not payable', async () => {
    findUniqueMock.mockResolvedValue({
      ...participant,
      status: BillSplitParticipantStatus.CANCELLED,
      paidAmount: new Prisma.Decimal(11800),
      billSplit: {
        ...participant.billSplit,
        bill: {
          ...participant.billSplit.bill,
          remainingAmount: new Prisma.Decimal(0),
        },
      },
    });

    const result = await service.execute('participant-token-1');

    expect(result).toMatchObject({
      status: BillSplitParticipantStatus.CANCELLED,
      payableAmount: '0',
      outOfSync: false,
    });
  });

  it('returns no options when there is no connected account', async () => {
    findUniqueMock.mockResolvedValue(participantWith([]));

    const result = await service.execute('participant-token-1');

    expect(result).toEqual({ ...expectedDetail, options: [] });
  });

  it('returns the branch tip configuration so the split page does not hard-code the presets', async () => {
    findUniqueMock.mockResolvedValue(participantWith([]));
    readTipConfigMock.mockResolvedValue({
      tipDefaultPercent: 10,
      tipPresets: [0, 10, 15],
    });

    const result = await service.execute('participant-token-1');

    expect(readTipConfigMock).toHaveBeenCalledWith('branch-1');
    expect(result).toEqual({
      ...expectedDetail,
      options: [],
      tipDefaultPercent: 10,
      tipPresets: [0, 10, 15],
    });
  });

  it('omits the tip fields while the tip configuration columns are not available', async () => {
    findUniqueMock.mockResolvedValue(participantWith([]));

    const result = await service.execute('participant-token-1');

    expect(result).not.toHaveProperty('tipDefaultPercent');
    expect(result).not.toHaveProperty('tipPresets');
  });

  it('reads the participant, the bill status, the currency and the connected accounts in a single query', async () => {
    findUniqueMock.mockResolvedValue(participantWith([]));

    await service.execute('participant-token-1');

    expect(findUniqueMock).toHaveBeenCalledTimes(1);
    const args = findUniqueMock.mock.calls[0][0] as {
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

  it('lists the reserved products of a BY_ITEM participant', async () => {
    findUniqueMock.mockResolvedValue({
      ...participantWith([]),
      items: [
        {
          quantity: 2,
          amount: new Prisma.Decimal(18000),
          billItem: { description: 'Pisco Sour' },
        },
      ],
      billSplit: {
        ...participant.billSplit,
        splitMode: BillSplitMode.BY_ITEM,
      },
    });

    const result = await service.execute('participant-token-1');

    expect(result.splitMode).toBe(BillSplitMode.BY_ITEM);
    expect(result.items).toEqual([
      { description: 'Pisco Sour', quantity: 2, amount: '18000' },
    ]);
  });

  it('loads the reserved products with the same query using a join', async () => {
    findUniqueMock.mockResolvedValue(participantWith([]));

    await service.execute('participant-token-1');

    expect(findUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        relationLoadStrategy: 'join',
        select: expect.objectContaining({
          items: expect.objectContaining({
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          }),
        }),
      }),
    );
  });

  it('returns an embedded option for a connected Mercado Pago account', async () => {
    findUniqueMock.mockResolvedValue(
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
    findUniqueMock.mockResolvedValue(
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
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute('bad-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('receipt of the payments of the participant', () => {
    const paid = (
      id: string,
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> => ({
      id,
      paidAt: new Date('2026-12-04T21:30:00.000Z'),
      tipAmount: new Prisma.Decimal(500),
      provider: 'MANUAL',
      providerReference: null,
      ...overrides,
    });

    it('selects only PAID payments of the participant, newest first with nulls last, in the same statement', async () => {
      findUniqueMock.mockResolvedValue(participantWith([]));

      await service.execute('participant-token-1');

      const args = findUniqueMock.mock.calls[0][0] as {
        relationLoadStrategy: string;
        select: { payments: unknown };
      };

      expect(args.relationLoadStrategy).toBe('join');
      expect(args.select.payments).toEqual({
        where: { status: 'PAID' },
        orderBy: [{ paidAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
        take: 50,
        select: {
          id: true,
          paidAt: true,
          tipAmount: true,
          provider: true,
          providerReference: true,
        },
      });
    });

    it('returns empty receipt fields while the participant has no payments', async () => {
      findUniqueMock.mockResolvedValue(participantWith([]));

      const result = await service.execute('participant-token-1');

      expect(result).toMatchObject({
        paidAt: null,
        tipAmount: '0',
        paymentReference: null,
        receiptCode: null,
      });
    });

    it('takes the date and the code from the latest payment and sums the tips of all of them', async () => {
      findUniqueMock.mockResolvedValue({
        ...participantWith([]),
        payments: [
          paid('11111111-2222-3333-4444-aaaaaaaaaaaa', {
            paidAt: new Date('2026-12-04T22:00:00.000Z'),
            tipAmount: new Prisma.Decimal(300),
          }),
          paid('11111111-2222-3333-4444-bbbbbbbbbbbb', {
            tipAmount: new Prisma.Decimal(200),
          }),
        ],
      });

      const result = await service.execute('participant-token-1');

      expect(result).toMatchObject({
        paidAt: '2026-12-04T22:00:00.000Z',
        tipAmount: '500',
        receiptCode: 'aaaaaaaa',
        paymentReference: null,
      });
    });

    it('never exposes the provider reference of a manual payment', async () => {
      findUniqueMock.mockResolvedValue({
        ...participantWith([]),
        payments: [paid('p-1', { providerReference: 'internal-ref' })],
      });

      const result = await service.execute('participant-token-1');

      expect(result.paymentReference).toBeNull();
    });

    it('never exposes the Webpay token of a Transbank payment', async () => {
      findUniqueMock.mockResolvedValue({
        ...participantWith([]),
        payments: [
          paid('p-1', {
            provider: 'TRANSBANK',
            providerReference: 'tbk-secret-token',
          }),
        ],
      });

      const result = await service.execute('participant-token-1');

      expect(result.paymentReference).toBeNull();
      expect(JSON.stringify(result)).not.toContain('tbk-secret-token');
    });

    it('exposes the reference of a Mercado Pago payment', async () => {
      findUniqueMock.mockResolvedValue({
        ...participantWith([]),
        payments: [
          paid('p-1', {
            provider: 'MERCADO_PAGO',
            providerReference: '1234567890',
          }),
        ],
      });

      const result = await service.execute('participant-token-1');

      expect(result.paymentReference).toBe('1234567890');
    });

    it('keeps a null paid date as null and still reports the code', async () => {
      findUniqueMock.mockResolvedValue({
        ...participantWith([]),
        payments: [paid('abcdefgh-0000', { paidAt: null })],
      });

      const result = await service.execute('participant-token-1');

      expect(result.paidAt).toBeNull();
      expect(result.receiptCode).toBe('fgh-0000');
    });
  });
});
