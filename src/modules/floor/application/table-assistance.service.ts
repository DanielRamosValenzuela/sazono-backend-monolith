import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Role, TableStatus } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import {
  TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT,
  TABLE_ASSISTANCE_REQUESTED_EVENT,
  TABLE_ASSISTANCE_TYPES,
  type TableAssistanceAcknowledgedEvent,
  type TableAssistanceRequestedEvent,
  type TableAssistanceType,
} from '../domain/table-assistance';
import type {
  QrAssistanceResponseDto,
  TableAssistanceRequestDto,
  TableResponseDto,
} from '../presentation/http/dto/floor.dto';

export const ASSISTANCE_TTL_MS = 20 * 60_000;
export const ASSISTANCE_COOLDOWN_MS = 30_000;

const ACKNOWLEDGE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.WAITER,
  Role.CASHIER,
];

type AssistanceEntry = {
  tableSessionId: string | null;
  requests: Partial<Record<TableAssistanceType, string>>;
};

const cacheKey = (tableId: string) => `table-assistance:${tableId}`;

const toRequests = (entry: AssistanceEntry): TableAssistanceRequestDto[] =>
  TABLE_ASSISTANCE_TYPES.flatMap((type) => {
    const requestedAt = entry.requests[type];
    return requestedAt ? [{ type, requestedAt }] : [];
  });

@Injectable()
export class TableAssistanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async request(
    qrToken: string,
    type: TableAssistanceType,
  ): Promise<QrAssistanceResponseDto> {
    const table = await this.prisma.table.findUnique({ where: { qrToken } });

    if (!table || table.isVirtual || table.status === TableStatus.DISABLED) {
      throw new NotFoundException('El QR indicado no está disponible.');
    }

    const session = await this.prisma.tableSession.findFirst({
      where: {
        tableId: table.id,
        status: { in: ACTIVE_TABLE_SESSION_STATUSES },
      },
      orderBy: { openedAt: 'desc' },
      select: { id: true, assignedStaffUserId: true },
    });
    const tableSessionId = session?.id ?? null;
    const existing = await this.cache.get<AssistanceEntry>(cacheKey(table.id));
    const current =
      existing && existing.tableSessionId === tableSessionId
        ? existing
        : { tableSessionId, requests: {} };
    const previous = current.requests[type];
    const now = Date.now();

    if (previous && now - Date.parse(previous) < ASSISTANCE_COOLDOWN_MS) {
      return { type, requestedAt: previous, alreadyRequested: true };
    }

    const requestedAt = new Date(now).toISOString();

    await this.cache.set<AssistanceEntry>(
      cacheKey(table.id),
      {
        tableSessionId,
        requests: { ...current.requests, [type]: requestedAt },
      },
      ASSISTANCE_TTL_MS,
    );

    const event: TableAssistanceRequestedEvent = {
      branchId: table.branchId,
      tableId: table.id,
      tableName: table.name,
      tableSessionId,
      assignedStaffUserId: session?.assignedStaffUserId ?? null,
      type,
    };
    this.eventEmitter.emit(TABLE_ASSISTANCE_REQUESTED_EVENT, event);

    return { type, requestedAt, alreadyRequested: false };
  }

  async withRequests(tables: TableResponseDto[]): Promise<TableResponseDto[]> {
    return Promise.all(
      tables.map(async (table) => {
        const entry = await this.cache.get<AssistanceEntry>(
          cacheKey(table.tableId),
        );
        const sessionId = table.currentSession?.tableSessionId ?? null;

        return entry && entry.tableSessionId === sessionId
          ? { ...table, assistanceRequests: toRequests(entry) }
          : { ...table, assistanceRequests: [] };
      }),
    );
  }

  async acknowledge(
    authUser: JwtPayload,
    tableId: string,
    type?: TableAssistanceType,
  ): Promise<TableAssistanceRequestDto[]> {
    const table = await this.prisma.table.findUnique({
      where: { id: tableId },
      select: { id: true, branchId: true },
    });

    if (!table) {
      throw new NotFoundException({
        code: 'TABLE_NOT_FOUND',
        message: 'La mesa indicada no existe.',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      table.branchId,
      ACKNOWLEDGE_ROLES,
    );

    const entry = await this.cache.get<AssistanceEntry>(cacheKey(table.id));

    if (!entry) {
      return [];
    }

    const hadRequests = type
      ? entry.requests[type] !== undefined
      : entry.requests.WAITER !== undefined ||
        entry.requests.BILL !== undefined;
    const requests = { ...entry.requests };

    if (type) {
      delete requests[type];
    } else {
      delete requests.WAITER;
      delete requests.BILL;
    }

    if (Object.keys(requests).length === 0) {
      await this.cache.delete(cacheKey(table.id));
      this.emitAcknowledged(table, hadRequests);
      return [];
    }

    const remaining = { ...entry, requests };
    await this.cache.set(cacheKey(table.id), remaining, ASSISTANCE_TTL_MS);
    this.emitAcknowledged(table, hadRequests);

    return toRequests(remaining);
  }

  async relocate(
    fromTableId: string,
    toTableId: string,
    tableSessionId: string,
  ): Promise<void> {
    const entry = await this.cache.get<AssistanceEntry>(cacheKey(fromTableId));

    if (!entry || entry.tableSessionId !== tableSessionId) {
      return;
    }

    await this.cache.set(cacheKey(toTableId), entry, ASSISTANCE_TTL_MS);
    await this.cache.delete(cacheKey(fromTableId));
  }

  async discard(tableId: string, tableSessionId: string): Promise<void> {
    const entry = await this.cache.get<AssistanceEntry>(cacheKey(tableId));

    if (entry && entry.tableSessionId === tableSessionId) {
      await this.cache.delete(cacheKey(tableId));
    }
  }

  private emitAcknowledged(
    table: { id: string; branchId: string },
    hadRequests: boolean,
  ): void {
    if (!hadRequests) {
      return;
    }

    const event: TableAssistanceAcknowledgedEvent = {
      branchId: table.branchId,
      tableId: table.id,
    };
    this.eventEmitter.emit(TABLE_ASSISTANCE_ACKNOWLEDGED_EVENT, event);
  }
}
