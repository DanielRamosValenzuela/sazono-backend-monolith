import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { redactAuditPayload } from './audit-redaction';

export type AuditRecordInput = {
  restaurantId: string | null;
  branchId: string | null;
  actorStaffUserId: string | null;
  actorPlatformAdminId?: string | null;
  actorRole: Role | null;
  action: string;
  entityType: string;
  entityId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

export type AuditClient = Pick<Prisma.TransactionClient, 'auditLog'>;

export type AuditRecordOptions = { failClosed?: boolean };

export type AuditActorKind = 'STAFF' | 'PLATFORM' | 'SYSTEM';

const MAX_IP_LENGTH = 200;
const MAX_USER_AGENT_LENGTH = 300;
const MAX_REASON_LENGTH = 500;

export function auditActorKind(row: {
  actorStaffUserId: string | null;
  actorPlatformAdminId: string | null;
}): AuditActorKind {
  if (row.actorStaffUserId) {
    return 'STAFF';
  }

  return row.actorPlatformAdminId ? 'PLATFORM' : 'SYSTEM';
}

function failureLabel(error: unknown): string {
  if (error && typeof error === 'object') {
    const { code, name } = error as { code?: unknown; name?: unknown };

    if (typeof code === 'string' && code) {
      return code;
    }

    if (typeof name === 'string' && name) {
      return name;
    }
  }

  return 'UnknownError';
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    client: AuditClient | null,
    input: AuditRecordInput,
    options?: AuditRecordOptions,
  ): Promise<void> {
    if (client !== null || options?.failClosed === true) {
      await this.write(client ?? this.prisma, input);
      return;
    }

    try {
      await this.write(this.prisma, input);
    } catch (error) {
      this.logger.warn(
        `No se pudo registrar la auditoría ${input.action} (${input.entityType}): ${failureLabel(error)}`,
      );
    }
  }

  private write(client: AuditClient, input: AuditRecordInput) {
    return client.auditLog.create({
      data: {
        restaurantId: input.restaurantId,
        branchId: input.branchId,
        actorStaffUserId: input.actorStaffUserId,
        actorPlatformAdminId: input.actorPlatformAdminId ?? null,
        actorRole: input.actorRole,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        before: redactAuditPayload(input.before) ?? undefined,
        after: redactAuditPayload(input.after) ?? undefined,
        reason: input.reason?.trim().slice(0, MAX_REASON_LENGTH) || null,
        ip: input.ip ? input.ip.slice(0, MAX_IP_LENGTH) : null,
        userAgent: input.userAgent
          ? input.userAgent.slice(0, MAX_USER_AGENT_LENGTH)
          : null,
      },
    });
  }
}
