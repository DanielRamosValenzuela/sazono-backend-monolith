import { NotFoundException } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';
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

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetQrBillService(prisma);
  });

  it('returns the bill summary for the active session with a single query', async () => {
    tableSessionFindFirstMock.mockResolvedValue({
      bill: {
        id: 'bill-1',
        status: BillStatus.PARTIALLY_PAID,
        subtotalAmount: new Prisma.Decimal(10000),
        discountAmount: new Prisma.Decimal(0),
        tipAmount: new Prisma.Decimal(1000),
        totalAmount: new Prisma.Decimal(11000),
        remainingAmount: new Prisma.Decimal(5000),
      },
    });

    const result = await service.execute('qr-token-1');

    expect(result).toEqual({
      billId: 'bill-1',
      status: BillStatus.PARTIALLY_PAID,
      subtotalAmount: '10000',
      discountAmount: '0',
      tipAmount: '1000',
      totalAmount: '11000',
      remainingAmount: '5000',
    });
    expect(tableFindFirstMock).not.toHaveBeenCalled();
  });

  it('returns null when the table has no active session', async () => {
    tableSessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    const result = await service.execute('qr-token-1');

    expect(result).toBeNull();
  });

  it('returns null when the active session has no bill yet', async () => {
    tableSessionFindFirstMock.mockResolvedValue({ bill: null });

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
