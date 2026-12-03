import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CardTerminalAdapter,
  Prisma,
  Role,
  type CardTerminal,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CardTerminalsConfigService } from './card-terminals-config.service';
import type {
  CreateCardTerminalDto,
  UpdateCardTerminalDto,
} from '../presentation/http/dto/card-terminals.dto';

export const TERMINAL_ADMIN_ROLES: Role[] = [Role.ADMIN];
export const TERMINAL_USE_ROLES: Role[] = [
  Role.ADMIN,
  Role.SUPERVISOR,
  Role.CASHIER,
  Role.WAITER,
];

export type CardTerminalResponse = {
  id: string;
  branchId: string;
  name: string;
  adapter: CardTerminal['adapter'];
  externalId: string | null;
  config: Prisma.JsonValue;
  active: boolean;
};

function mapTerminal(terminal: CardTerminal): CardTerminalResponse {
  return {
    id: terminal.id,
    branchId: terminal.branchId,
    name: terminal.name,
    adapter: terminal.adapter,
    externalId: terminal.externalId,
    config: terminal.config,
    active: terminal.active,
  };
}

const PRINT_OPTIONS = ['no_ticket', 'seller_ticket'];

export function sanitizeTerminalConfig(
  config: Record<string, unknown> | undefined,
): Prisma.InputJsonObject {
  const clean: Record<string, number | boolean | string> = {};

  if (typeof config?.delayMs === 'number' && config.delayMs >= 0) {
    clean.delayMs = Math.min(config.delayMs, 600_000);
  }

  if (typeof config?.testMode === 'boolean') {
    clean.testMode = config.testMode;
  }

  if (
    typeof config?.printOnTerminal === 'string' &&
    PRINT_OPTIONS.includes(config.printOnTerminal)
  ) {
    clean.printOnTerminal = config.printOnTerminal;
  }

  return clean;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class CardTerminalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccess: BranchAccessService,
    private readonly audit: AuditService,
    private readonly terminalsConfig: CardTerminalsConfigService,
  ) {}

  async list(
    authUser: JwtPayload,
    branchId: string,
    onlyActive: boolean,
  ): Promise<CardTerminalResponse[]> {
    await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_USE_ROLES,
    );
    const terminals = await this.prisma.cardTerminal.findMany({
      where: { branchId, ...(onlyActive ? { active: true } : {}) },
      orderBy: { name: 'asc' },
    });

    return terminals.map(mapTerminal);
  }

  async create(
    authUser: JwtPayload,
    branchId: string,
    dto: CreateCardTerminalDto,
  ): Promise<CardTerminalResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_ADMIN_ROLES,
    );
    const name = dto.name.trim();

    this.terminalsConfig.assertAdapterAllowed(dto.adapter);

    if (
      dto.adapter === CardTerminalAdapter.MERCADO_PAGO_POINT &&
      !dto.externalId?.trim()
    ) {
      throw new BadRequestException(
        'Indica el ID del terminal de Mercado Pago Point (por ejemplo NEWLAND_N950__SBX0000001).',
      );
    }

    try {
      const terminal = await this.prisma.$transaction(async (tx) => {
        const created = await tx.cardTerminal.create({
          data: {
            branchId,
            name,
            adapter: dto.adapter,
            externalId: dto.externalId?.trim() || null,
            config: sanitizeTerminalConfig(dto.config),
          },
        });

        await this.audit.record(tx, {
          restaurantId: context.restaurantId,
          branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'CARD_TERMINAL_CREATED',
          entityType: 'CardTerminal',
          entityId: created.id,
          after: { name, adapter: dto.adapter },
        });

        return created;
      });

      return mapTerminal(terminal);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Ya existe un terminal con ese nombre.');
      }

      throw error;
    }
  }

  async update(
    authUser: JwtPayload,
    branchId: string,
    terminalId: string,
    dto: UpdateCardTerminalDto,
  ): Promise<CardTerminalResponse> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_ADMIN_ROLES,
    );
    const existing = await this.load(branchId, terminalId);

    if (dto.active === true) {
      this.terminalsConfig.assertAdapterAllowed(existing.adapter);
    }

    if (dto.active === false) {
      await this.assertNoActiveCharge(terminalId);
    }

    try {
      const terminal = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.cardTerminal.update({
          where: { id: terminalId },
          data: {
            ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
            ...(dto.externalId !== undefined
              ? { externalId: dto.externalId.trim() || null }
              : {}),
            ...(dto.config !== undefined
              ? { config: sanitizeTerminalConfig(dto.config) }
              : {}),
            ...(dto.active !== undefined ? { active: dto.active } : {}),
          },
        });

        await this.audit.record(tx, {
          restaurantId: context.restaurantId,
          branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'CARD_TERMINAL_UPDATED',
          entityType: 'CardTerminal',
          entityId: terminalId,
          after: { ...dto } as Prisma.InputJsonValue,
        });

        return updated;
      });

      return mapTerminal(terminal);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Ya existe un terminal con ese nombre.');
      }

      throw error;
    }
  }

  async remove(
    authUser: JwtPayload,
    branchId: string,
    terminalId: string,
  ): Promise<void> {
    const context = await this.branchAccess.ensureAccess(
      authUser,
      branchId,
      TERMINAL_ADMIN_ROLES,
    );
    await this.load(branchId, terminalId);

    const charges = await this.prisma.terminalCharge.count({
      where: { terminalId },
    });

    if (charges > 0) {
      throw new ConflictException({
        message:
          'El terminal tiene cobros registrados. Desactivalo en vez de borrarlo.',
        code: 'TERMINAL_HAS_CHARGES',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.cardTerminal.delete({ where: { id: terminalId } });
      await this.audit.record(tx, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'CARD_TERMINAL_DELETED',
        entityType: 'CardTerminal',
        entityId: terminalId,
      });
    });
  }

  private async load(
    branchId: string,
    terminalId: string,
  ): Promise<CardTerminal> {
    const terminal = await this.prisma.cardTerminal.findFirst({
      where: { id: terminalId, branchId },
    });

    if (!terminal) {
      throw new NotFoundException('El terminal indicado no existe.');
    }

    return terminal;
  }

  private async assertNoActiveCharge(terminalId: string): Promise<void> {
    const active = await this.prisma.terminalCharge.findFirst({
      where: {
        terminalId,
        status: { in: ['PENDING', 'SENT', 'UNKNOWN'] },
      },
      select: { id: true },
    });

    if (active) {
      throw new ConflictException({
        message: 'El terminal tiene un cobro en curso. Resuelvelo primero.',
        code: 'TERMINAL_BUSY',
      });
    }
  }
}
