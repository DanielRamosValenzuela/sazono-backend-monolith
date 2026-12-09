import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MenuStatus, PreparationStationStatus, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { mapPreparationStation } from './menu-mapper';
import type {
  PreparationStationResponseDto,
  UpdatePreparationStationDto,
} from '../presentation/http/dto/menus.dto';

const STATION_IN_USE_SAMPLE = 5;

@Injectable()
export class UpdatePreparationStationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    preparationStationId: string,
    dto: UpdatePreparationStationDto,
  ): Promise<PreparationStationResponseDto> {
    const station = await this.prisma.preparationStation.findUnique({
      where: {
        id: preparationStationId,
      },
    });

    if (!station) {
      throw new NotFoundException({
        message: 'La estación indicada no existe.',
        code: 'PREPARATION_STATION_NOT_FOUND',
      });
    }

    const context = await this.branchAccessService.ensureAccess(
      authUser,
      station.branchId,
      [Role.ADMIN],
    );

    if (
      dto.status === PreparationStationStatus.INACTIVE &&
      station.status !== PreparationStationStatus.INACTIVE &&
      dto.confirm !== true
    ) {
      await this.ensureNotInUse(station.id);
    }

    const normalizedName = dto.name?.trim();

    if (normalizedName) {
      const existingStation = await this.prisma.preparationStation.findFirst({
        where: {
          branchId: station.branchId,
          id: {
            not: station.id,
          },
          name: {
            equals: normalizedName,
            mode: 'insensitive',
          },
        },
      });

      if (existingStation) {
        throw new ConflictException(
          'Ya existe una estacion con ese nombre en la sucursal.',
        );
      }
    }

    const updatedStation = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.preparationStation.update({
        where: {
          id: station.id,
        },
        data: {
          ...(normalizedName ? { name: normalizedName } : {}),
          ...(dto.stationType ? { stationType: dto.stationType } : {}),
          ...(dto.status ? { status: dto.status } : {}),
        },
      });

      await this.auditService.record(tx, {
        restaurantId: context.restaurantId,
        branchId: station.branchId,
        actorStaffUserId: context.staffUserId,
        actorRole: Role.ADMIN,
        action: 'PREPARATION_STATION_UPDATED',
        entityType: 'PreparationStation',
        entityId: station.id,
        before: {
          name: station.name,
          stationType: station.stationType,
          status: station.status,
        },
        after: {
          name: updated.name,
          stationType: updated.stationType,
          status: updated.status,
        },
      });

      return updated;
    });

    return mapPreparationStation(updatedStation);
  }

  private async ensureNotInUse(preparationStationId: string): Promise<void> {
    const items = await this.prisma.menuItem.findMany({
      where: {
        preparationStationId,
        isAvailable: true,
        menuCategory: { menu: { status: MenuStatus.PUBLISHED } },
      },
      select: { name: true },
      orderBy: { name: 'asc' },
    });

    if (items.length > 0) {
      throw new ConflictException({
        message: `Esta estación se usa en ${items.length} producto(s) de la carta publicada. Si la desactivas, dejarán de poder pedirse hasta que la reactives.`,
        code: 'STATION_IN_USE',
        count: items.length,
        items: items.slice(0, STATION_IN_USE_SAMPLE).map((item) => item.name),
      });
    }
  }
}
