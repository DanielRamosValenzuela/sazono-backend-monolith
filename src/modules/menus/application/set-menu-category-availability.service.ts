import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { CACHE_STORE } from '../../../common/cache/cache-store';
import type { CacheStore } from '../../../common/cache/cache-store';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import {
  normalizeCategoryAvailability,
  parseStoredAvailability,
  type CategoryAvailability,
} from '../domain/availability-schedule';
import type {
  CategoryAvailabilityResponseDto,
  SetCategoryAvailabilityDto,
} from '../presentation/http/dto/menus.dto';
import { invalidateQrMenuCache } from './qr-menu-cache';

const REASON_MESSAGES = {
  ONLY_ONE_TIME:
    'Indica la hora de inicio y la de término, o ninguna de las dos.',
  SAME_TIME: 'La hora de inicio y la de término no pueden ser iguales.',
  NO_RESTRICTION:
    'La ventana debe limitar algo: elige días de la semana u horas.',
  FORMAT: 'La ventana horaria de la categoría no es válida.',
} as const;

const REASON_CODES = {
  ONLY_ONE_TIME: 'CATEGORY_AVAILABILITY_ONLY_ONE_TIME',
  SAME_TIME: 'CATEGORY_AVAILABILITY_SAME_TIME',
  NO_RESTRICTION: 'CATEGORY_AVAILABILITY_NO_RESTRICTION',
  FORMAT: 'CATEGORY_AVAILABILITY_INVALID',
} as const;

const toAuditValue = (availability: CategoryAvailability | null) => ({
  availability,
});

@Injectable()
export class SetMenuCategoryAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    @Inject(CACHE_STORE) private readonly cache: CacheStore,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuCategoryId: string,
    dto: SetCategoryAvailabilityDto,
  ): Promise<CategoryAvailabilityResponseDto> {
    const category = await this.prisma.menuCategory.findUnique({
      where: { id: menuCategoryId },
      select: {
        id: true,
        menuId: true,
        availability: true,
        menu: { select: { branchId: true, status: true } },
      },
    });

    if (!category) {
      throw new NotFoundException({
        message: 'La categoría indicada no existe.',
        code: 'MENU_CATEGORY_NOT_FOUND',
      });
    }

    const { branchId, status } = category.menu;

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      branchId,
      [Role.ADMIN],
    );

    if (status === MenuStatus.ARCHIVED) {
      throw new ConflictException({
        message:
          'No se puede cambiar la disponibilidad de una categoría de una carta archivada.',
        code: 'MENU_CATEGORY_MENU_ARCHIVED',
      });
    }

    const next = this.normalize(dto.availability);
    const previous = parseStoredAvailability(category.availability);
    const response = (availability: CategoryAvailability | null) => ({
      menuCategoryId,
      menuId: category.menuId,
      availability,
    });

    if (JSON.stringify(previous) === JSON.stringify(next)) {
      return response(previous);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.menuCategory.update({
        where: { id: menuCategoryId },
        data: {
          availability: next
            ? (next as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'MENU_CATEGORY_AVAILABILITY_CHANGED',
        entityType: 'MENU_CATEGORY',
        entityId: menuCategoryId,
        before: toAuditValue(previous),
        after: toAuditValue(next),
      });
    });

    await invalidateQrMenuCache(this.cache, branchId);

    return response(next);
  }

  private normalize(raw: unknown): CategoryAvailability | null {
    if (raw === null) {
      return null;
    }

    const result = normalizeCategoryAvailability(raw);

    if (!result.ok) {
      throw new BadRequestException({
        code: REASON_CODES[result.reason],
        message: REASON_MESSAGES[result.reason],
      });
    }

    return result.value;
  }
}
