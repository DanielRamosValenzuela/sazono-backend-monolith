import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BillItemStatus,
  BillStatus,
  PaymentStatus,
  Prisma,
  PrintJobKind,
  RefundStatus,
  Role,
  TaxDocumentStatus,
  TaxDocumentType,
  type Printer,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { highestRole } from '../../../common/audit/actor-role';
import {
  BranchAccessService,
  type BranchAccessContext,
} from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { computeVatBreakdown } from '../../billing/domain/tax-policy';
import {
  GetDailyZService,
  type DailyZResponse,
} from '../../reports/application/get-daily-z.service';
import {
  MAX_BILL_LINES,
  MAX_BILL_PAYMENTS,
  buildPaymentReceiptDocument,
  buildPreBillDocument,
  buildRefundSlipDocument,
  buildZReportDocument,
  type BillDocumentContext,
} from '../domain/bill-document-builder';
import { DEFAULT_TIMEZONE } from '../domain/business-day';
import {
  formatPlaceLabel,
  formatStaffLabel,
  sanitizeText,
} from '../domain/receipt-builder';
import type { ReceiptDocument } from '../domain/receipt-document';
import type {
  PrintBillDocumentDto,
  PrintZReportDto,
} from '../presentation/http/dto/printing.dto';
import { PrintWakeService } from './print-wake.service';
import { PrintersService } from './printers.service';

export const BILL_PRINT_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
  Role.WAITER,
];
export const MANAGER_PRINT_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
];

export const DEDUP_WINDOW_MS = 15_000;
const RECENT_JOBS_LIMIT = 50;

export type ReceiptPrinterResponse = {
  id: string;
  name: string;
  status: Printer['status'];
  transport: Printer['transport'];
};

export type PrintDocumentResponse = {
  jobId: string;
  printerId: string;
  printerName: string;
  printerStatus: Printer['status'];
  displayNumber: string;
  deduplicated: boolean;
};

type PrinterCandidate = {
  id: string;
  name: string;
  status: Printer['status'];
  transport: Printer['transport'];
  active: boolean;
  printReceipts: boolean;
};

type RecentJob = { id: string; printerId: string; idempotencyKey: string };

type EnqueueSpec = {
  kind: PrintJobKind;
  entityPrefix: string;
  keyBase: string;
  document: ReceiptDocument;
  audit: {
    action: string;
    entityType: string;
    entityId: string;
    after?: Prisma.InputJsonObject;
  };
};

const STAFF_NAME_SELECT = { firstName: true, lastName: true } as const;

const SESSION_SELECT = {
  isCounter: true,
  ticketNumber: true,
  customerLabel: true,
  table: { select: { code: true } },
  assignedStaffUser: { select: STAFF_NAME_SELECT },
  openedByStaffUser: { select: STAFF_NAME_SELECT },
} satisfies Prisma.TableSessionSelect;

const BRANCH_SELECT = {
  name: true,
  address: true,
  settings: { select: { tipDefaultPercent: true } },
  restaurant: {
    select: {
      name: true,
      legalName: true,
      taxId: true,
      country: true,
      timezone: true,
    },
  },
} satisfies Prisma.BranchSelect;

const BILL_SELECT = {
  id: true,
  number: true,
  status: true,
  subtotalAmount: true,
  discountAmount: true,
  tipAmount: true,
  totalAmount: true,
  remainingAmount: true,
  refundedAmount: true,
  tableSession: { select: SESSION_SELECT },
  branch: { select: BRANCH_SELECT },
} satisfies Prisma.BillSelect;

const REFUND_SELECT = {
  id: true,
  status: true,
  amount: true,
  tipAmount: true,
  method: true,
  reasonCode: true,
  reasonText: true,
  creditNoteStatus: true,
  completedAt: true,
  items: {
    select: { nameSnapshot: true, quantity: true, amount: true },
    orderBy: { createdAt: 'asc' },
  },
  taxDocument: {
    select: {
      status: true,
      folio: true,
      referenceDocument: { select: { folio: true } },
    },
  },
  bill: {
    select: { number: true, tableSession: { select: SESSION_SELECT } },
  },
  branch: { select: BRANCH_SELECT },
} satisfies Prisma.RefundSelect;

type BranchRecord = Prisma.BranchGetPayload<{
  select: typeof BRANCH_SELECT;
}>;
type SessionRecord = Prisma.TableSessionGetPayload<{
  select: typeof SESSION_SELECT;
}>;

const num = (value: Prisma.Decimal | number): number => Number(value);

function documentContext(
  branch: BranchRecord,
  session: SessionRecord | null,
  now: Date,
): BillDocumentContext {
  const staff =
    session?.assignedStaffUser ?? session?.openedByStaffUser ?? null;

  return {
    restaurant: {
      name: branch.restaurant.name,
      legalName: branch.restaurant.legalName,
      taxId: branch.restaurant.taxId,
      country: branch.restaurant.country,
    },
    branch: { name: branch.name, address: branch.address },
    timezone: branch.restaurant.timezone || DEFAULT_TIMEZONE,
    now,
    placeLabel: session
      ? formatPlaceLabel(
          session.isCounter,
          session.ticketNumber,
          session.table.code,
        )
      : '',
    staffLabel: formatStaffLabel(staff, false),
    customerLabel: session?.customerLabel ?? null,
  };
}

function billLinesOf(
  lines: Array<{
    description: string;
    quantity: number;
    totalPrice: Prisma.Decimal;
  }>,
) {
  return lines.map((line) => ({
    quantity: line.quantity,
    description: line.description,
    totalAmount: num(line.totalPrice),
  }));
}

@Injectable()
export class BillPrintService {
  private readonly logger = new Logger(BillPrintService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly audit: AuditService,
    private readonly wake: PrintWakeService,
    private readonly printers: PrintersService,
    private readonly dailyZ: GetDailyZService,
  ) {}

  async listReceiptPrinters(
    authUser: JwtPayload,
    branchId: string,
  ): Promise<ReceiptPrinterResponse[]> {
    await this.branchAccess.ensureAccess(authUser, branchId, BILL_PRINT_ROLES);

    return this.prisma.printer.findMany({
      where: { branchId, active: true, printReceipts: true },
      select: { id: true, name: true, status: true, transport: true },
      orderBy: { name: 'asc' },
    });
  }

  async printPreBill(
    authUser: JwtPayload,
    branchId: string,
    billId: string,
    dto: PrintBillDocumentDto,
  ): Promise<PrintDocumentResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      BILL_PRINT_ROLES,
    );
    const now = new Date();
    const entityPrefix = `${PrintJobKind.PRECUENTA}:${billId}:`;
    const [bill, lines, printers, recent] = await Promise.all([
      this.prisma.bill.findFirst({
        where: { id: billId, branchId },
        select: BILL_SELECT,
        relationLoadStrategy: 'join',
      }),
      this.prisma.billItem.findMany({
        where: {
          billId,
          bill: { branchId },
          status: BillItemStatus.OPEN,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_BILL_LINES + 1,
        select: { description: true, quantity: true, totalPrice: true },
      }),
      this.findPrinters(branchId, dto.printerId),
      this.findRecentJobs(branchId, PrintJobKind.PRECUENTA, entityPrefix, now),
    ]);

    if (!bill) {
      throw this.billNotFound();
    }

    if (
      bill.status !== BillStatus.OPEN &&
      bill.status !== BillStatus.PARTIALLY_PAID
    ) {
      throw new ConflictException({
        message:
          'Solo se puede imprimir la cuenta de una mesa con saldo por cobrar.',
        code: 'BILL_NOT_OPEN',
      });
    }

    if (lines.length === 0) {
      throw new ConflictException({
        message: 'La cuenta no tiene productos para imprimir.',
        code: 'BILL_EMPTY',
      });
    }

    const printer = this.resolvePrinter(printers, dto.printerId);
    const document = buildPreBillDocument(
      documentContext(bill.branch, bill.tableSession, now),
      {
        number: bill.number,
        lines: billLinesOf(lines),
        subtotal: num(bill.subtotalAmount),
        discount: num(bill.discountAmount),
        tip: num(bill.tipAmount),
        total: num(bill.totalAmount),
        remaining: num(bill.remainingAmount),
        tipDefaultPercent: bill.branch.settings?.tipDefaultPercent ?? 0,
      },
    );

    return this.enqueue(context, branchId, printer, recent, now, {
      kind: PrintJobKind.PRECUENTA,
      entityPrefix,
      keyBase: `${PrintJobKind.PRECUENTA}:${billId}`,
      document,
      audit: {
        action: 'BILL_PRECUENTA_PRINTED',
        entityType: 'Bill',
        entityId: billId,
      },
    });
  }

  async printPaymentReceipt(
    authUser: JwtPayload,
    branchId: string,
    billId: string,
    dto: PrintBillDocumentDto,
  ): Promise<PrintDocumentResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      BILL_PRINT_ROLES,
    );
    const now = new Date();
    const entityPrefix = `${PrintJobKind.RECEIPT}:${billId}:`;
    const [bill, lines, payments, taxDocuments, printers, recent] =
      await Promise.all([
        this.prisma.bill.findFirst({
          where: { id: billId, branchId },
          select: BILL_SELECT,
          relationLoadStrategy: 'join',
        }),
        this.prisma.billItem.findMany({
          where: {
            billId,
            bill: { branchId },
            status: BillItemStatus.OPEN,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: MAX_BILL_LINES + 1,
          select: { description: true, quantity: true, totalPrice: true },
        }),
        this.prisma.payment.findMany({
          where: {
            billId,
            bill: { branchId },
            status: PaymentStatus.PAID,
          },
          orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
          take: MAX_BILL_PAYMENTS + 1,
          select: {
            method: true,
            amount: true,
            tipAmount: true,
            paidAt: true,
          },
        }),
        this.prisma.taxDocument.findMany({
          where: {
            billId,
            branchId,
            type: {
              in: [
                TaxDocumentType.BOLETA_AFECTA,
                TaxDocumentType.BOLETA_EXENTA,
              ],
            },
            status: { not: TaxDocumentStatus.VOIDED },
          },
          orderBy: { createdAt: 'asc' },
          select: { type: true, status: true, folio: true },
        }),
        this.findPrinters(branchId, dto.printerId),
        this.findRecentJobs(branchId, PrintJobKind.RECEIPT, entityPrefix, now),
      ]);

    if (!bill) {
      throw this.billNotFound();
    }

    if (payments.length === 0) {
      throw new ConflictException({
        message: 'La cuenta todavía no tiene pagos registrados.',
        code: 'BILL_NOT_PAID',
      });
    }

    const printer = this.resolvePrinter(printers, dto.printerId);
    const subtotal = new Prisma.Decimal(bill.subtotalAmount);
    const discount = new Prisma.Decimal(bill.discountAmount);
    const document = buildPaymentReceiptDocument(
      documentContext(bill.branch, bill.tableSession, now),
      {
        number: bill.number,
        lines: billLinesOf(lines),
        subtotal: subtotal.toNumber(),
        discount: discount.toNumber(),
        tip: num(bill.tipAmount),
        total: num(bill.totalAmount),
        remaining: num(bill.remainingAmount),
        refunded: num(bill.refundedAmount),
        vatIncluded: computeVatBreakdown(
          subtotal.sub(discount),
        ).vatAmount.toNumber(),
        payments: payments.map((payment) => ({
          method: payment.method,
          amount: num(payment.amount),
          tipAmount: num(payment.tipAmount),
          paidAt: payment.paidAt,
        })),
        taxDocuments,
      },
    );

    return this.enqueue(context, branchId, printer, recent, now, {
      kind: PrintJobKind.RECEIPT,
      entityPrefix,
      keyBase: `${PrintJobKind.RECEIPT}:${billId}`,
      document,
      audit: {
        action: 'BILL_RECEIPT_PRINTED',
        entityType: 'Bill',
        entityId: billId,
      },
    });
  }

  async printRefundSlip(
    authUser: JwtPayload,
    branchId: string,
    refundId: string,
    dto: PrintBillDocumentDto,
  ): Promise<PrintDocumentResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      MANAGER_PRINT_ROLES,
    );
    const now = new Date();
    const entityPrefix = `${PrintJobKind.CREDIT_NOTE}:${refundId}:`;
    const [refund, printers, recent] = await Promise.all([
      this.prisma.refund.findFirst({
        where: { id: refundId, branchId },
        select: REFUND_SELECT,
        relationLoadStrategy: 'join',
      }),
      this.findPrinters(branchId, dto.printerId),
      this.findRecentJobs(
        branchId,
        PrintJobKind.CREDIT_NOTE,
        entityPrefix,
        now,
      ),
    ]);

    if (!refund) {
      throw new NotFoundException({
        message: 'El reembolso indicado no existe.',
        code: 'REFUND_NOT_FOUND',
      });
    }

    if (refund.status !== RefundStatus.SUCCEEDED) {
      throw new ConflictException({
        message: 'El reembolso todavía no está completado.',
        code: 'REFUND_NOT_COMPLETED',
      });
    }

    const printer = this.resolvePrinter(printers, dto.printerId);
    const document = buildRefundSlipDocument(
      documentContext(refund.branch, refund.bill.tableSession, now),
      {
        billNumber: refund.bill.number,
        items: refund.items.map((item) => ({
          name: item.nameSnapshot,
          quantity: item.quantity,
          amount: num(item.amount),
        })),
        amount: num(refund.amount),
        tipAmount: num(refund.tipAmount),
        method: refund.method,
        reasonCode: refund.reasonCode,
        reasonText: refund.reasonText,
        completedAt: refund.completedAt,
        creditNoteStatus: refund.creditNoteStatus,
        creditNote: refund.taxDocument
          ? {
              status: refund.taxDocument.status,
              folio: refund.taxDocument.folio,
              referenceFolio:
                refund.taxDocument.referenceDocument?.folio ?? null,
            }
          : null,
      },
    );

    return this.enqueue(context, branchId, printer, recent, now, {
      kind: PrintJobKind.CREDIT_NOTE,
      entityPrefix,
      keyBase: `${PrintJobKind.CREDIT_NOTE}:${refundId}`,
      document,
      audit: {
        action: 'REFUND_SLIP_PRINTED',
        entityType: 'Refund',
        entityId: refundId,
      },
    });
  }

  async printZReport(
    authUser: JwtPayload,
    branchId: string,
    dto: PrintZReportDto,
  ): Promise<PrintDocumentResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      MANAGER_PRINT_ROLES,
    );
    const now = new Date();
    const entityPrefix = `${PrintJobKind.Z_REPORT}:${branchId}:`;
    const [report, branch, staff, printers, recent] = await Promise.all([
      this.dailyZ.execute(authUser, branchId, dto.date),
      this.prisma.branch.findUnique({
        where: { id: branchId },
        select: BRANCH_SELECT,
      }),
      this.prisma.staffUser.findUnique({
        where: { id: context.staffUserId },
        select: STAFF_NAME_SELECT,
      }),
      this.findPrinters(branchId, dto.printerId),
      this.findRecentJobs(branchId, PrintJobKind.Z_REPORT, entityPrefix, now),
    ]);

    if (!branch) {
      throw new NotFoundException({
        code: 'BRANCH_NOT_FOUND',
        message: 'La sucursal indicada no existe.',
      });
    }

    const printer = this.resolvePrinter(printers, dto.printerId);
    const printedBy = staff
      ? sanitizeText(`${staff.firstName} ${staff.lastName}`)
      : '';
    const document = buildZReportDocument(
      {
        ...documentContext(branch, null, now),
        staffLabel: '',
        customerLabel: null,
      },
      this.zInput(report, printedBy),
    );

    return this.enqueue(context, branchId, printer, recent, now, {
      kind: PrintJobKind.Z_REPORT,
      entityPrefix,
      keyBase: `${PrintJobKind.Z_REPORT}:${branchId}:${report.date}:${context.staffUserId}`,
      document,
      audit: {
        action: 'Z_REPORT_PRINTED',
        entityType: 'Branch',
        entityId: branchId,
        after: { date: report.date },
      },
    });
  }

  private zInput(report: DailyZResponse, printedBy: string) {
    return {
      date: report.date,
      businessDayStartHour: report.businessDayStartHour,
      cashierScoped: report.cashierScoped,
      printedBy,
      sales: report.sales,
      refunds: report.refunds,
      afterRefunds: report.afterRefunds,
      byMethod: report.byMethod,
      byCategory: report.byCategory,
      byItem: report.byItem,
      cashClosing: report.cashClosing,
    };
  }

  private findPrinters(
    branchId: string,
    printerId: string | undefined,
  ): Promise<PrinterCandidate[]> {
    return this.prisma.printer.findMany({
      where: {
        branchId,
        OR: [
          { active: true, printReceipts: true },
          ...(printerId ? [{ id: printerId }] : []),
        ],
      },
      select: {
        id: true,
        name: true,
        status: true,
        transport: true,
        active: true,
        printReceipts: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  private findRecentJobs(
    branchId: string,
    kind: PrintJobKind,
    entityPrefix: string,
    now: Date,
  ): Promise<RecentJob[]> {
    return this.prisma.printJob.findMany({
      where: {
        branchId,
        kind,
        createdAt: { gte: new Date(now.getTime() - DEDUP_WINDOW_MS) },
        idempotencyKey: { startsWith: entityPrefix },
      },
      select: { id: true, printerId: true, idempotencyKey: true },
      take: RECENT_JOBS_LIMIT,
    });
  }

  private resolvePrinter(
    candidates: PrinterCandidate[],
    printerId: string | undefined,
  ): PrinterCandidate {
    const eligible = candidates.filter(
      (printer) => printer.active && printer.printReceipts,
    );

    if (printerId) {
      const found = candidates.find((printer) => printer.id === printerId);

      if (!found) {
        throw new NotFoundException({
          message: 'La impresora indicada no existe.',
          code: 'PRINTER_NOT_FOUND',
        });
      }

      if (!found.active || !found.printReceipts) {
        throw new ConflictException({
          message:
            'La impresora indicada no está habilitada para imprimir cuentas y comprobantes.',
          code: 'PRINTER_NOT_FOR_RECEIPTS',
        });
      }

      this.printers.assertTcpAllowed(found.transport);

      return found;
    }

    if (eligible.length === 0) {
      throw new ConflictException({
        message:
          'No hay una impresora marcada para imprimir cuentas y comprobantes.',
        code: 'NO_RECEIPT_PRINTER',
      });
    }

    if (eligible.length > 1) {
      throw new ConflictException({
        message: 'Elige la impresora en la que quieres imprimir.',
        code: 'RECEIPT_PRINTER_REQUIRED',
        printers: eligible.map(({ id, name }) => ({ id, name })),
      });
    }

    this.printers.assertTcpAllowed(eligible[0].transport);

    return eligible[0];
  }

  private async enqueue(
    context: BranchAccessContext,
    branchId: string,
    printer: PrinterCandidate,
    recent: RecentJob[],
    now: Date,
    spec: EnqueueSpec,
  ): Promise<PrintDocumentResponse> {
    const prefix = `${spec.keyBase}:P:${printer.id}:`;
    const respond = (jobId: string, deduplicated: boolean) => ({
      jobId,
      printerId: printer.id,
      printerName: printer.name,
      printerStatus: printer.status,
      displayNumber: spec.document.header.number,
      deduplicated,
    });
    const existing = recent.find(
      (job) =>
        job.printerId === printer.id && job.idempotencyKey.startsWith(prefix),
    );

    if (existing) {
      return respond(existing.id, true);
    }

    const idempotencyKey = `${prefix}${Math.floor(now.getTime() / DEDUP_WINDOW_MS)}`;
    const jobId = randomUUID();
    const created = await this.prisma.printJob.createMany({
      data: [
        {
          id: jobId,
          branchId,
          printerId: printer.id,
          kind: spec.kind,
          idempotencyKey,
          document: spec.document,
        },
      ],
      skipDuplicates: true,
    });

    if (created.count === 0) {
      const winner = await this.prisma.printJob.findUnique({
        where: { idempotencyKey },
        select: { id: true },
      });

      if (!winner) {
        throw new ConflictException(
          'No se pudo encolar la impresión. Intenta de nuevo.',
        );
      }

      return respond(winner.id, true);
    }

    await this.recordAudit(context, branchId, printer.id, jobId, spec);
    this.afterEnqueue(branchId, jobId);

    return respond(jobId, false);
  }

  private async recordAudit(
    context: BranchAccessContext,
    branchId: string,
    printerId: string,
    jobId: string,
    spec: EnqueueSpec,
  ): Promise<void> {
    try {
      await this.audit.record(null, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: highestRole(context.roles),
        action: spec.audit.action,
        entityType: spec.audit.entityType,
        entityId: spec.audit.entityId,
        after: { ...spec.audit.after, jobId, printerId },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar la auditoría de la impresión ${jobId}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }

  private afterEnqueue(branchId: string, jobId: string): void {
    try {
      this.wake.notifyBranch(branchId);
    } catch (error) {
      this.logger.warn(
        `No se pudo avisar a los dispositivos de la impresión ${jobId}: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }

  private billNotFound(): NotFoundException {
    return new NotFoundException({
      message: 'La cuenta indicada no existe.',
      code: 'BILL_NOT_FOUND',
    });
  }
}
