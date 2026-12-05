import { NotFoundException } from '@nestjs/common';
import {
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  BillStatus,
  Prisma,
} from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { GetQrBillSplitService } from './get-qr-bill-split.service';

const d = (value: number | string) => new Prisma.Decimal(value);
const ITEM = '11111111-1111-4111-8111-111111111111';

describe('GetQrBillSplitService', () => {
  const tableSessionFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const billItemFindManyMock = jest.fn();
  const prisma = {
    tableSession: { findFirst: tableSessionFindFirstMock },
    table: { findFirst: tableFindFirstMock },
    billItem: { findMany: billItemFindManyMock },
  } as unknown as PrismaService;

  let service: GetQrBillSplitService;

  const participant = (
    id: string,
    status: BillSplitParticipantStatus,
    items: unknown[] = [],
  ) => ({
    id,
    participantToken: `token-${id}`,
    displayName: null,
    allocatedAmount: d(9000),
    paidAmount: status === BillSplitParticipantStatus.PAID ? d(9000) : d(0),
    status,
    items,
  });

  const split = (
    participants: ReturnType<typeof participant>[],
    overrides: Record<string, unknown> = {},
  ) => ({
    id: 'split-1',
    billId: 'bill-1',
    splitMode: BillSplitMode.BY_AMOUNT,
    status: BillSplitStatus.PARTIALLY_PAID,
    createdBySource: 'DINER',
    participants,
    ...overrides,
  });

  const sessionWith = (
    splits: unknown[],
    billOverrides: Record<string, unknown> = {},
  ) => ({
    bill: {
      id: 'bill-1',
      status: BillStatus.PARTIALLY_PAID,
      remainingAmount: d(18000),
      billSplits: splits,
      ...billOverrides,
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetQrBillSplitService(prisma);
  });

  describe('executeCurrent', () => {
    it('returns the tokens only for payable shares', async () => {
      tableSessionFindFirstMock.mockResolvedValue(
        sessionWith([
          split([
            participant('p1', BillSplitParticipantStatus.PAID),
            participant('p2', BillSplitParticipantStatus.PENDING),
            participant('p3', BillSplitParticipantStatus.FAILED),
            participant('p4', BillSplitParticipantStatus.PARTIALLY_PAID),
            participant('p5', BillSplitParticipantStatus.CANCELLED),
          ]),
        ]),
      );

      const result = await service.executeCurrent('qr-1');

      expect(result?.billRemainingAmount).toBe('18000');
      expect(result?.createdBySource).toBe('DINER');
      expect(result?.participants.map((p) => p.participantToken)).toEqual([
        null,
        'token-p2',
        'token-p3',
        'token-p4',
        null,
      ]);
    });

    it('reads everything with one joined statement', async () => {
      tableSessionFindFirstMock.mockResolvedValue(sessionWith([]));

      await service.executeCurrent('qr-1');

      expect(tableSessionFindFirstMock).toHaveBeenCalledTimes(1);
      expect(tableSessionFindFirstMock).toHaveBeenCalledWith(
        expect.objectContaining({ relationLoadStrategy: 'join' }),
      );
    });

    it('maps the reserved products of BY_ITEM shares with their description', async () => {
      tableSessionFindFirstMock.mockResolvedValue(
        sessionWith([
          split(
            [
              participant('p1', BillSplitParticipantStatus.PENDING, [
                {
                  billItemId: ITEM,
                  quantity: 1,
                  amount: d(9000),
                  billItem: { description: 'Pisco Sour' },
                },
              ]),
              participant('p2', BillSplitParticipantStatus.PENDING),
            ],
            { splitMode: BillSplitMode.BY_ITEM },
          ),
        ]),
      );

      const result = await service.executeCurrent('qr-1');

      expect(result?.splitMode).toBe(BillSplitMode.BY_ITEM);
      expect(result?.participants[0]?.items).toEqual([
        {
          billItemId: ITEM,
          description: 'Pisco Sour',
          quantity: 1,
          amount: '9000',
        },
      ]);
      expect(result?.participants[1]?.items).toEqual([]);
    });

    it('returns null without an active session', async () => {
      tableSessionFindFirstMock.mockResolvedValue(null);
      tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

      await expect(service.executeCurrent('qr-1')).resolves.toBeNull();
    });

    it('returns null when the bill has no active split', async () => {
      tableSessionFindFirstMock.mockResolvedValue(sessionWith([]));

      await expect(service.executeCurrent('qr-1')).resolves.toBeNull();
    });

    it('returns null for an orphan split on a paid bill', async () => {
      tableSessionFindFirstMock.mockResolvedValue(
        sessionWith(
          [split([participant('p1', BillSplitParticipantStatus.PENDING)])],
          { status: BillStatus.PAID },
        ),
      );

      await expect(service.executeCurrent('qr-1')).resolves.toBeNull();
    });

    it('answers 404 for an unavailable qr token', async () => {
      tableSessionFindFirstMock.mockResolvedValue(null);
      tableFindFirstMock.mockResolvedValue(null);

      await expect(service.executeCurrent('bad')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('executeItems', () => {
    const lines = (...rows: Array<Record<string, unknown>>) =>
      billItemFindManyMock.mockResolvedValue(
        rows.map((row, index) => ({
          id: `line-${index + 1}`,
          description: `Producto ${index + 1}`,
          quantity: 2,
          totalPrice: d(18000),
          discountAmount: d(0),
          splitClaims: [],
          ...row,
        })),
      );

    beforeEach(() => {
      tableSessionFindFirstMock.mockResolvedValue({
        bill: {
          id: 'bill-1',
          status: BillStatus.OPEN,
          remainingAmount: d(27000),
        },
      });
    });

    it('lists the available quantity and the amount of choosing 1..n units', async () => {
      lines({});

      const result = await service.executeItems('qr-1');

      expect(result).toEqual({
        billId: 'bill-1',
        billRemainingAmount: '27000',
        items: [
          {
            billItemId: 'line-1',
            description: 'Producto 1',
            quantity: 2,
            availableQuantity: 2,
            amountByQuantity: ['9000', '18000'],
          },
        ],
      });
    });

    it('queries only open lines without refunds, ordered and capped at 300', async () => {
      lines({});

      await service.executeItems('qr-1');

      expect(billItemFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { billId: 'bill-1', status: 'OPEN', refundedQuantity: 0 },
          relationLoadStrategy: 'join',
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 300,
        }),
      );
    });

    it('reduces the available quantity by the reservations of live shares', async () => {
      lines({ splitClaims: [{ quantity: 1, amount: d(9000) }] });

      const result = await service.executeItems('qr-1');

      expect(result.items[0]).toMatchObject({
        availableQuantity: 1,
        amountByQuantity: ['9000'],
      });
    });

    it('drops lines with nothing left to reserve', async () => {
      lines(
        { splitClaims: [{ quantity: 2, amount: d(18000) }] },
        {
          quantity: 2,
          totalPrice: d(10000),
          discountAmount: d(8000),
          splitClaims: [{ quantity: 1, amount: d(5000) }],
        },
        {},
      );

      const result = await service.executeItems('qr-1');

      expect(result.items.map((item) => item.billItemId)).toEqual(['line-3']);
    });

    it('returns an empty object when the table has no payable bill', async () => {
      tableSessionFindFirstMock.mockResolvedValue({ bill: null });

      await expect(service.executeItems('qr-1')).resolves.toEqual({
        billId: null,
        billRemainingAmount: '0',
        items: [],
      });
      expect(billItemFindManyMock).not.toHaveBeenCalled();
    });

    it('returns an empty object for a paid bill', async () => {
      tableSessionFindFirstMock.mockResolvedValue({
        bill: {
          id: 'bill-1',
          status: BillStatus.PAID,
          remainingAmount: d(0),
        },
      });

      await expect(service.executeItems('qr-1')).resolves.toEqual({
        billId: null,
        billRemainingAmount: '0',
        items: [],
      });
    });

    it('answers 404 for an unavailable qr token', async () => {
      tableSessionFindFirstMock.mockResolvedValue(null);
      tableFindFirstMock.mockResolvedValue(null);

      await expect(service.executeItems('bad')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
