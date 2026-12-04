import { NotFoundException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  BillStatus,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetQrBillService } from './get-qr-bill.service';

describe('GetQrBillService', () => {
  const tableSessionFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const prisma = {
    tableSession: {
      findFirst: tableSessionFindFirstMock,
    },
    table: {
      findFirst: tableFindFirstMock,
    },
  } as unknown as PrismaService;

  let service: GetQrBillService;

  const bill = (overrides: Record<string, unknown> = {}) => ({
    id: 'bill-1',
    status: BillStatus.PARTIALLY_PAID,
    subtotalAmount: new Prisma.Decimal(10000),
    discountAmount: new Prisma.Decimal(0),
    tipAmount: new Prisma.Decimal(1000),
    totalAmount: new Prisma.Decimal(11000),
    remainingAmount: new Prisma.Decimal(5000),
    billSplits: [],
    ...overrides,
  });

  const session = (
    billOverrides: Record<string, unknown> = {},
    settings: { splitBillEnabled: boolean } | null = {
      splitBillEnabled: true,
    },
  ) => ({
    bill: bill(billOverrides),
    branch: { settings },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetQrBillService(prisma);
  });

  it('returns the bill summary for the active session with a single query', async () => {
    tableSessionFindFirstMock.mockResolvedValue(session());

    const result = await service.execute('qr-token-1');

    expect(result).toEqual({
      billId: 'bill-1',
      status: BillStatus.PARTIALLY_PAID,
      subtotalAmount: '10000',
      discountAmount: '0',
      tipAmount: '1000',
      totalAmount: '11000',
      remainingAmount: '5000',
      splitBillEnabled: true,
      activeSplit: null,
    });
    expect(tableSessionFindFirstMock).toHaveBeenCalledTimes(1);
    expect(tableSessionFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({ relationLoadStrategy: 'join' }),
    );
    expect(tableFindFirstMock).not.toHaveBeenCalled();
  });

  it('selects only the active split of the bill and the split setting', async () => {
    tableSessionFindFirstMock.mockResolvedValue(session());

    await service.execute('qr-token-1');

    const args = tableSessionFindFirstMock.mock.calls[0]?.[0] as {
      select: {
        bill: { include: { billSplits: { where: unknown; take: number } } };
        branch: unknown;
      };
    };

    expect(args.select.bill.include.billSplits.take).toBe(1);
    expect(args.select.bill.include.billSplits.where).toEqual({
      status: { in: [BillSplitStatus.OPEN, BillSplitStatus.PARTIALLY_PAID] },
    });
    expect(args.select.branch).toEqual({
      select: { settings: { select: { splitBillEnabled: true } } },
    });
  });

  it('reports splitBillEnabled false when the branch has no settings row', async () => {
    tableSessionFindFirstMock.mockResolvedValue(session({}, null));

    const result = await service.execute('qr-token-1');

    expect(result?.splitBillEnabled).toBe(false);
  });

  it('reports splitBillEnabled false when the setting is off', async () => {
    tableSessionFindFirstMock.mockResolvedValue(
      session({}, { splitBillEnabled: false }),
    );

    const result = await service.execute('qr-token-1');

    expect(result?.splitBillEnabled).toBe(false);
  });

  it('summarizes the active split with its paid count', async () => {
    tableSessionFindFirstMock.mockResolvedValue(
      session({
        billSplits: [
          {
            id: 'split-1',
            status: BillSplitStatus.PARTIALLY_PAID,
            splitMode: BillSplitMode.BY_AMOUNT,
            createdBySource: 'DINER',
            participants: [
              { status: BillSplitParticipantStatus.PAID },
              { status: BillSplitParticipantStatus.PENDING },
              { status: BillSplitParticipantStatus.PENDING },
            ],
          },
        ],
      }),
    );

    const result = await service.execute('qr-token-1');

    expect(result?.activeSplit).toEqual({
      billSplitId: 'split-1',
      status: BillSplitStatus.PARTIALLY_PAID,
      splitMode: BillSplitMode.BY_AMOUNT,
      createdBySource: 'DINER',
      participantCount: 3,
      paidCount: 1,
    });
  });

  it('hides an orphan split when the bill no longer admits payments', async () => {
    tableSessionFindFirstMock.mockResolvedValue(
      session({
        status: BillStatus.PAID,
        billSplits: [
          {
            id: 'split-1',
            status: BillSplitStatus.OPEN,
            splitMode: BillSplitMode.BY_AMOUNT,
            createdBySource: 'DINER',
            participants: [{ status: BillSplitParticipantStatus.PENDING }],
          },
        ],
      }),
    );

    const result = await service.execute('qr-token-1');

    expect(result?.activeSplit).toBeNull();
  });

  it('returns null when the table has no active session', async () => {
    tableSessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    const result = await service.execute('qr-token-1');

    expect(result).toBeNull();
  });

  it('returns null when the active session has no bill yet', async () => {
    tableSessionFindFirstMock.mockResolvedValue({
      bill: null,
      branch: { settings: null },
    });

    const result = await service.execute('qr-token-1');

    expect(result).toBeNull();
  });

  it('throws NotFoundException when the qr token does not resolve to an available table', async () => {
    tableSessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue(null);

    await expect(service.execute('bad-token')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
