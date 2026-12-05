import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, PreparationStationStatus, Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessContext } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import {
  MAX_AUDITED_STATION_NAMES,
  type ImportContext,
  type ImportOptions,
  type ImportReport,
  type ImportSource,
} from '../domain/menu-transfer';
import type { MenuListItemResponseDto } from '../presentation/http/dto/menus.dto';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { planMenuImport } from './menu-transfer/plan-menu-import';
import { writeMenuImportPlan } from './menu-transfer/write-menu-import-plan';

export const MENU_IMPORT_INVALID_CODE = 'MENU_IMPORT_INVALID';
export const MENU_IMPORT_CONFLICT_CODE = 'MENU_IMPORT_CONFLICT';
export const MENU_IMPORT_TRANSACTION = { timeout: 30_000, maxWait: 10_000 };

const logger = new Logger('MenuTransfer');

export type LoadedImportContext = {
  context: ImportContext;
  restaurantId: string | null;
};

export type ImportApplied = ImportReport & { menu: MenuListItemResponseDto };

export type RunImportInput = {
  prisma: PrismaService;
  auditService: AuditService;
  access: BranchAccessContext;
  loaded: LoadedImportContext;
  document: unknown;
  source: ImportSource;
  options: ImportOptions;
  audit: {
    action: string;
    before?: Prisma.InputJsonValue;
    extraAfter?: Record<string, Prisma.InputJsonValue>;
  };
};

export async function loadImportContext(
  prisma: PrismaService,
  branchId: string,
  supabaseUrl: string | null,
): Promise<LoadedImportContext> {
  const [stations, rootGroups, branch] = await Promise.all([
    prisma.preparationStation.findMany({
      where: { branchId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, stationType: true, status: true },
    }),
    prisma.modifierGroup.findMany({
      where: { branchId, parentOptionId: null },
      include: MODIFIER_GROUP_TREE_INCLUDE,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.branch.findUnique({
      where: { id: branchId },
      select: { restaurantId: true },
    }),
  ]);

  return {
    context: { stations, rootGroups, supabaseUrl },
    restaurantId: branch?.restaurantId ?? null,
  };
}

function assertTargetIsUsable(input: RunImportInput): void {
  const { access, loaded, options } = input;

  if (loaded.restaurantId !== access.restaurantId) {
    throw new ForbiddenException(
      'No tienes permisos suficientes sobre esta sucursal.',
    );
  }

  if (
    options.defaultStationId !== null &&
    !loaded.context.stations.some(
      (station) =>
        station.id === options.defaultStationId &&
        station.status === PreparationStationStatus.ACTIVE,
    )
  ) {
    throw new BadRequestException({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      error: 'Bad Request',
      message: [
        'defaultStationId: la estación elegida no existe o no está activa en la sucursal de destino.',
      ],
      fields: [{ field: 'defaultStationId', constraints: ['isActiveStation'] }],
    });
  }
}

function importConflict(error: unknown): unknown {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === 'P2002' || error.code === 'P2003')
  ) {
    logger.warn(
      JSON.stringify({
        event: 'menu-import-conflict',
        code: error.code,
        target: error.meta?.target ?? null,
      }),
    );

    return new ConflictException({
      message:
        'Algo cambió mientras se importaba. Revisa el archivo e inténtalo de nuevo.',
      code: MENU_IMPORT_CONFLICT_CODE,
    });
  }

  return error;
}

function previewImportPlan(input: RunImportInput): ImportReport {
  assertTargetIsUsable(input);

  const { report } = planMenuImport({
    document: input.document,
    source: input.source,
    context: input.loaded.context,
    options: input.options,
  });

  logger.log(
    JSON.stringify({
      event: 'menu-import-preview',
      action: input.audit.action,
      branchId: input.access.branchId,
      staffUserId: input.access.staffUserId,
      items: report.summary.items,
      errors: report.totalErrors,
      warnings: report.totalWarnings,
    }),
  );

  return report;
}

async function applyImportPlan(input: RunImportInput): Promise<ImportApplied> {
  assertTargetIsUsable(input);

  const { report, plan } = planMenuImport({
    document: input.document,
    source: input.source,
    context: input.loaded.context,
    options: input.options,
  });

  if (!plan) {
    throw new UnprocessableEntityException({
      message: 'El archivo tiene errores. Corrígelos y revísalo de nuevo.',
      code: MENU_IMPORT_INVALID_CODE,
      report,
    });
  }

  const written = await input.prisma
    .$transaction(async (tx) => {
      const result = await writeMenuImportPlan(tx, plan, {
        branchId: input.access.branchId,
      });

      await input.auditService.record(tx, {
        restaurantId: input.access.restaurantId,
        branchId: input.access.branchId,
        actorStaffUserId: input.access.staffUserId,
        actorRole: Role.ADMIN,
        action: input.audit.action,
        entityType: 'Menu',
        entityId: result.menu.menuId,
        ...(input.audit.before === undefined
          ? {}
          : { before: input.audit.before }),
        after: {
          status: 'DRAFT',
          name: result.menu.name,
          version: result.version,
          categories: report.summary.categories,
          items: report.summary.items,
          groupsCreated: plan.groupsCreated,
          groupsReused: plan.groupsReused,
          stationsCreated: result.stationsCreated.slice(
            0,
            MAX_AUDITED_STATION_NAMES,
          ),
          imagesDropped: plan.imagesDropped,
          ...input.audit.extraAfter,
        },
      });

      return result;
    }, MENU_IMPORT_TRANSACTION)
    .catch((error: unknown) => {
      throw importConflict(error);
    });

  logger.log(
    JSON.stringify({
      event: 'menu-import-applied',
      action: input.audit.action,
      menuId: written.menu.menuId,
      branchId: input.access.branchId,
      staffUserId: input.access.staffUserId,
      version: written.version,
      items: report.summary.items,
      warnings: report.totalWarnings,
    }),
  );

  return { ...report, menu: written.menu };
}

export function runImportPlan(
  input: RunImportInput,
  mode: 'preview',
): ImportReport;
export function runImportPlan(
  input: RunImportInput,
  mode: 'apply',
): Promise<ImportApplied>;
export function runImportPlan(
  input: RunImportInput,
  mode: 'preview' | 'apply',
): ImportReport | Promise<ImportApplied> {
  return mode === 'preview' ? previewImportPlan(input) : applyImportPlan(input);
}
