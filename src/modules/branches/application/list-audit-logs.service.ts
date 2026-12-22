import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { isUUID } from 'class-validator';
import { auditActorKind } from '../../../common/audit/audit.service';
import { redactAuditPayload } from '../../../common/audit/audit-redaction';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  addDaysToDateKey,
  DEFAULT_RESTAURANT_TIMEZONE,
  isDateKey,
  zonedStartOfDay,
} from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  AuditLogBillResponseDto,
  AuditSource,
  ListAuditLogsQueryDto,
  ListAuditLogsResponseDto,
} from '../presentation/http/dto/audit-logs.dto';

const DEFAULT_LIMIT = 50;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const SUPPORT_SESSION_ACTION_PREFIX = 'SUPPORT_SESSION_';
const PLATFORM_STAFF_PASSWORD_RESET_ACTION = 'PLATFORM_STAFF_PASSWORD_RESET';

type CursorPosition = { createdAt: Date; id: string };

function encodeCursor(entry: CursorPosition): string {
  return Buffer.from(`${entry.createdAt.toISOString()}|${entry.id}`).toString(
    'base64url',
  );
}

function decodeCursor(cursor: string): CursorPosition {
  const [createdAtRaw, id] = Buffer.from(cursor, 'base64url')
    .toString('utf8')
    .split('|');
  const createdAt = new Date(createdAtRaw ?? '');

  if (Number.isNaN(createdAt.getTime()) || !id || !isUUID(id)) {
    throw new BadRequestException({
      message: 'El cursor indicado no es válido.',
      code: 'AUDIT_CURSOR_INVALID',
    });
  }

  return { createdAt, id };
}

function invalidDate(): BadRequestException {
  return new BadRequestException({
    message: 'La fecha indicada no es válida.',
    code: 'AUDIT_DATE_INVALID',
  });
}

function sourceClause(source: AuditSource): Prisma.AuditLogWhereInput {
  if (source === 'STAFF') {
    return { actorStaffUserId: { not: null } };
  }

  if (source === 'PLATFORM') {
    return { actorPlatformAdminId: { not: null } };
  }

  return { actorStaffUserId: null, actorPlatformAdminId: null };
}

function billIdOf(value: Prisma.JsonValue | null): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const billId = value.billId;

  return typeof billId === 'string' && isUUID(billId) ? billId : null;
}

function billIdsOf(row: {
  entityType: string;
  entityId: string;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
}): string[] {
  const ids = [billIdOf(row.before), billIdOf(row.after)];

  if (row.entityType === 'Bill' && isUUID(row.entityId)) {
    ids.push(row.entityId);
  }

  return ids.filter((id): id is string => id !== null);
}

function isOperatorDisclosedRow(row: { action: string }): boolean {
  return (
    row.action.startsWith(SUPPORT_SESSION_ACTION_PREFIX) ||
    row.action === PLATFORM_STAFF_PASSWORD_RESET_ACTION
  );
}

const INTERNAL_AUDIT_KEYS = ['notes', 'platformFeeReason'];

function omitInternalNotes(
  value: Prisma.JsonValue | undefined,
): Prisma.JsonValue | null {
  if (value === undefined) {
    return null;
  }

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !INTERNAL_AUDIT_KEYS.includes(key)),
  );
}

@Injectable()
export class ListAuditLogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly branchTimezone: BranchTimezoneService,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    query: ListAuditLogsQueryDto,
  ): Promise<ListAuditLogsResponseDto> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      [Role.ADMIN],
    );
    const staffContext =
      await this.branchAccessService.getStaffContext(authUser);
    const limit = query.limit ?? DEFAULT_LIMIT;
    const { from, to } = await this.resolveRange(branchId, query);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

    const and: Prisma.AuditLogWhereInput[] = [
      {
        OR: [
          { branchId },
          staffContext.isRestaurantOwner
            ? { branchId: null }
            : { branchId: null, actorStaffUserId: context.staffUserId },
        ],
      },
    ];

    if (query.source) {
      and.push(sourceClause(query.source));
    }

    if (cursor) {
      and.push({
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      });
    }

    const rows = await this.prisma.auditLog.findMany({
      where: {
        restaurantId: context.restaurantId,
        AND: and,
        ...(from || to ? { createdAt: { gte: from, lte: to } } : {}),
        ...(query.action ? { action: query.action } : {}),
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.actorStaffUserId
          ? { actorStaffUserId: query.actorStaffUserId }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const page = rows.slice(0, limit);
    const actorIds = [
      ...new Set(
        page.flatMap((row) =>
          row.actorStaffUserId ? [row.actorStaffUserId] : [],
        ),
      ),
    ];
    const operatorIds = [
      ...new Set(
        page.flatMap((row) =>
          isOperatorDisclosedRow(row) && row.actorPlatformAdminId
            ? [row.actorPlatformAdminId]
            : [],
        ),
      ),
    ];
    const billIds = [...new Set(page.flatMap((row) => billIdsOf(row)))];
    const [actors, bills, operators] = await Promise.all([
      actorIds.length
        ? this.prisma.staffUser.findMany({
            where: { id: { in: actorIds }, restaurantId: context.restaurantId },
            select: { id: true, firstName: true, lastName: true },
          })
        : [],
      billIds.length
        ? this.prisma.bill.findMany({
            where: { id: { in: billIds }, branchId },
            select: {
              id: true,
              number: true,
              tableSession: {
                select: {
                  isCounter: true,
                  ticketNumber: true,
                  table: { select: { name: true } },
                },
              },
            },
            relationLoadStrategy: 'join',
          })
        : [],
      operatorIds.length
        ? this.prisma.platformAdmin.findMany({
            where: { id: { in: operatorIds } },
            select: { id: true, firstName: true },
          })
        : [],
    ]);
    const operatorNames = new Map(
      operators.map((operator) => [operator.id, operator.firstName]),
    );
    const actorNames = new Map(
      actors.map((actor) => [
        actor.id,
        `${actor.firstName} ${actor.lastName}`.trim(),
      ]),
    );
    const billLabels = new Map<string, AuditLogBillResponseDto>(
      bills.map((bill) => [
        bill.id,
        {
          number: bill.number,
          tableName: bill.tableSession.isCounter
            ? null
            : (bill.tableSession.table?.name ?? null),
          isCounter: bill.tableSession.isCounter,
          ticketNumber: bill.tableSession.ticketNumber,
        },
      ]),
    );

    return {
      items: page.map((row) => {
        const actorKind = auditActorKind(row);
        const isStaff = actorKind === 'STAFF';
        const isPlatform = actorKind === 'PLATFORM';
        const before = redactAuditPayload(row.before);
        const after = redactAuditPayload(row.after);
        const reason = redactAuditPayload(row.reason);
        const billId = billIdsOf(row).find((id) => billLabels.has(id));
        const isDisclosed = isPlatform && isOperatorDisclosedRow(row);

        return {
          auditLogId: row.id,
          createdAt: row.createdAt.toISOString(),
          action: row.action,
          entityType: row.entityType,
          entityId: row.entityId,
          actorStaffUserId: isStaff ? row.actorStaffUserId : null,
          actorName:
            isStaff && row.actorStaffUserId
              ? (actorNames.get(row.actorStaffUserId) ?? null)
              : isDisclosed && row.actorPlatformAdminId
                ? (operatorNames.get(row.actorPlatformAdminId) ?? null)
                : null,
          actorRole: isStaff ? row.actorRole : null,
          actorKind,
          reason:
            (!isPlatform || isDisclosed) && typeof reason === 'string'
              ? reason
              : null,
          before: isPlatform ? omitInternalNotes(before) : (before ?? null),
          after: isPlatform ? omitInternalNotes(after) : (after ?? null),
          bill: billId ? (billLabels.get(billId) ?? null) : null,
        };
      }),
      nextCursor:
        rows.length > limit ? encodeCursor(page[page.length - 1]) : null,
    };
  }

  private async resolveRange(
    branchId: string,
    query: Pick<ListAuditLogsQueryDto, 'from' | 'to'>,
  ): Promise<{ from?: Date; to?: Date }> {
    const isDateOnly = (value: string | undefined) =>
      value !== undefined && DATE_ONLY_PATTERN.test(value);
    const timeZone =
      isDateOnly(query.from) || isDateOnly(query.to)
        ? ((await this.branchTimezone.find(branchId)) ??
          DEFAULT_RESTAURANT_TIMEZONE)
        : DEFAULT_RESTAURANT_TIMEZONE;
    const bound = (
      value: string | undefined,
      edge: 'start' | 'end',
    ): Date | undefined => {
      if (value === undefined) {
        return undefined;
      }

      if (!DATE_ONLY_PATTERN.test(value)) {
        return new Date(value);
      }

      if (!isDateKey(value)) {
        throw invalidDate();
      }

      return edge === 'start'
        ? zonedStartOfDay(value, timeZone)
        : new Date(
            zonedStartOfDay(addDaysToDateKey(value, 1), timeZone).getTime() - 1,
          );
    };
    const from = bound(query.from, 'start');
    const to = bound(query.to, 'end');

    if (
      (from && Number.isNaN(from.getTime())) ||
      (to && Number.isNaN(to.getTime()))
    ) {
      throw invalidDate();
    }

    if (from && to && from.getTime() > to.getTime()) {
      throw new BadRequestException({
        message: 'La fecha inicial no puede ser posterior a la final.',
        code: 'AUDIT_RANGE_INVALID',
      });
    }

    return { from, to };
  }
}
