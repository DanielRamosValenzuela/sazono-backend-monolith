import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  Prisma,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { PASSWORD_RESET_COMPLETED_ACTION } from '../../auth/application/password-recovery.service';
import { STAFF_PASSWORD_CHANGED_ACTION } from '../../auth/auth.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { PLATFORM_STAFF_PASSWORD_RESET_ACTION } from '../../restaurants/application/platform-reset-staff-password.service';
import { STAFF_PASSWORD_RESET_ACTION } from '../../staff/application/reset-staff-password.service';
import {
  lockBranchTips,
  PERSON_SELECT,
  personName,
  TIP_ANY_STAFF_ROLES,
  TIP_MANAGER_ROLES,
  TipLedgerContextService,
  type TipRequestMeta,
} from './tip-ledger-support';

export const TIP_SCOPES = ['UNASSIGNED', 'ALL'] as const;
export const TIP_SPLIT_METHODS = ['EQUAL', 'PERCENT'] as const;
export const TIP_MEMBER_ROLES: Role[] = [
  Role.WAITER,
  Role.KITCHEN,
  Role.BAR,
  Role.CASHIER,
  Role.SUPERVISOR,
];

const ADMIN_SET_PASSWORD_ACTIONS: string[] = [
  STAFF_PASSWORD_RESET_ACTION,
  PLATFORM_STAFF_PASSWORD_RESET_ACTION,
];
const OWN_PASSWORD_ACTIONS: string[] = [
  STAFF_PASSWORD_CHANGED_ACTION,
  PASSWORD_RESET_COMPLETED_ACTION,
];

export type TipScope = (typeof TIP_SCOPES)[number];
export type TipSplitMethod = (typeof TIP_SPLIT_METHODS)[number];
export type TipAgreementStatus = 'PENDING' | 'ACTIVE' | 'ENDED';
export type TipMemberDecision = 'accept' | 'reject' | 'withdraw';

export type ProposeTipAgreementInput = {
  scope: TipScope;
  splitMethod: TipSplitMethod;
  members: Array<{ staffUserId: string; percent?: number }>;
};

export const AGREEMENT_SELECT = {
  id: true,
  version: true,
  scope: true,
  splitMethod: true,
  status: true,
  createdAt: true,
  activatedAt: true,
  endedAt: true,
  createdBy: PERSON_SELECT,
  endedBy: PERSON_SELECT,
  members: {
    select: {
      staffUserId: true,
      percent: true,
      acceptedAt: true,
      staffUser: PERSON_SELECT,
    },
    orderBy: { staffUserId: 'asc' },
  },
} satisfies Prisma.TipAgreementSelect;

type AgreementRecord = Prisma.TipAgreementGetPayload<{
  select: typeof AGREEMENT_SELECT;
}>;

export type TipAgreementDto = {
  id: string;
  version: number;
  scope: TipScope;
  splitMethod: TipSplitMethod;
  status: TipAgreementStatus;
  createdAt: string;
  createdByName: string | null;
  activatedAt: string | null;
  endedAt: string | null;
  endedByName: string | null;
  members: Array<{
    staffUserId: string;
    name: string | null;
    percent: string | null;
    acceptedAt: string | null;
  }>;
};

export function toAgreementDto(record: AgreementRecord): TipAgreementDto {
  return {
    id: record.id,
    version: record.version,
    scope: record.scope as TipScope,
    splitMethod: record.splitMethod as TipSplitMethod,
    status: record.status as TipAgreementStatus,
    createdAt: record.createdAt.toISOString(),
    createdByName: personName(record.createdBy),
    activatedAt: record.activatedAt?.toISOString() ?? null,
    endedAt: record.endedAt?.toISOString() ?? null,
    endedByName: personName(record.endedBy),
    members: record.members.map((member) => ({
      staffUserId: member.staffUserId,
      name: personName(member.staffUser),
      percent: member.percent?.toString() ?? null,
      acceptedAt: member.acceptedAt?.toISOString() ?? null,
    })),
  };
}

export function agreementNotFound(): NotFoundException {
  return new NotFoundException({
    message: 'El acuerdo de reparto no existe.',
    code: 'TIP_AGREEMENT_NOT_FOUND',
  });
}

function invalidAgreement(code: string, message: string): BadRequestException {
  return new BadRequestException({ message, code });
}

@Injectable()
export class TipAgreementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: TipLedgerContextService,
  ) {}

  async overview(authUser: JwtPayload, branchId: string) {
    await this.context.access(authUser, branchId, TIP_MANAGER_ROLES);
    const [rules, open, ended, candidates] = await Promise.all([
      this.context.rules(branchId),
      this.prisma.tipAgreement.findMany({
        where: { branchId, status: { in: ['ACTIVE', 'PENDING'] } },
        select: AGREEMENT_SELECT,
      }),
      this.prisma.tipAgreement.findMany({
        where: { branchId, status: 'ENDED' },
        orderBy: { version: 'desc' },
        take: 20,
        select: AGREEMENT_SELECT,
      }),
      this.candidates(this.prisma, branchId),
    ]);
    const find = (status: TipAgreementStatus) => {
      const record = open.find((item) => item.status === status);

      return record ? toAgreementDto(record) : null;
    };

    return {
      tipZoneAttribution: rules.tipZoneAttribution,
      active: find('ACTIVE'),
      pending: find('PENDING'),
      history: ended.map(toAgreementDto),
      candidates,
    };
  }

  async setZoneAttribution(
    authUser: JwtPayload,
    branchId: string,
    tipZoneAttribution: boolean,
    meta: TipRequestMeta,
  ): Promise<{ tipZoneAttribution: boolean }> {
    const context = await this.context.access(
      authUser,
      branchId,
      [Role.ADMIN],
      true,
    );

    await this.prisma.$transaction(async (tx) => {
      const before = await tx.branchSettings.findUnique({
        where: { branchId },
        select: { tipZoneAttribution: true },
      });

      await tx.branchSettings.upsert({
        where: { branchId },
        create: { branchId, tipZoneAttribution },
        update: { tipZoneAttribution },
      });
      await this.context.audit(tx, context, meta, {
        action: 'TIP_SETTINGS_UPDATED',
        entityType: 'BranchSettings',
        entityId: branchId,
        before: { tipZoneAttribution: before?.tipZoneAttribution ?? false },
        after: { tipZoneAttribution },
      });
    });

    return { tipZoneAttribution };
  }

  async propose(
    authUser: JwtPayload,
    branchId: string,
    input: ProposeTipAgreementInput,
    meta: TipRequestMeta,
  ): Promise<TipAgreementDto> {
    const context = await this.context.access(
      authUser,
      branchId,
      [Role.ADMIN],
      true,
    );

    return this.prisma.$transaction(async (tx) => {
      await lockBranchTips(tx, branchId);
      await this.assertMembers(tx, branchId, input);

      const replaced = await tx.tipAgreement.updateMany({
        where: { branchId, status: 'PENDING' },
        data: {
          status: 'ENDED',
          endedAt: new Date(),
          endedByStaffUserId: context.staffUserId,
        },
      });
      const latest = await tx.tipAgreement.aggregate({
        where: { branchId },
        _max: { version: true },
      });
      const created = await tx.tipAgreement.create({
        data: {
          branchId,
          version: (latest._max.version ?? 0) + 1,
          scope: input.scope,
          splitMethod: input.splitMethod,
          createdByStaffUserId: context.staffUserId,
          members: {
            createMany: {
              data: input.members.map((member) => ({
                staffUserId: member.staffUserId,
                percent:
                  input.splitMethod === 'PERCENT' ? member.percent : null,
              })),
            },
          },
        },
        select: AGREEMENT_SELECT,
      });

      await this.context.audit(tx, context, meta, {
        action: 'TIP_AGREEMENT_PROPOSED',
        entityType: 'TipAgreement',
        entityId: created.id,
        after: {
          version: created.version,
          scope: input.scope,
          splitMethod: input.splitMethod,
          replacedPending: replaced.count,
          members: input.members.map((member) => ({
            staffUserId: member.staffUserId,
            percent: member.percent ?? null,
          })),
        },
      });

      return toAgreementDto(created);
    });
  }

  async end(
    authUser: JwtPayload,
    branchId: string,
    agreementId: string,
    meta: TipRequestMeta,
  ): Promise<TipAgreementDto> {
    const context = await this.context.access(
      authUser,
      branchId,
      [Role.ADMIN],
      true,
    );

    return this.prisma.$transaction(async (tx) => {
      await lockBranchTips(tx, branchId);

      const agreement = await this.find(tx, branchId, agreementId);

      if (agreement.status === 'ENDED') {
        throw new ConflictException({
          message: 'Este acuerdo ya terminó.',
          code: 'TIP_AGREEMENT_ALREADY_ENDED',
        });
      }

      const ended = await this.close(
        tx,
        branchId,
        agreementId,
        context.staffUserId,
      );

      await this.context.audit(tx, context, meta, {
        action: 'TIP_AGREEMENT_ENDED',
        entityType: 'TipAgreement',
        entityId: agreementId,
        before: { status: agreement.status },
        after: { status: 'ENDED', version: agreement.version },
      });

      return toAgreementDto(ended);
    });
  }

  async decide(
    authUser: JwtPayload,
    branchId: string,
    agreementId: string,
    decision: TipMemberDecision,
    meta: TipRequestMeta,
  ): Promise<TipAgreementDto> {
    const context = await this.context.access(
      authUser,
      branchId,
      TIP_ANY_STAFF_ROLES,
      true,
    );
    const me = context.staffUserId;

    return this.prisma.$transaction(async (tx) => {
      await lockBranchTips(tx, branchId);

      const agreement = await this.find(tx, branchId, agreementId);
      const member = agreement.members.find((item) => item.staffUserId === me);

      if (!member) {
        throw agreementNotFound();
      }

      const audit = (action: string, status: string) =>
        this.context.audit(tx, context, meta, {
          action,
          entityType: 'TipAgreement',
          entityId: agreementId,
          before: { status: agreement.status },
          after: { status, version: agreement.version, staffUserId: me },
        });

      if (decision === 'withdraw') {
        if (agreement.status !== 'ACTIVE') {
          throw new ConflictException({
            message: 'Este acuerdo no está vigente.',
            code: 'TIP_AGREEMENT_NOT_ACTIVE',
          });
        }

        const ended = await this.close(tx, branchId, agreementId, me);
        await audit('TIP_AGREEMENT_WITHDRAWN', 'ENDED');

        return toAgreementDto(ended);
      }

      if (
        decision === 'accept' &&
        agreement.status === 'ACTIVE' &&
        member.acceptedAt
      ) {
        return toAgreementDto(agreement);
      }

      if (agreement.status !== 'PENDING') {
        throw new ConflictException({
          message: 'Este acuerdo ya no está pendiente de aceptación.',
          code: 'TIP_AGREEMENT_NOT_PENDING',
        });
      }

      if (decision === 'reject') {
        const ended = await this.close(tx, branchId, agreementId, me);
        await audit('TIP_AGREEMENT_REJECTED', 'ENDED');

        return toAgreementDto(ended);
      }

      if (member.acceptedAt) {
        return toAgreementDto(agreement);
      }

      await this.assertOwnPassword(tx, me);

      const now = new Date();

      await tx.tipAgreementMember.update({
        where: { agreementId_staffUserId: { agreementId, staffUserId: me } },
        data: { acceptedAt: now },
      });
      await audit('TIP_AGREEMENT_ACCEPTED', 'PENDING');

      const everyone = agreement.members.every(
        (item) => item.staffUserId === me || item.acceptedAt !== null,
      );

      if (everyone) {
        const outgoing = await tx.tipAgreement.findFirst({
          where: { branchId, status: 'ACTIVE' },
          select: { id: true },
        });

        if (outgoing) {
          await this.close(tx, branchId, outgoing.id, me);
        }

        await tx.tipAgreement.update({
          where: { id: agreementId },
          data: {
            status: 'ACTIVE',
            activatedAt: now,
            activatedByStaffUserId: me,
          },
        });
        await audit('TIP_AGREEMENT_ACTIVATED', 'ACTIVE');
      }

      return toAgreementDto(await this.find(tx, branchId, agreementId));
    });
  }

  private async assertOwnPassword(
    tx: Prisma.TransactionClient,
    staffUserId: string,
  ): Promise<void> {
    const latest = await tx.auditLog.findFirst({
      where: {
        entityType: 'StaffUser',
        entityId: staffUserId,
        action: {
          in: [...ADMIN_SET_PASSWORD_ACTIONS, ...OWN_PASSWORD_ACTIONS],
        },
      },
      orderBy: { createdAt: 'desc' },
      select: { action: true },
    });

    if (latest && ADMIN_SET_PASSWORD_ACTIONS.includes(latest.action)) {
      throw new ConflictException({
        message:
          'Antes de aceptar, cambia tu contraseña en tu perfil: la actual la puso un administrador.',
        code: 'TIP_PASSWORD_CHANGE_REQUIRED',
      });
    }
  }

  private async find(
    tx: Prisma.TransactionClient,
    branchId: string,
    agreementId: string,
  ): Promise<AgreementRecord> {
    const agreement = await tx.tipAgreement.findFirst({
      where: { id: agreementId, branchId },
      select: AGREEMENT_SELECT,
    });

    if (!agreement) {
      throw agreementNotFound();
    }

    return agreement;
  }

  private async close(
    tx: Prisma.TransactionClient,
    branchId: string,
    agreementId: string,
    staffUserId: string,
  ): Promise<AgreementRecord> {
    const closed = await tx.tipAgreement.update({
      where: { id: agreementId },
      data: {
        status: 'ENDED',
        endedAt: new Date(),
        endedByStaffUserId: staffUserId,
      },
      select: AGREEMENT_SELECT,
    });

    if (closed.activatedAt) {
      await tx.payment.updateMany({
        where: {
          bill: { branchId },
          tipAssignedAt: { not: null },
          tipAgreementId: null,
          tipStaffUserId: null,
        },
        data: { tipAgreementId: agreementId },
      });
    }

    return closed;
  }

  private async candidates(
    client: Pick<Prisma.TransactionClient, 'staffUser'>,
    branchId: string,
  ) {
    const roles = {
      branchId,
      status: BranchRoleStatus.ACTIVE,
      role: { in: TIP_MEMBER_ROLES },
    };
    const staff = await client.staffUser.findMany({
      where: {
        status: StaffUserStatus.ACTIVE,
        branchRoles: { some: roles },
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      select: {
        id: true,
        firstName: true,
        lastName: true,
        branchRoles: { where: roles, select: { role: true } },
      },
    });

    return staff.map((person) => ({
      staffUserId: person.id,
      name: personName(person),
      roles: person.branchRoles.map((item) => item.role),
    }));
  }

  private async assertMembers(
    tx: Prisma.TransactionClient,
    branchId: string,
    input: ProposeTipAgreementInput,
  ): Promise<void> {
    const eligible = new Map(
      (await this.candidates(tx, branchId)).map((person) => [
        person.staffUserId,
        person.roles,
      ]),
    );
    const ids = input.members.map((member) => member.staffUserId);

    if (
      new Set(ids).size !== ids.length ||
      ids.some((id) => !eligible.has(id))
    ) {
      throw invalidAgreement(
        'TIP_AGREEMENT_MEMBER_INVALID',
        'Cada integrante debe ser personal activo de la sucursal (mesero, cocina, barra, caja o supervisor) y aparecer una sola vez.',
      );
    }

    if (!ids.some((id) => eligible.get(id)?.includes(Role.WAITER))) {
      throw invalidAgreement(
        'TIP_AGREEMENT_WAITER_REQUIRED',
        'El acuerdo necesita al menos un mesero.',
      );
    }

    if (input.splitMethod === 'PERCENT') {
      const total = input.members.reduce(
        (sum, member) => sum.add(member.percent ?? 0),
        new Prisma.Decimal(0),
      );

      if (
        input.members.some((member) => !member.percent) ||
        !total.equals(100)
      ) {
        throw invalidAgreement(
          'TIP_AGREEMENT_PERCENT_INVALID',
          'Cada integrante necesita un porcentaje mayor que 0 y la suma debe ser 100.',
        );
      }
    }
  }
}
