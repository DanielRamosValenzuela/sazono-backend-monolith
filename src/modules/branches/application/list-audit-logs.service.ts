import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { isUUID } from 'class-validator';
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
  ListAuditLogsQueryDto,
  ListAuditLogsResponseDto,
} from '../presentation/http/dto/audit-logs.dto';

const DEFAULT_LIMIT = 50;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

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
    throw new BadRequestException('El cursor indicado no es válido.');
  }

  return { createdAt, id };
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
    const limit = query.limit ?? DEFAULT_LIMIT;
    const { from, to } = await this.resolveRange(branchId, query);
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;

    const and: Prisma.AuditLogWhereInput[] = [
      { OR: [{ branchId }, { branchId: null }] },
    ];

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
    const actors = actorIds.length
      ? await this.prisma.staffUser.findMany({
          where: { id: { in: actorIds }, restaurantId: context.restaurantId },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const actorNames = new Map(
      actors.map((actor) => [
        actor.id,
        `${actor.firstName} ${actor.lastName}`.trim(),
      ]),
    );

    return {
      items: page.map((row) => ({
        auditLogId: row.id,
        createdAt: row.createdAt.toISOString(),
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        actorStaffUserId: row.actorStaffUserId,
        actorName: row.actorStaffUserId
          ? (actorNames.get(row.actorStaffUserId) ?? null)
          : null,
        actorRole: row.actorRole,
        reason: row.reason,
        before: row.before,
        after: row.after,
      })),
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

    if (!isDateOnly(query.from) && !isDateOnly(query.to)) {
      return {
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      };
    }

    const timeZone =
      (await this.branchTimezone.find(branchId)) ?? DEFAULT_RESTAURANT_TIMEZONE;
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
        throw new BadRequestException('La fecha indicada no es válida.');
      }

      return edge === 'start'
        ? zonedStartOfDay(value, timeZone)
        : new Date(
            zonedStartOfDay(addDaysToDateKey(value, 1), timeZone).getTime() - 1,
          );
    };

    return { from: bound(query.from, 'start'), to: bound(query.to, 'end') };
  }
}
