import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, Role, type ReportSavedView } from '@prisma/client';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  MAX_SAVED_VIEWS,
  MAX_SAVED_VIEW_LIST,
  nameKeyOf,
  normalizeSavedViewFilters,
  type SavedViewSortField,
  type SavedViewTab,
} from './saved-view-filters';
import type { SortDirection } from './report-types';

const VIEW_ROLES: Role[] = [Role.ADMIN, Role.SUPERVISOR, Role.CASHIER];
const DEFAULT_SORT: SavedViewSort = { field: 'date', direction: 'desc' };
const IMPORT_STEP_MS = 1000;
const MISSING_TABLE_PATTERN = /report_saved_views/;
const MISSING_RELATION_PATTERN = /does not exist/i;

type SavedViewSort = { field: SavedViewSortField; direction: SortDirection };

export type SavedViewInput = {
  name: string;
  tab?: SavedViewTab | null;
  filters: unknown;
  sort?: SavedViewSort | null;
};

export type SavedViewResponse = {
  id: string;
  name: string;
  tab: SavedViewTab | null;
  filters: Record<string, string>;
  sort: SavedViewSort;
  createdAt: string;
  updatedAt: string;
};

export type SavedViewsListResponse = {
  views: SavedViewResponse[];
  limit: number;
};

export type SavedViewSaveResponse = {
  view: SavedViewResponse;
  replaced: boolean;
};

export type SavedViewsImportResponse = SavedViewsListResponse & {
  imported: number;
  skipped: number;
};

function toResponse(row: ReportSavedView): SavedViewResponse {
  return {
    id: row.id,
    name: row.name,
    tab: row.tab as SavedViewTab | null,
    filters: row.filters as Record<string, string>,
    sort: row.sort as SavedViewSort,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function byRecency(left: ReportSavedView, right: ReportSavedView): number {
  const delta = right.updatedAt.getTime() - left.updatedAt.getTime();

  if (delta !== 0) {
    return delta;
  }

  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

function isMissingTable(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
    return false;
  }

  if (error.code === 'P2021') {
    return true;
  }

  return (
    error.code === 'P2010' &&
    MISSING_TABLE_PATTERN.test(error.message) &&
    MISSING_RELATION_PATTERN.test(error.message)
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class SavedViewsService {
  private readonly logger = new Logger(SavedViewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async list(
    authUser: JwtPayload,
    branchId: string,
  ): Promise<SavedViewsListResponse> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      VIEW_ROLES,
    );
    const rows = await this.guard(() =>
      this.prisma.reportSavedView.findMany({
        where: { staffUserId: context.staffUserId, branchId },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: MAX_SAVED_VIEW_LIST,
      }),
    );

    return { views: rows.map(toResponse), limit: MAX_SAVED_VIEWS };
  }

  async save(
    authUser: JwtPayload,
    branchId: string,
    input: SavedViewInput,
  ): Promise<SavedViewSaveResponse> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      VIEW_ROLES,
    );
    const { staffUserId } = context;
    const name = input.name.trim();
    const nameKey = nameKeyOf(name);
    const existing = await this.guard(() =>
      this.prisma.reportSavedView.findMany({
        where: { staffUserId, branchId },
        select: { nameKey: true },
        take: MAX_SAVED_VIEW_LIST,
      }),
    );
    const replaced = existing.some((row) => row.nameKey === nameKey);

    if (!replaced && existing.length >= MAX_SAVED_VIEWS) {
      throw new ConflictException({
        code: 'REPORT_VIEW_LIMIT_REACHED',
        message:
          'Llegaste al máximo de 20 vistas guardadas. Elimina una para guardar otra.',
        limit: MAX_SAVED_VIEWS,
      });
    }

    const data = {
      name,
      tab: input.tab ?? null,
      filters: normalizeSavedViewFilters(input.filters) ?? {},
      sort: input.sort ?? DEFAULT_SORT,
    };
    const upsert = () =>
      this.prisma.reportSavedView.upsert({
        where: {
          staffUserId_branchId_nameKey: { staffUserId, branchId, nameKey },
        },
        create: { ...data, staffUserId, branchId, nameKey },
        update: data,
      });
    const row = await this.guard(async () => {
      try {
        return await upsert();
      } catch (error) {
        if (isUniqueViolation(error)) {
          return upsert();
        }

        throw error;
      }
    });

    return { view: toResponse(row), replaced };
  }

  async import(
    authUser: JwtPayload,
    branchId: string,
    views: SavedViewInput[],
  ): Promise<SavedViewsImportResponse> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      VIEW_ROLES,
    );
    const { staffUserId } = context;
    const existing = await this.guard(() =>
      this.prisma.reportSavedView.findMany({
        where: { staffUserId, branchId },
        take: MAX_SAVED_VIEW_LIST,
      }),
    );
    const taken = new Set(existing.map((row) => row.nameKey));
    const quota = Math.max(0, MAX_SAVED_VIEWS - existing.length);
    const base = Date.now();
    const data: Prisma.ReportSavedViewCreateManyInput[] = [];

    for (const view of views) {
      const name = view.name.trim();
      const nameKey = nameKeyOf(name);

      if (taken.has(nameKey)) {
        continue;
      }

      taken.add(nameKey);

      if (data.length >= quota) {
        continue;
      }

      data.push({
        staffUserId,
        branchId,
        name,
        nameKey,
        tab: view.tab ?? null,
        filters: normalizeSavedViewFilters(view.filters) ?? {},
        sort: view.sort ?? DEFAULT_SORT,
        updatedAt: new Date(base - data.length * IMPORT_STEP_MS),
      });
    }

    const created =
      data.length === 0
        ? []
        : await this.guard(() =>
            this.prisma.reportSavedView.createManyAndReturn({
              data,
              skipDuplicates: true,
            }),
          );
    const skipped = views.length - created.length;

    this.logger.debug(
      `saved views import restaurant=${context.restaurantId} branch=${branchId} staff=${staffUserId} imported=${created.length} skipped=${skipped}`,
    );

    return {
      imported: created.length,
      skipped,
      views: [...existing, ...created]
        .sort(byRecency)
        .slice(0, MAX_SAVED_VIEW_LIST)
        .map(toResponse),
      limit: MAX_SAVED_VIEWS,
    };
  }

  async remove(
    authUser: JwtPayload,
    branchId: string,
    viewId: string,
  ): Promise<void> {
    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      VIEW_ROLES,
    );
    const result = await this.guard(() =>
      this.prisma.reportSavedView.deleteMany({
        where: { id: viewId, staffUserId: context.staffUserId, branchId },
      }),
    );

    if (result.count === 0) {
      throw new NotFoundException({
        code: 'REPORT_VIEW_NOT_FOUND',
        message: 'La vista indicada no existe.',
      });
    }
  }

  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (isMissingTable(error)) {
        this.logger.warn(
          `report_saved_views unavailable (${(error as Prisma.PrismaClientKnownRequestError).code})`,
        );

        throw new ServiceUnavailableException({
          code: 'REPORT_VIEWS_UNAVAILABLE',
          message:
            'Las vistas guardadas todavía no están disponibles en este servidor.',
        });
      }

      throw error;
    }
  }
}
