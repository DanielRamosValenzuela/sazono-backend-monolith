import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  BillItemStatus,
  BillSplitMode,
  BillSplitParticipantStatus,
  BillSplitStatus,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../../common/audit/audit.service';
import { VALIDATION_FAILED_CODE } from '../../../common/http/validation-exception.factory';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { lockAndReadBill } from '../../billing/application/lock-bill';
import { findActiveQrSession } from '../../floor/application/find-active-qr-session';
import {
  BILL_SPLIT_SOURCE_DINER,
  type DinerSplitMode,
} from '../domain/bill-split-source';
import type {
  CreateDinerBillSplitDto,
  DinerBillSplitResponseDto,
} from '../presentation/http/dto/diner-split.dto';
import type { RequestMeta } from '../presentation/http/request-meta';
import {
  DINER_SPLIT_MAX_PER_BILL,
  DINER_SPLIT_MIN_SHARE,
  allocateEqualShares,
  lineAvailability,
  priceLineSelection,
  type SplitLineAmounts,
} from './bill-split-allocation';
import {
  DINER_BILL_SPLIT_SELECT,
  SPLITTABLE_BILL_STATUSES,
  mapDinerBillSplit,
  type DinerBillSplitRecord,
} from './diner-bill-split-mapper';
import { qrBillNotFound } from './qr-bill-not-found';
import {
  ACTIVE_SPLIT_STATUSES,
  assertNoSplitPaymentInProgress,
  cancelUnpaidSplitShares,
} from './reconcile-bill-split';

type PlannedItem = {
  billItemId: string;
  quantity: number;
  amount: Prisma.Decimal;
};
type PlannedPart = { amount: Prisma.Decimal; items: PlannedItem[] };

type SplitContext = {
  billId: string;
  branchId: string;
  restaurantId: string;
};

const SPLIT_MODE_BY_DINER_MODE: Record<DinerSplitMode, BillSplitMode> = {
  EQUAL: BillSplitMode.BY_AMOUNT,
  ITEMS: BillSplitMode.BY_ITEM,
};

@Injectable()
export class CreateDinerBillSplitService {
  private readonly logger = new Logger(CreateDinerBillSplitService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    qrToken: string,
    dto: CreateDinerBillSplitDto,
    idempotencyKey: string | undefined,
    requestMeta: RequestMeta,
  ): Promise<DinerBillSplitResponseDto> {
    assertBodyShape(dto);

    const session = await findActiveQrSession(this.prisma, qrToken, {
      branchId: true,
      branch: {
        select: {
          restaurantId: true,
          settings: { select: { splitBillEnabled: true } },
        },
      },
      bill: { select: { id: true } },
    });

    if (!session?.bill) {
      throw qrBillNotFound();
    }

    if (session.branch.settings?.splitBillEnabled !== true) {
      throw new ConflictException({
        message: 'Esta sucursal no tiene habilitada la división de cuenta.',
        code: 'SPLIT_BILL_DISABLED',
      });
    }

    const context: SplitContext = {
      billId: session.bill.id,
      branchId: session.branchId,
      restaurantId: session.branch.restaurantId,
    };

    try {
      const result = await this.prisma.$transaction((tx) =>
        this.createInTransaction(tx, context, dto, idempotencyKey, requestMeta),
      );

      if (!result.replayed) {
        this.logger.log(
          `Division del comensal creada billId=${context.billId} modo=${dto.mode} partes=${result.response.participants.length}`,
        );
      }

      return result.response;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return this.recoverFromUniqueViolation(context, dto, idempotencyKey);
      }

      throw error;
    }
  }

  private async createInTransaction(
    tx: Prisma.TransactionClient,
    context: SplitContext,
    dto: CreateDinerBillSplitDto,
    idempotencyKey: string | undefined,
    requestMeta: RequestMeta,
  ): Promise<{ response: DinerBillSplitResponseDto; replayed: boolean }> {
    const lockedBill = await lockAndReadBill(tx, context.billId);
    const splits = await tx.billSplit.findMany({
      where: { billId: context.billId },
      select: {
        id: true,
        status: true,
        createdBySource: true,
        idempotencyKey: true,
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    if (idempotencyKey) {
      const previous = splits.find(
        (split) => split.idempotencyKey === idempotencyKey,
      );

      if (previous) {
        const existing = await tx.billSplit.findUniqueOrThrow({
          where: { id: previous.id },
          select: DINER_BILL_SPLIT_SELECT,
        });

        if (!matchesRequest(existing, dto)) {
          throw idempotencyKeyReused();
        }

        return {
          response: mapDinerBillSplit(existing, lockedBill.remainingAmount),
          replayed: true,
        };
      }
    }

    if (!SPLITTABLE_BILL_STATUSES.includes(lockedBill.status)) {
      throw new ConflictException({
        message: 'La cuenta ya no admite división en su estado actual.',
        code: 'BILL_NOT_SPLITTABLE',
      });
    }

    if (lockedBill.remainingAmount.lte(0)) {
      throw new BadRequestException({
        message: 'La cuenta no tiene saldo pendiente para dividir.',
        code: 'SPLIT_NO_BALANCE',
      });
    }

    const dinerCount = splits.filter(
      (split) => split.createdBySource === BILL_SPLIT_SOURCE_DINER,
    ).length;

    if (dinerCount >= DINER_SPLIT_MAX_PER_BILL) {
      throw new ConflictException({
        message:
          'Se alcanzó el máximo de divisiones para esta cuenta. Pídele al personal que divida la cuenta.',
        code: 'DINER_SPLIT_LIMIT_REACHED',
        maxPerBill: DINER_SPLIT_MAX_PER_BILL,
      });
    }

    const active = splits.find((split) =>
      ACTIVE_SPLIT_STATUSES.includes(split.status),
    );
    let replacedSplitId: string | null = null;

    if (active) {
      const fromDiner = active.createdBySource === BILL_SPLIT_SOURCE_DINER;

      if (dto.replaceActive !== true) {
        throw activeSplitConflict(fromDiner);
      }

      if (!fromDiner) {
        throw new ConflictException({
          message:
            'La división activa la creó el personal. Solo el personal puede cambiarla.',
          code: 'SPLIT_REPLACE_NOT_ALLOWED',
        });
      }

      const participants = await tx.billSplitParticipant.findMany({
        where: { billSplitId: active.id },
        select: { id: true },
      });

      await assertNoSplitPaymentInProgress(
        tx,
        participants.map((participant) => participant.id),
      );
      await cancelUnpaidSplitShares(tx, active.id);
      replacedSplitId = active.id;
    }

    const parts =
      dto.mode === 'EQUAL'
        ? planEqualParts(lockedBill.remainingAmount, dto.people as number)
        : await this.planItemParts(
            tx,
            context.billId,
            lockedBill.remainingAmount,
            dto.items ?? [],
          );
    const baseTime = Date.now();
    const created = await tx.billSplit.create({
      data: {
        billId: context.billId,
        splitMode: SPLIT_MODE_BY_DINER_MODE[dto.mode],
        status: BillSplitStatus.OPEN,
        createdBySource: BILL_SPLIT_SOURCE_DINER,
        idempotencyKey: idempotencyKey ?? null,
        participants: {
          create: parts.map((part, index) => ({
            createdAt: new Date(baseTime + index),
            participantToken: randomUUID(),
            displayName: null,
            allocatedAmount: part.amount,
            ...(part.items.length > 0 ? { items: { create: part.items } } : {}),
          })),
        },
      },
      select: DINER_BILL_SPLIT_SELECT,
    });

    if (replacedSplitId) {
      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: context.branchId,
        actorStaffUserId: null,
        actorRole: null,
        action: 'BILL_SPLIT_REPLACED_BY_DINER',
        entityType: 'BillSplit',
        entityId: created.id,
        after: {
          billId: context.billId,
          previousSplitId: replacedSplitId,
          splitId: created.id,
          origin: BILL_SPLIT_SOURCE_DINER,
        },
        ip: requestMeta.ip,
        userAgent: requestMeta.userAgent,
      });
    }

    await this.auditService.record(tx, {
      restaurantId: context.restaurantId,
      branchId: context.branchId,
      actorStaffUserId: null,
      actorRole: null,
      action: 'BILL_SPLIT_CREATED_BY_DINER',
      entityType: 'BillSplit',
      entityId: created.id,
      after: {
        billId: context.billId,
        mode: dto.mode,
        participantCount: parts.length,
        amounts: parts.map((part) => part.amount.toString()),
        ...(dto.mode === 'ITEMS'
          ? {
              items: (dto.items ?? []).map((item) => ({
                billItemId: item.billItemId,
                quantity: item.quantity,
              })),
            }
          : {}),
        origin: BILL_SPLIT_SOURCE_DINER,
      },
      ip: requestMeta.ip,
      userAgent: requestMeta.userAgent,
    });

    return {
      response: mapDinerBillSplit(created, lockedBill.remainingAmount),
      replayed: false,
    };
  }

  private async planItemParts(
    tx: Prisma.TransactionClient,
    billId: string,
    remaining: Prisma.Decimal,
    requested: Array<{ billItemId: string; quantity: number }>,
  ): Promise<PlannedPart[]> {
    const lines = await tx.billItem.findMany({
      where: {
        billId,
        id: { in: requested.map((item) => item.billItemId) },
        status: BillItemStatus.OPEN,
        refundedQuantity: 0,
      },
      relationLoadStrategy: 'join',
      select: {
        id: true,
        quantity: true,
        totalPrice: true,
        discountAmount: true,
        splitClaims: {
          where: {
            participant: {
              status: { not: BillSplitParticipantStatus.CANCELLED },
            },
          },
          select: { quantity: true, amount: true },
        },
      },
    });
    const lineById = new Map(lines.map((line) => [line.id, line]));
    const chosen: PlannedItem[] = [];

    for (const item of requested) {
      const line = lineById.get(item.billItemId);
      const amounts: SplitLineAmounts | null = line
        ? {
            quantity: line.quantity,
            totalPrice: line.totalPrice,
            discountAmount: line.discountAmount,
            reservedQuantity: line.splitClaims.reduce(
              (total, claim) => total + claim.quantity,
              0,
            ),
            reservedAmount: line.splitClaims.reduce(
              (total, claim) => total.add(claim.amount),
              new Prisma.Decimal(0),
            ),
          }
        : null;
      const availability = amounts
        ? lineAvailability(amounts)
        : { availableQuantity: 0, availableAmount: new Prisma.Decimal(0) };
      const availableQuantity = availability.availableAmount.gt(0)
        ? availability.availableQuantity
        : 0;

      if (!amounts || item.quantity > availableQuantity) {
        throw new ConflictException({
          message: 'Uno de los productos elegidos ya no está disponible.',
          code: 'SPLIT_ITEM_UNAVAILABLE',
          billItemId: item.billItemId,
          availableQuantity,
        });
      }

      chosen.push({
        billItemId: item.billItemId,
        quantity: item.quantity,
        amount: priceLineSelection(amounts, item.quantity),
      });
    }

    const chosenTotal = chosen.reduce(
      (total, item) => total.add(item.amount),
      new Prisma.Decimal(0),
    );

    if (chosenTotal.gt(remaining)) {
      throw new ConflictException({
        message: 'Lo que elegiste supera el saldo de la cuenta.',
        code: 'SPLIT_SELECTION_EXCEEDS_BALANCE',
        remainingAmount: remaining.toString(),
      });
    }

    if (chosenTotal.lt(DINER_SPLIT_MIN_SHARE)) {
      throw shareTooSmall();
    }

    const rest = remaining.sub(chosenTotal);

    if (rest.gt(0) && rest.lt(DINER_SPLIT_MIN_SHARE)) {
      throw new BadRequestException({
        message: `Lo que quedaría para el resto es menos de ${DINER_SPLIT_MIN_SHARE} pesos. Incluye esos productos o paga toda la cuenta.`,
        code: 'SPLIT_REST_TOO_SMALL',
        minShare: DINER_SPLIT_MIN_SHARE,
      });
    }

    return rest.gt(0)
      ? [
          { amount: chosenTotal, items: chosen },
          { amount: rest, items: [] },
        ]
      : [{ amount: chosenTotal, items: chosen }];
  }

  private async recoverFromUniqueViolation(
    context: SplitContext,
    dto: CreateDinerBillSplitDto,
    idempotencyKey: string | undefined,
  ): Promise<DinerBillSplitResponseDto> {
    if (idempotencyKey) {
      const existing = await this.prisma.billSplit.findUnique({
        where: {
          billId_idempotencyKey: { billId: context.billId, idempotencyKey },
        },
        select: DINER_BILL_SPLIT_SELECT,
      });

      if (existing) {
        if (!matchesRequest(existing, dto)) {
          throw idempotencyKeyReused();
        }

        const bill = await this.prisma.bill.findUniqueOrThrow({
          where: { id: context.billId },
          select: { remainingAmount: true },
        });

        return mapDinerBillSplit(existing, bill.remainingAmount);
      }
    }

    const active = await this.prisma.billSplit.findFirst({
      where: {
        billId: context.billId,
        status: { in: ACTIVE_SPLIT_STATUSES },
      },
      select: { createdBySource: true },
    });

    throw activeSplitConflict(
      active?.createdBySource === BILL_SPLIT_SOURCE_DINER,
    );
  }
}

function planEqualParts(
  remaining: Prisma.Decimal,
  people: number,
): PlannedPart[] {
  const shares = allocateEqualShares(remaining, people);

  if (shares.some((share) => share.lt(DINER_SPLIT_MIN_SHARE))) {
    throw shareTooSmall();
  }

  return shares.map((amount) => ({ amount, items: [] }));
}

function matchesRequest(
  existing: DinerBillSplitRecord,
  dto: CreateDinerBillSplitDto,
): boolean {
  if (existing.splitMode !== SPLIT_MODE_BY_DINER_MODE[dto.mode]) {
    return false;
  }

  if (dto.mode === 'EQUAL') {
    return existing.participants.length === dto.people;
  }

  const stored = new Map(
    (existing.participants[0]?.items ?? []).map((item) => [
      item.billItemId,
      item.quantity,
    ]),
  );
  const requested = dto.items ?? [];

  return (
    stored.size === requested.length &&
    requested.every((item) => stored.get(item.billItemId) === item.quantity)
  );
}

function assertBodyShape(dto: CreateDinerBillSplitDto): void {
  if (dto.mode === 'EQUAL' && dto.items !== undefined) {
    throw invalidField('items', 'no aplica cuando mode es EQUAL');
  }

  if (dto.mode === 'ITEMS' && dto.people !== undefined) {
    throw invalidField('people', 'no aplica cuando mode es ITEMS');
  }

  if (dto.mode === 'ITEMS') {
    const ids = (dto.items ?? []).map((item) => item.billItemId);

    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException({
        message: 'Un producto está repetido en la selección.',
        code: 'SPLIT_ITEMS_INVALID',
      });
    }
  }
}

function invalidField(field: string, reason: string): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: VALIDATION_FAILED_CODE,
    error: 'Bad Request',
    message: [`${field}: ${reason}`],
    fields: [{ field, constraints: ['notApplicable'] }],
  });
}

function shareTooSmall(): BadRequestException {
  return new BadRequestException({
    message: `Cada parte debe ser de al menos ${DINER_SPLIT_MIN_SHARE} pesos.`,
    code: 'SPLIT_SHARE_TOO_SMALL',
    minShare: DINER_SPLIT_MIN_SHARE,
  });
}

function activeSplitConflict(canReplace: boolean): ConflictException {
  return new ConflictException({
    message: 'La cuenta ya tiene una división activa.',
    code: 'SPLIT_ALREADY_ACTIVE',
    canReplace,
  });
}

function idempotencyKeyReused(): ConflictException {
  return new ConflictException({
    message:
      'La clave de reintento ya se usó con otra división. Vuelve a intentarlo.',
    code: 'SPLIT_IDEMPOTENCY_KEY_REUSED',
  });
}
