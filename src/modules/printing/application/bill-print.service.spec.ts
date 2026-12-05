import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import type { DailyZResponse } from '../../reports/application/get-daily-z.service';
import type { BillBody, ReceiptDocument } from '../domain/receipt-document';
import {
  BILL_PRINT_ROLES,
  BillPrintService,
  MANAGER_PRINT_ROLES,
} from './bill-print.service';

const BRANCH = '11111111-1111-1111-1111-111111111111';
const BILL = '22222222-2222-2222-2222-222222222222';
const REFUND = '33333333-3333-3333-3333-333333333333';
const PRINTER_A = '44444444-4444-4444-4444-444444444444';
const PRINTER_B = '55555555-5555-5555-5555-555555555555';
const user = {
  sub: 's',
  profileType: 'STAFF',
  profileId: 'staff-1',
  restaurantId: 'rest-1',
} as never;
const NOW = new Date('2026-12-05T17:32:00.000Z');
const dec = (value: number) => new Prisma.Decimal(value);
const bucket = (at: Date) => Math.floor(at.getTime() / 15_000);

const branchRecord = {
  name: 'Centro',
  address: 'Av. Providencia 1234',
  settings: { tipDefaultPercent: 0 },
  restaurant: {
    name: 'Belifest',
    legalName: 'Belifest SpA',
    taxId: '76.123.456-7',
    timezone: 'America/Santiago',
  },
};

const session = {
  isCounter: false,
  ticketNumber: null,
  customerLabel: null,
  table: { code: '7' },
  assignedStaffUser: { firstName: 'Juanita', lastName: 'Perez' },
  openedByStaffUser: null,
};

const billRecord = (overrides: Record<string, unknown> = {}) => ({
  id: BILL,
  number: 675,
  status: 'OPEN',
  subtotalAmount: dec(18000),
  discountAmount: dec(0),
  tipAmount: dec(0),
  totalAmount: dec(18000),
  remainingAmount: dec(18000),
  refundedAmount: dec(0),
  tableSession: session,
  branch: branchRecord,
  ...overrides,
});

const lineRecords = [
  { description: 'Pizza', quantity: 1, totalPrice: dec(9000) },
  { description: 'Cerveza', quantity: 1, totalPrice: dec(9000) },
];

const printerRecord = (
  id: string,
  overrides: Record<string, unknown> = {},
) => ({
  id,
  name: id === PRINTER_A ? 'Caja' : 'Barra',
  status: 'ONLINE',
  transport: 'SIMULATED',
  active: true,
  printReceipts: true,
  ...overrides,
});

const refundRecord = (overrides: Record<string, unknown> = {}) => ({
  id: REFUND,
  status: 'SUCCEEDED',
  amount: dec(9000),
  tipAmount: dec(0),
  method: 'CASH_MANUAL',
  reasonCode: 'OTHER',
  reasonText: 'Cobro duplicado',
  creditNoteStatus: 'NOT_REQUIRED',
  completedAt: new Date('2026-12-05T18:00:00.000Z'),
  items: [{ nameSnapshot: 'Pizza', quantity: 1, amount: dec(9000) }],
  taxDocument: null,
  bill: { number: 675, tableSession: session },
  branch: branchRecord,
  ...overrides,
});

const zResponse = (overrides: Partial<DailyZResponse> = {}): DailyZResponse =>
  ({
    branchId: BRANCH,
    date: '2026-12-05',
    timeZone: 'America/Santiago',
    businessDayStartHour: 4,
    cashierScoped: false,
    sales: {
      documents: { count: 1, firstNumber: 1, lastNumber: 1 },
      partialCollections: { bills: 0, amount: '0' },
      netAmount: '15126',
      exemptAmount: '0',
      vatAmount: '2874',
      total: '18000',
      tipAmount: '0',
      collected: '18000',
      discounts: '0',
      discountCount: 0,
      discountsByReason: [],
      discountsByApprover: [],
    },
    refunds: { count: 0, amount: '0' },
    afterRefunds: { netAmount: '15126' },
    byMethod: [{ label: 'Efectivo', collected: '18000' }],
    byCategory: [{ category: 'Pizzas', amount: '18000' }],
    byItem: [{ name: 'Pizza', quantity: 2, amount: '18000' }],
    cashClosing: { rows: [], expectedCash: '0' },
    ...overrides,
  }) as unknown as DailyZResponse;

function setup(roles: Role[] = [Role.CASHIER]) {
  const context = {
    staffUserId: 'staff-1',
    restaurantId: 'rest-1',
    branchId: BRANCH,
    roles,
  };
  const prisma = {
    bill: { findFirst: jest.fn().mockResolvedValue(billRecord()) },
    billItem: { findMany: jest.fn().mockResolvedValue(lineRecords) },
    payment: {
      findMany: jest.fn().mockResolvedValue([
        {
          method: 'CASH',
          amount: dec(18000),
          tipAmount: dec(0),
          paidAt: new Date('2026-12-05T17:40:00.000Z'),
        },
      ]),
    },
    taxDocument: { findMany: jest.fn().mockResolvedValue([]) },
    refund: { findFirst: jest.fn().mockResolvedValue(refundRecord()) },
    branch: { findUnique: jest.fn().mockResolvedValue(branchRecord) },
    staffUser: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ firstName: 'Ana', lastName: 'Soto' }),
    },
    printer: {
      findMany: jest.fn().mockResolvedValue([printerRecord(PRINTER_A)]),
    },
    printJob: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn(),
    },
  };
  const access = { ensureAccess: jest.fn().mockResolvedValue(context) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const wake = { notifyBranch: jest.fn() };
  const printers = { assertTcpAllowed: jest.fn() };
  const dailyZ = { execute: jest.fn().mockResolvedValue(zResponse()) };
  const service = new BillPrintService(
    prisma as never,
    access as never,
    audit as never,
    wake as never,
    printers as never,
    dailyZ as never,
  );

  return { prisma, access, audit, wake, printers, dailyZ, service };
}

type Setup = ReturnType<typeof setup>;
type Row = { label: string; value: string };

type EnqueuedJob = {
  id: string;
  branchId: string;
  printerId: string;
  kind: string;
  idempotencyKey: string;
  document: ReceiptDocument & { bill: BillBody };
};

const enqueued = (prisma: Setup['prisma']): EnqueuedJob =>
  (prisma.printJob.createMany.mock.calls[0] as [{ data: EnqueuedJob[] }])[0]
    .data[0];

const rowsOf = (document: {
  bill: { sections: Array<{ rows: Row[] }> };
}): string[][] =>
  document.bill.sections.flatMap((section) =>
    section.rows.map((row) => [row.label, row.value]),
  );

describe('BillPrintService', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('roles', () => {
    it.each([
      ['listReceiptPrinters', BILL_PRINT_ROLES],
      ['printPreBill', BILL_PRINT_ROLES],
      ['printPaymentReceipt', BILL_PRINT_ROLES],
      ['printRefundSlip', MANAGER_PRINT_ROLES],
      ['printZReport', MANAGER_PRINT_ROLES],
    ])('checks the roles of %s', async (method, roles) => {
      const { access, service } = setup();
      const args: Record<string, unknown[]> = {
        listReceiptPrinters: [user, BRANCH],
        printPreBill: [user, BRANCH, BILL, {}],
        printPaymentReceipt: [user, BRANCH, BILL, {}],
        printRefundSlip: [user, BRANCH, REFUND, {}],
        printZReport: [user, BRANCH, {}],
      };
      const call = (
        service as unknown as Record<
          string,
          (...a: unknown[]) => Promise<unknown>
        >
      )[method];

      await call.apply(service, args[method]);

      expect(access.ensureAccess).toHaveBeenCalledWith(user, BRANCH, roles);
    });

    it('lets the waiter print bills and receipts but not refunds or the Z', () => {
      expect(BILL_PRINT_ROLES).toEqual([
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.CASHIER,
        Role.WAITER,
      ]);
      expect(MANAGER_PRINT_ROLES).toEqual([
        Role.ADMIN,
        Role.SUPERVISOR,
        Role.CASHIER,
      ]);
    });

    it('stops at the access check without reading anything', async () => {
      const { access, prisma, service } = setup();

      access.ensureAccess.mockRejectedValue(new ForbiddenException());

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.bill.findFirst).not.toHaveBeenCalled();
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });
  });

  describe('tenancy', () => {
    it('answers 404 BILL_NOT_FOUND for a bill of another branch and enqueues nothing', async () => {
      const { prisma, service } = setup();

      prisma.bill.findFirst.mockResolvedValue(null);

      const error = await service
        .printPreBill(user, BRANCH, BILL, {})
        .catch((e) => e);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(error.getResponse()).toMatchObject({ code: 'BILL_NOT_FOUND' });
      expect(prisma.bill.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: BILL, branchId: BRANCH } }),
      );
      expect(prisma.billItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ bill: { branchId: BRANCH } }),
        }),
      );
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('answers 404 BILL_NOT_FOUND on the receipt of a bill of another branch', async () => {
      const { prisma, service } = setup();

      prisma.bill.findFirst.mockResolvedValue(null);

      await expect(
        service.printPaymentReceipt(user, BRANCH, BILL, {}),
      ).rejects.toMatchObject({ response: { code: 'BILL_NOT_FOUND' } });
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('answers 404 REFUND_NOT_FOUND for a refund of another branch', async () => {
      const { prisma, service } = setup();

      prisma.refund.findFirst.mockResolvedValue(null);

      await expect(
        service.printRefundSlip(user, BRANCH, REFUND, {}),
      ).rejects.toMatchObject({ response: { code: 'REFUND_NOT_FOUND' } });
      expect(prisma.refund.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: REFUND, branchId: BRANCH } }),
      );
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('looks for printers only inside the branch', async () => {
      const { prisma, service } = setup();

      await service.printPreBill(user, BRANCH, BILL, { printerId: PRINTER_A });

      expect(prisma.printer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            branchId: BRANCH,
            OR: [{ active: true, printReceipts: true }, { id: PRINTER_A }],
          },
        }),
      );
    });
  });

  describe('states', () => {
    it.each(['OPEN', 'PARTIALLY_PAID'])(
      'prints the bill of a %s bill',
      async (status) => {
        const { prisma, service } = setup();

        prisma.bill.findFirst.mockResolvedValue(billRecord({ status }));

        await expect(
          service.printPreBill(user, BRANCH, BILL, {}),
        ).resolves.toMatchObject({ deduplicated: false });
      },
    );

    it.each(['PAID', 'ABANDONED', 'VOID'])(
      'refuses the bill of a %s bill',
      async (status) => {
        const { prisma, service } = setup();

        prisma.bill.findFirst.mockResolvedValue(billRecord({ status }));

        const error = await service
          .printPreBill(user, BRANCH, BILL, {})
          .catch((e) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect(error.getResponse()).toMatchObject({ code: 'BILL_NOT_OPEN' });
        expect(prisma.printJob.createMany).not.toHaveBeenCalled();
      },
    );

    it('refuses a bill without open lines', async () => {
      const { prisma, service } = setup();

      prisma.billItem.findMany.mockResolvedValue([]);

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).rejects.toMatchObject({ response: { code: 'BILL_EMPTY' } });
    });

    it('refuses a receipt for a bill without paid payments', async () => {
      const { prisma, service } = setup();

      prisma.payment.findMany.mockResolvedValue([]);

      await expect(
        service.printPaymentReceipt(user, BRANCH, BILL, {}),
      ).rejects.toMatchObject({ response: { code: 'BILL_NOT_PAID' } });
      expect(prisma.payment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { billId: BILL, bill: { branchId: BRANCH }, status: 'PAID' },
        }),
      );
    });

    it.each(['PAID', 'ABANDONED', 'VOID', 'PARTIALLY_PAID'])(
      'prints the receipt of a %s bill that has a payment',
      async (status) => {
        const { prisma, service } = setup();

        prisma.bill.findFirst.mockResolvedValue(billRecord({ status }));

        await expect(
          service.printPaymentReceipt(user, BRANCH, BILL, {}),
        ).resolves.toMatchObject({ displayNumber: 'COMPROBANTE #675' });
      },
    );

    it.each(['PENDING', 'FAILED', 'REQUIRES_MANUAL_REVIEW'])(
      'refuses the slip of a %s refund',
      async (status) => {
        const { prisma, service } = setup();

        prisma.refund.findFirst.mockResolvedValue(refundRecord({ status }));

        await expect(
          service.printRefundSlip(user, BRANCH, REFUND, {}),
        ).rejects.toMatchObject({
          response: { code: 'REFUND_NOT_COMPLETED' },
        });
      },
    );
  });

  describe('printer choice', () => {
    it('uses the only eligible printer', async () => {
      const { service, printers } = setup();

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).resolves.toMatchObject({
        printerId: PRINTER_A,
        printerName: 'Caja',
        printerStatus: 'ONLINE',
      });
      expect(printers.assertTcpAllowed).toHaveBeenCalledWith('SIMULATED');
    });

    it('answers NO_RECEIPT_PRINTER when none is marked', async () => {
      const { prisma, service } = setup();

      prisma.printer.findMany.mockResolvedValue([]);

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).rejects.toMatchObject({ response: { code: 'NO_RECEIPT_PRINTER' } });
    });

    it('asks for the printer when there are two and lists them', async () => {
      const { prisma, service } = setup();

      prisma.printer.findMany.mockResolvedValue([
        printerRecord(PRINTER_A),
        printerRecord(PRINTER_B),
      ]);

      const error = await service
        .printPreBill(user, BRANCH, BILL, {})
        .catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({
        code: 'RECEIPT_PRINTER_REQUIRED',
        printers: [
          { id: PRINTER_A, name: 'Caja' },
          { id: PRINTER_B, name: 'Barra' },
        ],
      });
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('uses the printer that was chosen among two', async () => {
      const { prisma, service } = setup();

      prisma.printer.findMany.mockResolvedValue([
        printerRecord(PRINTER_A),
        printerRecord(PRINTER_B),
      ]);

      await expect(
        service.printPreBill(user, BRANCH, BILL, { printerId: PRINTER_B }),
      ).resolves.toMatchObject({ printerId: PRINTER_B, printerName: 'Barra' });
    });

    it('answers 404 PRINTER_NOT_FOUND for a printer of another branch', async () => {
      const { service } = setup();

      await expect(
        service.printPreBill(user, BRANCH, BILL, { printerId: PRINTER_B }),
      ).rejects.toMatchObject({
        status: 404,
        response: { code: 'PRINTER_NOT_FOUND' },
      });
    });

    it.each([
      ['inactive', { active: false }],
      ['unmarked', { printReceipts: false }],
    ])(
      'answers 409 PRINTER_NOT_FOR_RECEIPTS for an %s printer',
      async (_name, flags) => {
        const { prisma, service } = setup();

        prisma.printer.findMany.mockResolvedValue([
          printerRecord(PRINTER_A),
          printerRecord(PRINTER_B, flags),
        ]);

        await expect(
          service.printPreBill(user, BRANCH, BILL, { printerId: PRINTER_B }),
        ).rejects.toMatchObject({
          status: 409,
          response: { code: 'PRINTER_NOT_FOR_RECEIPTS' },
        });
      },
    );

    it('propagates PRINTING_TCP_DISABLED for a TCP printer', async () => {
      const { prisma, printers, service } = setup();

      prisma.printer.findMany.mockResolvedValue([
        printerRecord(PRINTER_A, { transport: 'TCP' }),
      ]);
      printers.assertTcpAllowed.mockImplementation(() => {
        throw new ConflictException({ code: 'PRINTING_TCP_DISABLED' });
      });

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).rejects.toMatchObject({ response: { code: 'PRINTING_TCP_DISABLED' } });
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('lists the active receipt printers without their connection', async () => {
      const { prisma, service } = setup();

      await service.listReceiptPrinters(user, BRANCH);

      expect(prisma.printer.findMany).toHaveBeenCalledWith({
        where: { branchId: BRANCH, active: true, printReceipts: true },
        select: { id: true, name: true, status: true, transport: true },
        orderBy: { name: 'asc' },
      });
    });
  });

  describe('idempotency', () => {
    it('builds the key with the printer and a 15 second bucket and queues once', async () => {
      const { prisma, service } = setup();
      const result = await service.printPreBill(user, BRANCH, BILL, {});
      const [{ data, skipDuplicates }] =
        prisma.printJob.createMany.mock.calls[0];

      expect(skipDuplicates).toBe(true);
      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({
        branchId: BRANCH,
        printerId: PRINTER_A,
        kind: 'PRECUENTA',
        idempotencyKey: `PRECUENTA:${BILL}:P:${PRINTER_A}:${bucket(NOW)}`,
      });
      expect(data[0].id).toBe(result.jobId);
      expect(result.deduplicated).toBe(false);
    });

    it('uses the documented key shape for each kind', async () => {
      const receipt = setup();
      const refund = setup();
      const z = setup([Role.ADMIN]);

      await receipt.service.printPaymentReceipt(user, BRANCH, BILL, {});
      await refund.service.printRefundSlip(user, BRANCH, REFUND, {});
      await z.service.printZReport(user, BRANCH, {});

      expect(enqueued(receipt.prisma).idempotencyKey).toBe(
        `RECEIPT:${BILL}:P:${PRINTER_A}:${bucket(NOW)}`,
      );
      expect(enqueued(refund.prisma).idempotencyKey).toBe(
        `CREDIT_NOTE:${REFUND}:P:${PRINTER_A}:${bucket(NOW)}`,
      );
      expect(enqueued(z.prisma).idempotencyKey).toBe(
        `Z_REPORT:${BRANCH}:2026-12-05:staff-1:P:${PRINTER_A}:${bucket(NOW)}`,
      );
    });

    it('returns the recent job of the same document and printer even across the bucket boundary', async () => {
      const { prisma, audit, wake, service } = setup();
      const justBefore = new Date(bucket(NOW) * 15_000 - 100);
      const justAfter = new Date(justBefore.getTime() + 300);

      jest.setSystemTime(justBefore);
      await service.printPreBill(user, BRANCH, BILL, {});

      const first = enqueued(prisma);

      jest.setSystemTime(justAfter);
      prisma.printJob.findMany.mockResolvedValue([
        {
          id: first.id,
          printerId: PRINTER_A,
          idempotencyKey: first.idempotencyKey,
        },
      ]);

      const second = await service.printPreBill(user, BRANCH, BILL, {});

      expect(bucket(justAfter)).not.toBe(bucket(justBefore));
      expect(second).toMatchObject({ jobId: first.id, deduplicated: true });
      expect(prisma.printJob.createMany).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(wake.notifyBranch).toHaveBeenCalledTimes(1);
    });

    it('creates a new job once the 15 second window has passed', async () => {
      const { prisma, service } = setup();

      await service.printPreBill(user, BRANCH, BILL, {});
      jest.setSystemTime(new Date(NOW.getTime() + 16_000));
      await service.printPreBill(user, BRANCH, BILL, {});

      expect(prisma.printJob.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            createdAt: { gte: new Date(NOW.getTime() + 1_000) },
          }),
        }),
      );
      expect(prisma.printJob.createMany).toHaveBeenCalledTimes(2);
    });

    it('does not mix up another printer or another document in the window', async () => {
      const { prisma, service } = setup();

      prisma.printJob.findMany.mockResolvedValue([
        {
          id: 'job-other-printer',
          printerId: PRINTER_B,
          idempotencyKey: `PRECUENTA:${BILL}:P:${PRINTER_B}:1`,
        },
        {
          id: 'job-other-bill',
          printerId: PRINTER_A,
          idempotencyKey: `PRECUENTA:other:P:${PRINTER_A}:1`,
        },
      ]);

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).resolves.toMatchObject({ deduplicated: false });
    });

    it('answers with the winner of a race when the unique key was taken', async () => {
      const { prisma, audit, wake, service } = setup();

      prisma.printJob.createMany.mockResolvedValue({ count: 0 });
      prisma.printJob.findUnique.mockResolvedValue({ id: 'job-winner' });

      const result = await service.printPreBill(user, BRANCH, BILL, {});

      expect(result).toMatchObject({ jobId: 'job-winner', deduplicated: true });
      expect(prisma.printJob.findUnique).toHaveBeenCalledWith({
        where: {
          idempotencyKey: `PRECUENTA:${BILL}:P:${PRINTER_A}:${bucket(NOW)}`,
        },
        select: { id: true },
      });
      expect(audit.record).not.toHaveBeenCalled();
      expect(wake.notifyBranch).not.toHaveBeenCalled();
    });

    it('searches the recent jobs by branch, kind and document prefix', async () => {
      const { prisma, service } = setup();

      await service.printPreBill(user, BRANCH, BILL, {});

      expect(prisma.printJob.findMany).toHaveBeenCalledWith({
        where: {
          branchId: BRANCH,
          kind: 'PRECUENTA',
          createdAt: { gte: new Date(NOW.getTime() - 15_000) },
          idempotencyKey: { startsWith: `PRECUENTA:${BILL}:` },
        },
        select: { id: true, printerId: true, idempotencyKey: true },
        take: 50,
      });
    });
  });

  describe('Z report', () => {
    it('asks the report service with the caller and the requested date', async () => {
      const { dailyZ, service } = setup([Role.ADMIN]);

      const result = await service.printZReport(user, BRANCH, {
        date: '2026-12-04',
      });

      expect(dailyZ.execute).toHaveBeenCalledWith(user, BRANCH, '2026-12-04');
      expect(result.displayNumber).toBe('Z DIARIO 2026-12-05');
    });

    it('prints sales, products and the cash closing for a manager', async () => {
      const { prisma, service } = setup([Role.ADMIN]);

      await service.printZReport(user, BRANCH, {});

      const { document } = enqueued(prisma);
      const titles = document.bill.sections.map(
        (section: { title: string | null }) => section.title,
      );

      expect(document.kind).toBe('Z_REPORT');
      expect(titles).toEqual([
        'Ventas',
        'Por medio de pago',
        'Por categoría',
        'Por producto',
        'Cierre de caja',
      ]);
      expect(document.bill.notes.at(-1)).toBe(
        'Impreso por Ana Soto 05/12/2026 14:32',
      );
    });

    it('gives the cashier only the cash closing the report returned', async () => {
      const { prisma, dailyZ, service } = setup([Role.CASHIER]);

      dailyZ.execute.mockResolvedValue(
        zResponse({
          cashierScoped: true,
          sales: null,
          refunds: null,
          afterRefunds: null,
          byMethod: [],
          byCategory: [],
          byItem: [],
          cashClosing: {
            rows: [
              {
                staffUserId: 'staff-1',
                name: null,
                cashSales: '5000',
                cashIn: '0',
                cashOut: '0',
                refundOut: '0',
                otherMovements: '0',
                expectedCash: '5000',
              },
            ],
            expectedCash: '5000',
            sessions: [],
          },
        }),
      );

      await service.printZReport(user, BRANCH, { date: '2020-01-01' });

      const { document } = enqueued(prisma);
      const text = JSON.stringify(document);

      expect(dailyZ.execute).toHaveBeenCalledWith(user, BRANCH, '2020-01-01');
      expect(document.bill.sections).toHaveLength(1);
      expect(document.bill.sections[0].title).toBe('Cierre de caja');
      expect(text).not.toContain('Cobrado total');
      expect(text).not.toContain('Por medio de pago');
      expect(text).toContain('Cierre de Ana Soto');
    });

    it('propagates the error of the report without enqueuing', async () => {
      const { prisma, dailyZ, service } = setup([Role.ADMIN]);

      dailyZ.execute.mockRejectedValue(
        new NotFoundException({ code: 'INVALID_DATE' }),
      );

      await expect(
        service.printZReport(user, BRANCH, { date: '2999-01-01' }),
      ).rejects.toMatchObject({ response: { code: 'INVALID_DATE' } });
      expect(prisma.printJob.createMany).not.toHaveBeenCalled();
    });

    it('audits the Z against the branch with the date', async () => {
      const { audit, service } = setup([Role.ADMIN]);
      const result = await service.printZReport(user, BRANCH, {});

      expect(audit.record).toHaveBeenCalledWith(null, {
        restaurantId: 'rest-1',
        branchId: BRANCH,
        actorStaffUserId: 'staff-1',
        actorRole: Role.ADMIN,
        action: 'Z_REPORT_PRINTED',
        entityType: 'Branch',
        entityId: BRANCH,
        after: {
          date: '2026-12-05',
          jobId: result.jobId,
          printerId: PRINTER_A,
        },
      });
    });
  });

  describe('documents', () => {
    it('queues a pre-bill with the lines, the balance and the suggested tip', async () => {
      const { prisma, service } = setup();

      await service.printPreBill(user, BRANCH, BILL, {});

      const { document } = enqueued(prisma);
      const rows = rowsOf(document);

      expect(document.header.number).toBe('CUENTA #675');
      expect(document.copies).toBe(1);
      expect(document.bill.lines).toEqual([
        { label: '1 x Pizza', value: '$9.000' },
        { label: '1 x Cerveza', value: '$9.000' },
      ]);
      expect(rows).toContainEqual(['SALDO A PAGAR', '$18.000']);
      expect(rows).toContainEqual(['Propina sugerida 10%', '$1.800']);
      expect(document.meta).toMatchObject({
        placeLabel: 'MESA 7',
        staffLabel: 'PEREZ, JUANITA',
      });
      expect(prisma.billItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 301 }),
      );
    });

    it('uses the branch tip percent for the suggestion', async () => {
      const { prisma, service } = setup();

      prisma.bill.findFirst.mockResolvedValue(
        billRecord({
          branch: { ...branchRecord, settings: { tipDefaultPercent: 15 } },
        }),
      );

      await service.printPreBill(user, BRANCH, BILL, {});

      expect(JSON.stringify(enqueued(prisma).document)).toContain(
        'Propina sugerida 15%',
      );
    });

    it('queues a receipt with the payments, the VAT line and the tax documents', async () => {
      const { prisma, service } = setup();

      prisma.taxDocument.findMany.mockResolvedValue([
        { type: 'BOLETA_AFECTA', status: 'ISSUED', folio: 99 },
      ]);
      prisma.bill.findFirst.mockResolvedValue(
        billRecord({ status: 'PAID', remainingAmount: dec(0) }),
      );

      await service.printPaymentReceipt(user, BRANCH, BILL, {});

      const { document } = enqueued(prisma);
      const rows = rowsOf(document);

      expect(document.kind).toBe('RECEIPT');
      expect(rows).toContainEqual(['Efectivo', '$18.000']);
      expect(rows).toContainEqual(['IVA incluido', '$2.874']);
      expect(rows).toContainEqual(['Boleta electrónica N° 99', '']);
      expect(prisma.taxDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ billId: BILL, branchId: BRANCH }),
        }),
      );
    });

    it('queues a refund slip with the credit note state', async () => {
      const { prisma, service } = setup();

      prisma.refund.findFirst.mockResolvedValue(
        refundRecord({
          creditNoteStatus: 'PENDING',
          taxDocument: {
            status: 'ISSUED',
            folio: 7,
            referenceDocument: { folio: 99 },
          },
        }),
      );

      const result = await service.printRefundSlip(user, BRANCH, REFUND, {});
      const text = JSON.stringify(enqueued(prisma).document);

      expect(result.displayNumber).toBe('REEMBOLSO #675');
      expect(text).toContain('Nota de crédito N° 7');
      expect(text).toContain('Ref. boleta N° 99');
    });
  });

  describe('audit and wake', () => {
    it('audits with the highest role of the caller and the job and printer', async () => {
      const { audit, service } = setup([Role.WAITER, Role.CASHIER]);
      const result = await service.printPaymentReceipt(user, BRANCH, BILL, {});

      expect(audit.record).toHaveBeenCalledTimes(1);
      expect(audit.record).toHaveBeenCalledWith(null, {
        restaurantId: 'rest-1',
        branchId: BRANCH,
        actorStaffUserId: 'staff-1',
        actorRole: Role.CASHIER,
        action: 'BILL_RECEIPT_PRINTED',
        entityType: 'Bill',
        entityId: BILL,
        after: { jobId: result.jobId, printerId: PRINTER_A },
      });
    });

    it('records the pre-bill and the refund slip with their own action and entity', async () => {
      const { audit, service } = setup();

      await service.printPreBill(user, BRANCH, BILL, {});
      await service.printRefundSlip(user, BRANCH, REFUND, {});

      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          action: 'BILL_PRECUENTA_PRINTED',
          entityType: 'Bill',
          entityId: BILL,
        }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          action: 'REFUND_SLIP_PRINTED',
          entityType: 'Refund',
          entityId: REFUND,
        }),
      );
    });

    it('still answers when the audit fails and logs a warning', async () => {
      const { audit, wake, service } = setup();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      audit.record.mockRejectedValue(new Error('db down'));

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).resolves.toMatchObject({ deduplicated: false });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('db down');
      expect(wake.notifyBranch).toHaveBeenCalledTimes(1);
    });

    it('wakes the devices of the branch once and survives a wake failure', async () => {
      const { wake, service } = setup();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      await service.printPreBill(user, BRANCH, BILL, {});
      expect(wake.notifyBranch).toHaveBeenCalledTimes(1);
      expect(wake.notifyBranch).toHaveBeenCalledWith(BRANCH);

      wake.notifyBranch.mockImplementation(() => {
        throw new Error('push down');
      });
      jest.setSystemTime(new Date(NOW.getTime() + 20_000));

      await expect(
        service.printPreBill(user, BRANCH, BILL, {}),
      ).resolves.toMatchObject({ deduplicated: false });
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
