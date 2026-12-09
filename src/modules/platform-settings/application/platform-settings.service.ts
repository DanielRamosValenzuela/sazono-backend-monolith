import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  type OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformAdminStatus, PlatformRole, type Prisma } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { platformOwnerRequiredError } from '../../../common/platform-access/platform-access.service';
import { isMissingTableError } from '../../../common/prisma/is-missing-table-error';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { IntervalGate } from '../../../common/scheduling/interval-gate';
import type { RequestMeta } from '../../auth/interfaces/request-meta.interface';
import {
  findSettingDefinition,
  SETTING_DEFINITIONS,
  SETTING_KEYS,
  type SettingConstraints,
  type SettingDefinition,
  type SettingGroup,
  type SettingKey,
  type SettingSensitivity,
  type SettingType,
  type SettingValue,
  type SettingValueMap,
} from './settings-registry';

export const SETTING_AUDIT_ENTITY = 'PLATFORM_SETTING';
export const SETTING_AUDIT_UPDATED = 'PLATFORM_SETTING_UPDATED';
export const SETTING_AUDIT_RESET = 'PLATFORM_SETTING_RESET';

const SNAPSHOT_TTL_MS = 30_000;
const STARTUP_LOAD_TIMEOUT_MS = 3_000;
const HOUR_MS = 60 * 60 * 1000;
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 500;
const MAX_CHANGES = 20;
const HISTORY_MAX_LIMIT = 50;

export type SettingSource = 'db' | 'env' | 'default';

export type SettingItem = {
  key: SettingKey;
  group: SettingGroup;
  type: SettingType;
  labelEs: string;
  labelEn: string;
  descriptionEs: string;
  descriptionEn: string;
  value: SettingValue | null;
  source: SettingSource;
  dbValue: SettingValue | null;
  envValue: SettingValue | null;
  defaultValue: SettingValue | null;
  version: number;
  updatedAt: string | null;
  updatedBy: { platformAdminId: string; name: string } | null;
  public: boolean;
  sensitivity: SettingSensitivity;
  requiresReason: boolean;
  constraints: SettingConstraints;
  invalidInDb: boolean;
};

export type SettingsListResponse = {
  tableMissing: boolean;
  items: SettingItem[];
};

export type SettingChangeInput = {
  key: string;
  expectedVersion: number;
  value?: unknown;
  reset?: unknown;
};

export type SettingWarning = { key: string; code: string };

export type UpdateSettingsResponse = {
  items: SettingItem[];
  warnings: SettingWarning[];
};

export type SettingHistoryEntry = {
  id: string;
  key: string;
  action: 'UPDATED' | 'RESET';
  before: unknown;
  after: unknown;
  reason: string | null;
  actorName: string | null;
  createdAt: string;
};

export type SettingActor = { profileId: string; authUserId: string };

type StoredRow = {
  key: string;
  value: Prisma.JsonValue;
  version: number;
  updatedAt: Date;
  updatedByPlatformAdminId: string | null;
};

type SnapshotEntry = {
  value: SettingValue;
  version: number;
  updatedAt: Date;
};

type PlannedChange = {
  definition: SettingDefinition;
  expectedVersion: number;
  reset: boolean;
  value: SettingValue | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function unwrapAuditValue(payload: unknown): unknown {
  return isRecord(payload) && 'value' in payload ? payload.value : null;
}

@Injectable()
export class PlatformSettingsService implements OnModuleInit {
  private readonly logger = new Logger(PlatformSettingsService.name);
  private readonly warnings = new IntervalGate(HOUR_MS);
  private snapshot = new Map<string, SnapshotEntry>();
  private loadedAt = 0;
  private tableMissing = false;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        this.refresh(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STARTUP_LOAD_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  get<K extends SettingKey>(key: K): SettingValueMap[K] {
    if (Date.now() - this.loadedAt > SNAPSHOT_TTL_MS) {
      void this.refresh();
    }

    const stored = this.snapshot.get(key);

    if (stored) {
      return stored.value as SettingValueMap[K];
    }

    return this.fallback(SETTING_DEFINITIONS[key]).value as SettingValueMap[K];
  }

  sourceOf(key: SettingKey): SettingSource {
    return this.snapshot.has(key)
      ? 'db'
      : this.fallback(SETTING_DEFINITIONS[key]).source;
  }

  isTableMissing(): boolean {
    return this.tableMissing;
  }

  refresh(): Promise<void> {
    this.refreshing ??= this.load().finally(() => {
      this.refreshing = null;
    });

    return this.refreshing;
  }

  async listForAdmin(): Promise<SettingsListResponse> {
    let rows: StoredRow[] = [];
    let tableMissing = false;

    try {
      rows = (await this.prisma.platformSetting.findMany()) ?? [];
    } catch (error) {
      if (!isMissingTableError(error)) {
        throw error;
      }

      tableMissing = true;
    }

    return {
      tableMissing,
      items: await this.buildItems(rows, SETTING_KEYS),
    };
  }

  async update(
    actor: SettingActor,
    input: { changes: SettingChangeInput[]; reason?: string },
    meta: RequestMeta,
  ): Promise<UpdateSettingsResponse> {
    await this.assertActiveAdmin(actor);

    const planned = this.plan(input.changes);
    const reason = input.reason?.trim() ?? '';

    if (
      planned.some((change) => change.definition.sensitivity === 'high') &&
      reason.length < MIN_REASON_LENGTH
    ) {
      throw new BadRequestException({
        message:
          'Indica el motivo del cambio (al menos 10 caracteres) para estos ajustes.',
        code: 'SETTING_REASON_REQUIRED',
      });
    }

    if (reason.length > MAX_REASON_LENGTH) {
      throw new BadRequestException({
        message: 'El motivo admite hasta 500 caracteres.',
        code: 'SETTING_INVALID_VALUE',
        key: 'reason',
        rule: 'too_long',
      });
    }

    const warnings: SettingWarning[] = [];
    const previousMinVersion = this.get('staffApp.minVersionCode');

    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform-settings'))`;

        for (const change of planned) {
          await this.applyChange(tx, actor, change, reason, meta);
        }
      });
    } catch (error) {
      if (isMissingTableError(error)) {
        this.tableMissing = true;

        throw new ServiceUnavailableException({
          message:
            'La tabla de ajustes aún no existe en la base de datos: aplica la migración.',
          code: 'SETTINGS_TABLE_MISSING',
        });
      }

      throw error;
    }

    this.tableMissing = false;
    await this.refresh();

    const minVersionChange = planned.find(
      (change) => change.definition.key === 'staffApp.minVersionCode',
    );

    if (
      minVersionChange &&
      this.get('staffApp.minVersionCode') > previousMinVersion
    ) {
      warnings.push({
        key: 'staffApp.minVersionCode',
        code: 'MIN_VERSION_RAISED',
      });
    }

    const rows = (await this.prisma.platformSetting.findMany()) ?? [];

    return {
      items: await this.buildItems(
        rows,
        planned.map((change) => change.definition.key),
      ),
      warnings,
    };
  }

  async history(
    key: string | undefined,
    limit: number,
  ): Promise<{ items: SettingHistoryEntry[] }> {
    if (key !== undefined && !findSettingDefinition(key)) {
      throw new BadRequestException({
        message: 'El ajuste indicado no existe.',
        code: 'SETTING_UNKNOWN',
      });
    }

    const rows =
      (await this.prisma.auditLog.findMany({
        where: {
          entityType: SETTING_AUDIT_ENTITY,
          ...(key ? { entityId: key } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), HISTORY_MAX_LIMIT),
        select: {
          id: true,
          entityId: true,
          action: true,
          before: true,
          after: true,
          reason: true,
          actorPlatformAdminId: true,
          createdAt: true,
        },
      })) ?? [];
    const names = await this.adminNames(
      rows.map((row) => row.actorPlatformAdminId),
    );

    return {
      items: rows.map((row) => ({
        id: row.id,
        key: row.entityId,
        action: row.action === SETTING_AUDIT_RESET ? 'RESET' : 'UPDATED',
        before: unwrapAuditValue(row.before),
        after: unwrapAuditValue(row.after),
        reason: row.reason,
        actorName: row.actorPlatformAdminId
          ? (names.get(row.actorPlatformAdminId) ?? null)
          : null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  private async load(): Promise<void> {
    try {
      const rows = (await this.prisma.platformSetting.findMany()) ?? [];
      const next = new Map<string, SnapshotEntry>();

      for (const row of rows) {
        const definition = findSettingDefinition(row.key);
        const parsed = definition?.parse(row.value);

        if (!definition || !parsed?.ok) {
          this.warn(
            `invalid:${row.key}`,
            `Se ignora el ajuste ${row.key} guardado en la base de datos porque no es válido.`,
          );
          continue;
        }

        next.set(row.key, {
          value: parsed.value,
          version: row.version,
          updatedAt: row.updatedAt,
        });
      }

      this.snapshot = next;
      this.tableMissing = false;
    } catch (error) {
      if (isMissingTableError(error)) {
        this.snapshot = new Map();
        this.tableMissing = true;
        this.warn(
          'table-missing',
          'La tabla platform_settings no existe: se usan las variables de entorno. Aplica la migración.',
        );
      } else {
        this.warn(
          'load-failed',
          'No se pudieron leer los ajustes de plataforma: se conserva la última lectura.',
        );
      }
    } finally {
      this.loadedAt = Date.now();
    }
  }

  private fallback(definition: SettingDefinition): {
    value: SettingValue | null;
    source: 'env' | 'default';
  } {
    const fromEnv = definition.fromEnv(this.config.get(definition.env));

    if (fromEnv !== null && !sameValue(fromEnv, definition.defaultValue)) {
      return { value: fromEnv, source: 'env' };
    }

    return { value: definition.defaultValue, source: 'default' };
  }

  private warn(key: string, message: string): void {
    if (this.warnings.allow(key)) {
      this.logger.warn(message);
    }
  }

  private async assertActiveAdmin(actor: SettingActor): Promise<void> {
    const admin = await this.prisma.platformAdmin.findFirst({
      where: { id: actor.profileId, authUserId: actor.authUserId },
      select: { status: true, role: true },
    });

    if (admin?.status !== PlatformAdminStatus.ACTIVE) {
      throw new ForbiddenException({
        message: 'Tu cuenta de plataforma no está activa.',
        code: 'PLATFORM_ADMIN_INACTIVE',
      });
    }

    if (admin.role !== PlatformRole.OWNER) {
      throw platformOwnerRequiredError();
    }
  }

  private plan(changes: SettingChangeInput[]): PlannedChange[] {
    if (changes.length === 0 || changes.length > MAX_CHANGES) {
      throw new BadRequestException({
        message: 'Indica entre 1 y 20 cambios.',
        code: 'SETTING_INVALID_VALUE',
        key: 'changes',
        rule: 'max_items',
      });
    }

    const seen = new Set<string>();

    return changes.map((change) => {
      const definition = findSettingDefinition(change.key);

      if (!definition) {
        throw new BadRequestException({
          message: `El ajuste ${change.key} no existe.`,
          code: 'SETTING_UNKNOWN',
        });
      }

      if (seen.has(change.key)) {
        throw new BadRequestException({
          message: `El ajuste ${change.key} viene repetido.`,
          code: 'SETTING_DUPLICATE_KEY',
        });
      }

      seen.add(change.key);

      const reset = change.reset === true;

      if (reset === (change.value !== undefined) || change.reset === false) {
        throw new BadRequestException({
          message: `Indica el valor nuevo o reset=true para ${change.key}.`,
          code: 'SETTING_INVALID_VALUE',
          key: change.key,
          rule: 'value_or_reset',
        });
      }

      if (reset) {
        return {
          definition,
          expectedVersion: change.expectedVersion,
          reset,
          value: null,
        };
      }

      const parsed = definition.parse(change.value);

      if (!parsed.ok) {
        throw new BadRequestException({
          message: `El valor de ${change.key} no es válido (${parsed.rule}).`,
          code: 'SETTING_INVALID_VALUE',
          key: change.key,
          rule: parsed.rule,
        });
      }

      return {
        definition,
        expectedVersion: change.expectedVersion,
        reset,
        value: parsed.value,
      };
    });
  }

  private async applyChange(
    tx: Prisma.TransactionClient,
    actor: SettingActor,
    change: PlannedChange,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const { definition } = change;
    const key = definition.key;
    const current = await tx.platformSetting.findUnique({ where: { key } });
    const currentVersion = current?.version ?? 0;

    if (change.expectedVersion !== currentVersion) {
      throw new ConflictException({
        message: `El ajuste ${key} cambió mientras lo editabas.`,
        code: 'SETTING_VERSION_CONFLICT',
        key,
        currentVersion,
      });
    }

    if (change.reset && !current) {
      return;
    }

    const conflict = () =>
      new ConflictException({
        message: `El ajuste ${key} cambió mientras lo editabas.`,
        code: 'SETTING_VERSION_CONFLICT',
        key,
        currentVersion,
      });

    if (change.reset) {
      const removed = await tx.platformSetting.deleteMany({
        where: { key, version: currentVersion },
      });

      if (removed.count === 0) {
        throw conflict();
      }
    } else if (current) {
      const updated = await tx.platformSetting.updateMany({
        where: { key, version: currentVersion },
        data: {
          value: change.value as Prisma.InputJsonValue,
          version: { increment: 1 },
          updatedByPlatformAdminId: actor.profileId,
        },
      });

      if (updated.count === 0) {
        throw conflict();
      }
    } else {
      const created = await tx.platformSetting.createMany({
        data: [
          {
            key,
            value: change.value as Prisma.InputJsonValue,
            updatedByPlatformAdminId: actor.profileId,
          },
        ],
        skipDuplicates: true,
      });

      if (created.count === 0) {
        throw conflict();
      }
    }

    await this.audit.record(tx, {
      restaurantId: null,
      branchId: null,
      actorStaffUserId: null,
      actorPlatformAdminId: actor.profileId,
      actorRole: null,
      action: change.reset ? SETTING_AUDIT_RESET : SETTING_AUDIT_UPDATED,
      entityType: SETTING_AUDIT_ENTITY,
      entityId: key,
      before: current ? { value: current.value } : undefined,
      after: change.reset ? undefined : { value: change.value },
      reason: reason || null,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }

  private async buildItems(
    rows: StoredRow[],
    keys: SettingKey[],
  ): Promise<SettingItem[]> {
    const byKey = new Map(rows.map((row) => [row.key, row]));
    const names = await this.adminNames(
      rows.map((row) => row.updatedByPlatformAdminId),
    );

    return keys.map((key) => {
      const definition = SETTING_DEFINITIONS[key];
      const row = byKey.get(key);
      const parsed = row ? definition.parse(row.value) : undefined;
      const invalidInDb = Boolean(row && !parsed?.ok);
      const dbValue = parsed?.ok ? parsed.value : null;
      const fallback = this.fallback(definition);
      const envValue = definition.fromEnv(this.config.get(definition.env));
      const useDb = row !== undefined && dbValue !== null;
      const adminId = row?.updatedByPlatformAdminId ?? null;

      return {
        key,
        group: definition.group,
        type: definition.type,
        labelEs: definition.labelEs,
        labelEn: definition.labelEn,
        descriptionEs: definition.descriptionEs,
        descriptionEn: definition.descriptionEn,
        value: useDb ? dbValue : fallback.value,
        source: useDb ? 'db' : fallback.source,
        dbValue,
        envValue,
        defaultValue: definition.defaultValue,
        version: row?.version ?? 0,
        updatedAt: row ? row.updatedAt.toISOString() : null,
        updatedBy:
          adminId && names.has(adminId)
            ? { platformAdminId: adminId, name: names.get(adminId) ?? '' }
            : null,
        public: definition.public,
        sensitivity: definition.sensitivity,
        requiresReason: definition.sensitivity === 'high',
        constraints: definition.constraints,
        invalidInDb,
      };
    });
  }

  private async adminNames(
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [
      ...new Set(ids.filter((id): id is string => typeof id === 'string')),
    ];

    if (unique.length === 0) {
      return new Map();
    }

    const admins =
      (await this.prisma.platformAdmin.findMany({
        where: { id: { in: unique } },
        select: { id: true, firstName: true, lastName: true },
      })) ?? [];

    return new Map(
      admins.map((admin) => [
        admin.id,
        `${admin.firstName} ${admin.lastName}`.trim(),
      ]),
    );
  }
}
