import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import {
  BranchAccessService,
  type BranchAccessContext,
} from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { DEFAULT_BUSINESS_DAY_START_HOUR } from '../../../common/time/restaurant-time';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { TipDueRules } from './tip-ledger-rows';

export const TIP_MANAGER_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR];
export const TIP_ANY_STAFF_ROLES: Role[] = Object.values(Role);

export type TipRequestMeta = { ip: string | null; userAgent: string | null };

export type PersonRecord = { firstName: string; lastName: string } | null;

export const PERSON_SELECT = {
  select: { firstName: true, lastName: true },
} as const;

export const personName = (person: PersonRecord): string | null =>
  person ? `${person.firstName} ${person.lastName}`.trim() : null;

export type BranchTipRules = TipDueRules & {
  currency: string;
  tipZoneAttribution: boolean;
};

export function lockBranchTips(
  tx: Prisma.TransactionClient,
  branchId: string,
): Promise<number> {
  return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tips:${branchId}`}))`;
}

type TipAudit = {
  action: string;
  entityType: 'TipSettlement' | 'TipAgreement' | 'BranchSettings';
  entityId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  reason?: string;
};

@Injectable()
export class TipLedgerContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  access(
    authUser: JwtPayload,
    branchId: string,
    roles: Role[],
    write = false,
  ): Promise<BranchAccessContext> {
    return this.branchAccessService.ensureAccess(authUser, branchId, roles, {
      fresh: write,
    });
  }

  async rules(branchId: string): Promise<BranchTipRules> {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        restaurant: {
          select: { country: true, timezone: true, currency: true },
        },
        settings: {
          select: { businessDayStartHour: true, tipZoneAttribution: true },
        },
      },
    });

    if (!branch) {
      throw new ForbiddenException(
        'No tienes permisos suficientes sobre esta sucursal.',
      );
    }

    return {
      country: branch.restaurant.country,
      currency: branch.restaurant.currency,
      timeZone: branch.restaurant.timezone,
      businessDayStartHour:
        branch.settings?.businessDayStartHour ??
        DEFAULT_BUSINESS_DAY_START_HOUR,
      tipZoneAttribution: branch.settings?.tipZoneAttribution ?? false,
    };
  }

  audit(
    tx: Prisma.TransactionClient,
    context: BranchAccessContext,
    meta: TipRequestMeta,
    entry: TipAudit,
  ): Promise<void> {
    const actorRole =
      TIP_ANY_STAFF_ROLES.find((role) => context.roles.includes(role)) ?? null;

    return this.auditService.record(tx, {
      restaurantId: context.restaurantId,
      branchId: context.branchId,
      actorStaffUserId: context.staffUserId,
      actorRole,
      ip: meta.ip,
      userAgent: meta.userAgent,
      ...entry,
    });
  }
}
