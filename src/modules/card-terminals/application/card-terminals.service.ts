import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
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
import { MercadoPagoPointAdapter } from '../infrastructure/mercado-pago-point.adapter';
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
    private readonly pointAdapter: MercadoPagoPointAdapter,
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

    const externalId = dto.externalId?.trim() || null;
    const config = sanitizeTerminalConfig(dto.config);

    this.terminalsConfig.assertTestModeAllowed(config.testMode);

    await this.assertLiveTerminalKnown(
      context.restaurantId,
      dto.adapter,
      externalId,
      config,
    );

    try {
      const terminal = await this.prisma.$transaction(async (tx) => {
        const created = await tx.cardTerminal.create({
          data: {
            branchId,
            name,
            adapter: dto.adapter,
            externalId,
            config,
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

    if (dto.config !== undefined) {
      this.terminalsConfig.assertTestModeAllowed(
        sanitizeTerminalConfig(dto.config).testMode,
      );
    }

    if (dto.externalId !== undefined || dto.config !== undefined) {
      await this.assertLiveTerminalKnown(
        context.restaurantId,
        existing.adapter,
        dto.externalId !== undefined
          ? dto.externalId.trim() || null
          : existing.externalId,
        dto.config !== undefined
          ? sanitizeTerminalConfig(dto.config)
          : (existing.config as Record<string, unknown>),
      );
    }

    const applied = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.externalId !== undefined
        ? { externalId: dto.externalId.trim() || null }
        : {}),
      ...(dto.config !== undefined
        ? { config: sanitizeTerminalConfig(dto.config) }
        : {}),
      ...(dto.active !== undefined ? { active: dto.active } : {}),
    };

    try {
      const terminal = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.cardTerminal.update({
          where: { id: terminalId },
          data: applied,
        });

        await this.audit.record(tx, {
          restaurantId: context.restaurantId,
          branchId,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'CARD_TERMINAL_UPDATED',
          entityType: 'CardTerminal',
          entityId: terminalId,
          after: applied,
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

  private async assertLiveTerminalKnown(
    restaurantId: string,
    adapter: CardTerminalAdapter,
    externalId: string | null,
    config: Record<string, unknown>,
  ): Promise<void> {
    if (
      adapter !== CardTerminalAdapter.MERCADO_PAGO_POINT ||
      !externalId ||
      config.testMode === true
    ) {
      return;
    }

    const exists = await this.pointAdapter.terminalExists(
      restaurantId,
      externalId,
    );

    if (exists === true) {
      return;
    }

    if (exists === false) {
      throw new UnprocessableEntityException({
        message:
          'Mercado Pago no reconoce ese ID de terminal en tu cuenta. Revisa que esté bien escrito y que el terminal esté vinculado a tu cuenta de Mercado Pago.',
        code: 'TERMINAL_EXTERNAL_ID_UNKNOWN',
      });
    }

    throw new ServiceUnavailableException({
      message:
        'No pudimos consultar tus terminales en Mercado Pago, así que no se puede verificar el ID. Revisa que la cuenta de Mercado Pago esté conectada e inténtalo de nuevo.',
      code: 'TERMINAL_PROVIDER_UNAVAILABLE',
      retryAfterSeconds: 10,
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
      throw new NotFoundException({
        code: 'TERMINAL_NOT_FOUND',
        message: 'El terminal indicado no existe.',
      });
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
