import {
  MenuStatus,
  PaymentAccountStatus,
  PrinterStatus,
  TaxDocumentStatus,
  TerminalChargeStatus,
  TableSessionStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import { BranchAttentionPrismaRepository } from './branch-attention.prisma.repository';

describe('BranchAttentionPrismaRepository', () => {
  const now = new Date('2026-12-03T15:00:00.000Z');
  const taxCount = jest.fn();
  const taxFindMany = jest.fn();
  const printerCount = jest.fn();
  const printerFindMany = jest.fn();
  const chargeCount = jest.fn();
  const chargeFindMany = jest.fn();
  const accountFindMany = jest.fn();
  const sessionCount = jest.fn();
  const sessionFindMany = jest.fn();
  const itemCount = jest.fn();
  const itemFindMany = jest.fn();
  const prisma = {
    taxDocument: { count: taxCount, findMany: taxFindMany },
    printer: { count: printerCount, findMany: printerFindMany },
    terminalCharge: { count: chargeCount, findMany: chargeFindMany },
    restaurantPaymentAccount: { findMany: accountFindMany },
    tableSession: { count: sessionCount, findMany: sessionFindMany },
    menuItem: { count: itemCount, findMany: itemFindMany },
  } as unknown as PrismaService;

  let repository: BranchAttentionPrismaRepository;

  beforeEach(() => {
    jest.resetAllMocks();
    repository = new BranchAttentionPrismaRepository(prisma);
  });

  describe('taxDocumentsFailed', () => {
    it('counts rejected documents and pending ones that need a manual retry or outlived the automatic horizon', async () => {
      taxCount.mockResolvedValue(0);
      taxFindMany.mockResolvedValue([]);

      await repository.taxDocumentsFailed('branch-1', now);

      const where = (taxCount.mock.calls[0] as [{ where?: unknown }])[0];
      expect(where).toEqual({
        where: {
          branchId: 'branch-1',
          OR: [
            { status: TaxDocumentStatus.REJECTED },
            {
              status: TaxDocumentStatus.PENDING,
              OR: [
                { nextAttemptAt: null },
                {
                  createdAt: {
                    lt: new Date('2026-12-02T21:00:00.000Z'),
                  },
                },
              ],
            },
          ],
        },
      });
      expect(taxFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 3 }),
      );
    });

    it('labels samples with the table or ticket, then the folio', async () => {
      taxCount.mockResolvedValue(4);
      taxFindMany.mockResolvedValue([
        {
          folio: null,
          bill: {
            tableSession: {
              isCounter: false,
              ticketNumber: null,
              table: { name: 'Mesa M01' },
            },
          },
        },
        {
          folio: null,
          bill: {
            tableSession: {
              isCounter: true,
              ticketNumber: 12,
              table: { name: 'Mesa virtual' },
            },
          },
        },
        { folio: 77, bill: { tableSession: null } },
        { folio: null, bill: { tableSession: null } },
      ]);

      await expect(
        repository.taxDocumentsFailed('branch-1', now),
      ).resolves.toEqual({
        count: 4,
        samples: ['Mesa M01', 'Ticket #12', 'Folio 77', 'Boleta'],
      });
    });
  });

  it('counts active printers that are offline or in error', async () => {
    printerCount.mockResolvedValue(2);
    printerFindMany.mockResolvedValue([{ name: 'Barra' }, { name: 'Cocina' }]);

    await expect(repository.printersOffline('branch-1')).resolves.toEqual({
      count: 2,
      samples: ['Barra', 'Cocina'],
    });
    expect(printerCount).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
        active: true,
        status: { in: [PrinterStatus.OFFLINE, PrinterStatus.ERROR] },
      },
    });
  });

  it('counts unknown terminal charges and de-duplicates the labels', async () => {
    chargeCount.mockResolvedValue(3);
    chargeFindMany.mockResolvedValue([
      {
        terminal: { name: 'Getnet 1' },
        bill: {
          tableSession: {
            isCounter: false,
            ticketNumber: null,
            table: { name: 'Mesa M02' },
          },
        },
      },
      {
        terminal: { name: 'Getnet 1' },
        bill: {
          tableSession: {
            isCounter: false,
            ticketNumber: null,
            table: { name: 'Mesa M02' },
          },
        },
      },
      { terminal: { name: 'Getnet 1' }, bill: { tableSession: null } },
    ]);

    await expect(
      repository.terminalChargesUnknown('branch-1'),
    ).resolves.toEqual({ count: 3, samples: ['Mesa M02', 'Getnet 1'] });
    expect(chargeCount).toHaveBeenCalledWith({
      where: { branchId: 'branch-1', status: TerminalChargeStatus.UNKNOWN },
    });
  });

  it('flags payment accounts in error or connected with an expired token with one query', async () => {
    accountFindMany.mockResolvedValue([
      { provider: 'MERCADO_PAGO' },
      { provider: 'TRANSBANK' },
    ]);

    await expect(
      repository.paymentAccountErrors('restaurant-1', now),
    ).resolves.toEqual({ count: 2, samples: ['Mercado Pago', 'Transbank'] });
    expect(accountFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'restaurant-1',
          OR: [
            { status: PaymentAccountStatus.ERROR },
            {
              status: PaymentAccountStatus.CONNECTED,
              accessTokenExpiresAt: { lt: now },
            },
          ],
        },
      }),
    );
  });

  it('counts table sessions open longer than the floor threshold, oldest first, ignoring counters', async () => {
    sessionCount.mockResolvedValue(5);
    sessionFindMany.mockResolvedValue([
      { table: { name: 'Mesa M07' } },
      { table: { name: 'Mesa M03' } },
    ]);

    await expect(repository.staleTables('branch-1', now)).resolves.toEqual({
      count: 5,
      samples: ['Mesa M07', 'Mesa M03'],
    });
    expect(sessionCount).toHaveBeenCalledWith({
      where: {
        branchId: 'branch-1',
        isCounter: false,
        status: {
          in: [TableSessionStatus.OPEN, TableSessionStatus.PAYMENT_COMPLETED],
        },
        openedAt: { lt: new Date('2026-12-03T14:30:00.000Z') },
      },
    });
    expect(sessionFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { openedAt: 'asc' }, take: 3 }),
    );
  });

  it('counts unavailable items of the published menu of the branch only', async () => {
    itemCount.mockResolvedValue(1);
    itemFindMany.mockResolvedValue([{ name: 'Lomo saltado' }]);

    await expect(repository.unavailableMenuItems('branch-1')).resolves.toEqual({
      count: 1,
      samples: ['Lomo saltado'],
    });
    expect(itemCount).toHaveBeenCalledWith({
      where: {
        isAvailable: false,
        menuCategory: {
          menu: { branchId: 'branch-1', status: MenuStatus.PUBLISHED },
        },
      },
    });
  });
});
