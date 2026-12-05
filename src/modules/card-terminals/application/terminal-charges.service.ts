import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  Prisma,
  Role,
  TerminalChargeStatus,
} from '@prisma/client';
import {
  ApprovalPinService,
  type ApprovalRequestMeta,
} from '../../../common/approval/approval-pin.service';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockBill } from '../../billing/application/lock-bill';
import { assertTipWithinLimit } from '../../payments/application/assert-tip-within-limit';
import { PAYMENT_DUPLICATE_WINDOW_MS } from '../../payments/application/reserve-payment-attempt';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  ACTIVE_CHARGE_STATUSES,
  isCancellableCharge,
} from '../domain/terminal-charge-state';
import { cardTerminalActivity } from '../domain/card-terminal-activity';
import { CardTerminalRegistry } from '../infrastructure/card-terminal-registry.service';
import type {
  CreateTerminalChargeDto,
  ResolveTerminalChargeDto,
} from '../presentation/http/dto/card-terminals.dto';
import {
  AdvanceTerminalChargeService,
  providerNameFor,
  TERMINAL_INCLUDE,
  toTerminalRequest,
  type ChargeWithTerminal,
} from './advance-terminal-charge.service';
import { CardTerminalsConfigService } from './card-terminals-config.service';
import { TERMINAL_USE_ROLES } from './card-terminals.service';
import { TerminalNotDeliveredError } from './ports/card-terminal.port';
import {
  mapTerminalCharge,
  type TerminalChargeResponse,
} from './terminal-charge-mapper';

const STAFF_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];
const PAYABLE: BillStatus[] = [BillStatus.OPEN, BillStatus.PARTIALLY_PAID];
const LIST_LIMIT = 50;

function beforeCursor(filters: {
  before?: string;
  beforeId?: string;
}): Prisma.TerminalChargeWhereInput {
  const before = new Date(filters.before ?? 0);

  if (!filters.beforeId) {
    return { createdAt: { lt: before } };
  }

  return {
    OR: [
      { createdAt: { lt: before } },
      { createdAt: before, id: { lt: filters.beforeId } },
    ],
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class TerminalChargesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly audit: AuditService,
    private readonly registry: CardTerminalRegistry,
    private readonly advance: AdvanceTerminalChargeService,
    private readonly config: CardTerminalsConfigService,
    private readonly approvalPinService: ApprovalPinService,
  ) {}

  private async assertBillStillChargeable(
    tx: Prisma.TransactionClient,
    billId: string,
    amount: Prisma.Decimal,
  ): Promise<void> {
    const bill = await tx.bill.findUnique({
      where: { id: billId },
      select: { status: true, remainingAmount: true },
    });

    if (!bill || !PAYABLE.includes(bill.status)) {
      throw new ConflictException(
        'La cuenta indicada no admite pagos en su estado actual.',
      );
    }

    if (amount.gt(bill.remainingAmount)) {
      throw new ConflictException({
        message: 'El monto a cobrar supera el saldo pendiente de la cuenta.',
        code: 'PAYMENT_EXCEEDS_REMAINING',
        remainingAmount: bill.remainingAmount.toString(),
      });
    }

    const inFlight = await tx.paymentAttempt.findFirst({
      where: {
        billId,
        status: PaymentAttemptStatus.PENDING,
        providerReference: null,
        createdAt: { gte: new Date(Date.now() - PAYMENT_DUPLICATE_WINDOW_MS) },
      },
      select: { id: true },
    });

    if (inFlight) {
      throw new ConflictException({
        message:
          'Se está registrando otro pago en esta cuenta. Espera unos segundos y reintenta el cobro.',
        code: 'PAYMENT_IN_PROGRESS',
      });
    }
  }

  async create(
    authUser: JwtPayload,
    branchId: string,
    dto: CreateTerminalChargeDto,
    idempotencyKey: string,
  ): Promise<TerminalChargeResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_USE_ROLES,
    );
    const amount = new Prisma.Decimal(dto.amount);
    const tip = new Prisma.Decimal(dto.tipAmount ?? 0);

    if (amount.lte(0)) {
      throw new BadRequestException('El monto a cobrar debe ser mayor a cero.');
    }

    assertTipWithinLimit(tip, amount);

    const existing = await this.findByKey(branchId, idempotencyKey);

    if (existing) {
      this.assertSameRequest(existing, dto, amount, tip);

      return this.refresh(existing.id);
    }

    const bill = await this.prisma.bill.findFirst({
      where: { id: dto.billId, branchId },
      include: {
        branch: { select: { restaurant: { select: { currency: true } } } },
        tableSession: { select: { isCounter: true } },
      },
    });

    if (!bill) {
      throw new NotFoundException({
        code: 'BILL_NOT_FOUND',
        message: 'La cuenta indicada no existe.',
      });
    }

    if (
      !bill.tableSession.isCounter &&
      !context.roles.some((role) => STAFF_ROLES.includes(role))
    ) {
      throw new ForbiddenException(
        'Solo caja, supervisor o admin puede cobrar una cuenta de mesa.',
      );
    }

    if (!PAYABLE.includes(bill.status)) {
      throw new ConflictException(
        'La cuenta indicada no admite pagos en su estado actual.',
      );
    }

    if (amount.gt(bill.remainingAmount)) {
      throw new BadRequestException(
        'El monto a cobrar supera el saldo pendiente de la cuenta.',
      );
    }

    const terminal = await this.prisma.cardTerminal.findFirst({
      where: { id: dto.terminalId, branchId },
    });

    if (!terminal) {
      throw new NotFoundException({
        code: 'TERMINAL_NOT_FOUND',
        message: 'El terminal indicado no existe.',
      });
    }

    if (!terminal.active) {
      throw new ConflictException('El terminal indicado esta desactivado.');
    }

    this.config.assertAdapterAllowed(terminal.adapter);

    const port = this.registry.get(terminal.adapter);
    let created: { id: string };

    try {
      created = await this.prisma.$transaction(async (tx) => {
        await lockBill(tx, bill.id);
        await this.assertBillStillChargeable(tx, bill.id, amount);

        return tx.terminalCharge.create({
          data: {
            branchId,
            billId: bill.id,
            terminalId: terminal.id,
            idempotencyKey,
            amount,
            tipAmount: tip,
            currency: bill.branch.restaurant.currency,
            requestedByStaffId: context.staffUserId,
          },
          select: { id: true },
        });
      });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }

      const raced = await this.findByKey(branchId, idempotencyKey);

      if (raced) {
        this.assertSameRequest(raced, dto, amount, tip);

        return this.refresh(raced.id);
      }

      throw await this.busyError(bill.id, terminal.id);
    }

    cardTerminalActivity.emit('kick');

    const pending = await this.advance.load(created.id);

    if (!pending) {
      throw new NotFoundException('No se pudo crear el cobro.');
    }

    try {
      const started = await port.start(toTerminalRequest(pending));
      const now = new Date();

      await this.prisma.terminalCharge.updateMany({
        where: { id: pending.id, status: TerminalChargeStatus.PENDING },
        data: {
          status: TerminalChargeStatus.SENT,
          sentAt: now,
          expiresAt: new Date(now.getTime() + this.config.chargeTimeoutMs),
          providerReference: started.providerReference,
        },
      });
    } catch (error) {
      const delivered = !(error instanceof TerminalNotDeliveredError);
      const reason = (
        error instanceof Error ? error.message : 'Error desconocido'
      ).slice(0, 300);

      await this.advance.transition(
        pending.id,
        [TerminalChargeStatus.PENDING],
        delivered
          ? {
              status: TerminalChargeStatus.UNKNOWN,
              failureReason: `No se pudo confirmar el envio al terminal: ${reason}`,
            }
          : {
              status: TerminalChargeStatus.CANCELLED,
              failureReason: `No se pudo enviar el cobro al terminal: ${reason}`,
            },
      );
    }

    return this.fetch(branchId, pending.id);
  }

  async get(
    authUser: JwtPayload,
    branchId: string,
    chargeId: string,
  ): Promise<TerminalChargeResponse> {
    await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_USE_ROLES,
    );
    await this.requireCharge(branchId, chargeId);

    return this.refresh(chargeId);
  }

  async list(
    authUser: JwtPayload,
    branchId: string,
    filters: {
      billId?: string;
      activeOnly?: boolean;
      before?: string;
      beforeId?: string;
      limit?: number;
    },
  ): Promise<TerminalChargeResponse[]> {
    await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_USE_ROLES,
    );
    const charges = await this.prisma.terminalCharge.findMany({
      where: {
        branchId,
        ...(filters.billId ? { billId: filters.billId } : {}),
        ...(filters.activeOnly
          ? { status: { in: ACTIVE_CHARGE_STATUSES } }
          : {}),
        ...(filters.before ? { AND: [beforeCursor(filters)] } : {}),
      },
      include: { terminal: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filters.limit ?? LIST_LIMIT,
    });

    return charges.map(mapTerminalCharge);
  }

  async cancel(
    authUser: JwtPayload,
    branchId: string,
    chargeId: string,
  ): Promise<TerminalChargeResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_USE_ROLES,
    );
    const requested = await this.requireCharge(branchId, chargeId);

    if (
      requested.requestedByStaffId !== context.staffUserId &&
      !context.roles.some((role) => STAFF_ROLES.includes(role))
    ) {
      throw new ForbiddenException({
        message:
          'Solo caja, supervisor o admin puede cancelar un cobro que inició otra persona.',
        code: 'TERMINAL_CANCEL_FORBIDDEN',
      });
    }

    const current = await this.advance.advance(chargeId);

    if (!current || !isCancellableCharge(current.status)) {
      return this.fetch(branchId, chargeId);
    }

    const port = this.registry.get(current.terminal.adapter);
    let cancelled = false;

    try {
      cancelled = (await port.cancel(toTerminalRequest(current))).cancelled;
    } catch {
      throw new ConflictException({
        message:
          'No se pudo comunicar con el terminal para cancelar. Revisalo en el terminal antes de reintentar.',
        code: 'TERMINAL_UNREACHABLE',
      });
    }

    if (!cancelled) {
      throw new ConflictException({
        message:
          'El terminal ya tomo el cobro y no se puede cancelar desde aqui. Cancelalo en el terminal.',
        code: 'TERMINAL_CANCEL_REFUSED',
      });
    }

    const changed = await this.advance.transition(
      chargeId,
      [TerminalChargeStatus.PENDING, TerminalChargeStatus.SENT],
      {
        status: TerminalChargeStatus.CANCELLED,
        failureReason: 'Cancelado por el cajero.',
        resolvedByStaffId: context.staffUserId,
      },
    );

    if (changed) {
      await this.audit.record(null, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: context.roles[0] ?? null,
        action: 'TERMINAL_CHARGE_CANCELLED',
        entityType: 'TerminalCharge',
        entityId: chargeId,
      });
    }

    return this.fetch(branchId, chargeId);
  }

  async resolve(
    authUser: JwtPayload,
    branchId: string,
    chargeId: string,
    dto: ResolveTerminalChargeDto,
    requestMeta: ApprovalRequestMeta,
  ): Promise<TerminalChargeResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      STAFF_ROLES,
    );
    await this.requireCharge(branchId, chargeId);

    const charge = await this.advance.load(chargeId);

    if (!charge || charge.status !== TerminalChargeStatus.UNKNOWN) {
      throw new ConflictException({
        message:
          'Solo se pueden resolver a mano los cobros con resultado dudoso.',
        code: 'TERMINAL_CHARGE_NOT_UNKNOWN',
      });
    }

    const approverStaffUserId = context.roles.includes(Role.ADMIN)
      ? null
      : await this.requireApproval(
          context,
          branchId,
          chargeId,
          dto,
          requestMeta,
        );
    const note = dto.note?.trim() || null;

    if (dto.resolution === 'NOT_CHARGED') {
      await this.advance.transition(chargeId, [TerminalChargeStatus.UNKNOWN], {
        status: TerminalChargeStatus.CANCELLED,
        failureReason: 'Confirmado manualmente: no se cobro al cliente.',
        resolutionNote: note,
        manualResolution: true,
        resolvedByStaffId: context.staffUserId,
      });
    } else {
      const operation = dto.operationNumber?.trim();
      const method = dto.paymentMethod;

      if (!operation || !method) {
        throw new BadRequestException(
          'Para confirmar el cobro indica el numero de operacion del voucher y si fue credito o debito.',
        );
      }

      try {
        await this.advance.approve(
          charge,
          {
            providerReference: operation,
            authorizationCode: null,
            cardBrand: null,
            cardLast4: dto.cardLast4 ?? null,
            paymentMethod:
              method === 'DEBIT_CARD'
                ? PaymentMethod.DEBIT_CARD
                : PaymentMethod.CREDIT_CARD,
          },
          {
            from: [TerminalChargeStatus.UNKNOWN],
            manual: true,
            resolvedBy: context.staffUserId,
            note,
          },
        );
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException(
            'Ese numero de operacion ya esta registrado en otro pago.',
          );
        }

        throw error;
      }
    }

    await this.audit.record(null, {
      restaurantId: context.restaurantId,
      branchId,
      actorStaffUserId: context.staffUserId,
      actorRole: context.roles[0] ?? null,
      action: 'TERMINAL_CHARGE_RESOLVED_MANUALLY',
      entityType: 'TerminalCharge',
      entityId: chargeId,
      reason: note,
      after: {
        resolution: dto.resolution,
        provider: providerNameFor(charge.terminal.adapter),
        operationNumber: dto.operationNumber ?? null,
        approverStaffUserId,
      },
    });

    return this.fetch(branchId, chargeId);
  }

  private async requireApproval(
    context: { staffUserId: string; restaurantId: string; roles: Role[] },
    branchId: string,
    chargeId: string,
    dto: ResolveTerminalChargeDto,
    requestMeta: ApprovalRequestMeta,
  ): Promise<string> {
    if (!dto.approverStaffUserId || !dto.approverPin) {
      const approvers = await this.approvalPinService.listApprovers(
        branchId,
        context.restaurantId,
      );

      await this.audit.record(null, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: context.roles[0] ?? null,
        action: 'TERMINAL_RESOLVE_DENIED',
        entityType: 'TerminalCharge',
        entityId: chargeId,
        after: {
          code: 'TERMINAL_RESOLVE_NEEDS_APPROVAL',
          resolution: dto.resolution,
        },
        ip: requestMeta.ip,
        userAgent: requestMeta.userAgent,
      });

      throw new ForbiddenException({
        message:
          'Resolver un cobro dudoso requiere el PIN de un administrador.',
        code: 'TERMINAL_RESOLVE_NEEDS_APPROVAL',
        approvers,
      });
    }

    return this.approvalPinService.verify(
      context,
      branchId,
      dto.approverStaffUserId,
      dto.approverPin,
      requestMeta,
      {
        failureAction: 'TERMINAL_RESOLVE_APPROVAL_FAILED',
        codePrefix: 'TERMINAL_RESOLVE',
        entityContext: { chargeId },
        blockedMessage:
          'Demasiados intentos de aprobacion fallidos. Pide a un administrador que resuelva el cobro.',
      },
    );
  }

  private async refresh(chargeId: string): Promise<TerminalChargeResponse> {
    const charge = await this.advance.advance(chargeId);

    if (!charge) {
      throw new NotFoundException({
        code: 'TERMINAL_CHARGE_NOT_FOUND',
        message: 'El cobro indicado no existe.',
      });
    }

    return mapTerminalCharge(charge);
  }

  private async fetch(
    branchId: string,
    chargeId: string,
  ): Promise<TerminalChargeResponse> {
    const charge = await this.requireCharge(branchId, chargeId);

    return mapTerminalCharge(charge);
  }

  private async requireCharge(
    branchId: string,
    chargeId: string,
  ): Promise<ChargeWithTerminal> {
    const charge = await this.prisma.terminalCharge.findFirst({
      where: { id: chargeId, branchId },
      include: TERMINAL_INCLUDE,
    });

    if (!charge) {
      throw new NotFoundException({
        code: 'TERMINAL_CHARGE_NOT_FOUND',
        message: 'El cobro indicado no existe.',
      });
    }

    return charge;
  }

  private findByKey(branchId: string, idempotencyKey: string) {
    return this.prisma.terminalCharge.findUnique({
      where: { branchId_idempotencyKey: { branchId, idempotencyKey } },
    });
  }

  private assertSameRequest(
    existing: {
      billId: string;
      terminalId: string;
      amount: Prisma.Decimal;
      tipAmount: Prisma.Decimal;
    },
    dto: CreateTerminalChargeDto,
    amount: Prisma.Decimal,
    tip: Prisma.Decimal,
  ): void {
    if (
      existing.billId !== dto.billId ||
      existing.terminalId !== dto.terminalId ||
      !existing.amount.eq(amount) ||
      !existing.tipAmount.eq(tip)
    ) {
      throw new ConflictException({
        message: 'Esa clave de idempotencia ya se uso con otro cobro.',
        code: 'IDEMPOTENCY_KEY_REUSED',
      });
    }
  }

  private async busyError(
    billId: string,
    terminalId: string,
  ): Promise<ConflictException> {
    const onBill = await this.prisma.terminalCharge.findFirst({
      where: { billId, status: { in: ACTIVE_CHARGE_STATUSES } },
      select: { id: true },
    });

    if (onBill) {
      return new ConflictException({
        message: 'La cuenta ya tiene un cobro con terminal en curso.',
        code: 'BILL_HAS_ACTIVE_CHARGE',
        chargeId: onBill.id,
      });
    }

    const onTerminal = await this.prisma.terminalCharge.findFirst({
      where: { terminalId, status: { in: ACTIVE_CHARGE_STATUSES } },
      select: { id: true },
    });

    return onTerminal
      ? new ConflictException({
          message: 'El terminal tiene un cobro en curso.',
          code: 'TERMINAL_BUSY',
        })
      : new ConflictException({
          message: 'La cuenta ya tiene un cobro con terminal en curso.',
          code: 'BILL_HAS_ACTIVE_CHARGE',
        });
  }
}
