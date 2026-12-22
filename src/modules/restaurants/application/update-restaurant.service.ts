import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { normalizeContactPhone } from '../../../common/validation/phone';
import { normalizeTaxId } from '../domain/country';
import type { RestaurantSummaryResponseDto } from '../presentation/http/dto/list-restaurants.dto';
import type { UpdateRestaurantDto } from '../presentation/http/dto/update-restaurant.dto';

export const BRANCH_QUOTA_BELOW_COUNT_CODE = 'BRANCH_QUOTA_BELOW_COUNT';

const AUDITED_SELECT = {
  name: true,
  legalName: true,
  taxId: true,
  contactPhone: true,
  businessActivity: true,
  legalAddress: true,
  legalCommune: true,
  legalCity: true,
  economicActivityCode: true,
  slug: true,
  branchQuota: true,
  defaultLanguage: true,
  timezone: true,
  currency: true,
  country: true,
  status: true,
} satisfies Prisma.RestaurantSelect;

export const AUDITED_FIELDS = Object.keys(AUDITED_SELECT) as Array<
  keyof typeof AUDITED_SELECT
>;

type AuditScalar = string | number | null;

@Injectable()
export class UpdateRestaurantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchTimezone: BranchTimezoneService,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    restaurantId: string,
    dto: UpdateRestaurantDto,
    actorPlatformAdminId: string,
  ): Promise<RestaurantSummaryResponseDto> {
    const data: Prisma.RestaurantUpdateInput = {};

    if (dto.name !== undefined) {
      data.name = dto.name;
    }

    if (dto.legalName !== undefined) {
      data.legalName = dto.legalName;
    }

    if (dto.taxId !== undefined) {
      data.taxId = dto.taxId?.trim() || null;
    }

    if (dto.country !== undefined) {
      data.country = dto.country;
    }

    if (dto.contactPhone !== undefined) {
      data.contactPhone = normalizeContactPhone(dto.contactPhone);
    }

    if (dto.businessActivity !== undefined) {
      data.businessActivity = dto.businessActivity?.trim() || null;
    }

    if (dto.legalAddress !== undefined) {
      data.legalAddress = dto.legalAddress?.trim() || null;
    }

    if (dto.legalCommune !== undefined) {
      data.legalCommune = dto.legalCommune?.trim() || null;
    }

    if (dto.legalCity !== undefined) {
      data.legalCity = dto.legalCity?.trim() || null;
    }

    if (dto.economicActivityCode !== undefined) {
      data.economicActivityCode = dto.economicActivityCode;
    }

    if (dto.slug !== undefined) {
      data.slug = dto.slug;
    }

    if (dto.branchQuota !== undefined) {
      data.branchQuota = dto.branchQuota;
    }

    if (dto.defaultLanguage !== undefined) {
      data.defaultLanguage = dto.defaultLanguage;
    }

    if (dto.timezone !== undefined) {
      data.timezone = dto.timezone;
    }

    if (dto.currency !== undefined) {
      data.currency = dto.currency;
    }

    if (dto.status !== undefined) {
      data.status = dto.status;
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException(
        'Debes enviar al menos un campo para actualizar.',
      );
    }

    const { branchQuota } = dto;
    let updatedRestaurant;

    try {
      updatedRestaurant = await this.prisma.$transaction(async (tx) => {
        if (branchQuota !== undefined) {
          await this.assertQuotaCoversBranches(tx, restaurantId, branchQuota);
        }

        const existing = await tx.restaurant.findUnique({
          where: {
            id: restaurantId,
          },
          select: AUDITED_SELECT,
        });

        if (!existing) {
          throw new NotFoundException({
            code: 'RESTAURANT_NOT_FOUND',
            message: 'El restaurante no existe.',
          });
        }

        const country = dto.country ?? existing.country;
        const countryChanged = country !== existing.country;
        const submittedTaxId =
          data.taxId === undefined && countryChanged
            ? existing.taxId
            : data.taxId;

        if (
          typeof submittedTaxId === 'string' &&
          (countryChanged || submittedTaxId !== existing.taxId)
        ) {
          const taxId = normalizeTaxId(country, submittedTaxId);

          if (taxId === null) {
            throw new BadRequestException(
              'El RUT no es valido: revisa el numero y el digito verificador.',
            );
          }

          data.taxId = taxId;
        }

        const updated = await this.persist(tx, restaurantId, data);
        const before: Record<string, AuditScalar> = {};
        const after: Record<string, AuditScalar> = {};

        for (const field of AUDITED_FIELDS) {
          const next = data[field] as AuditScalar | undefined;

          if (next !== undefined && next !== existing[field]) {
            before[field] = existing[field];
            after[field] = next;
          }
        }

        if (Object.keys(after).length > 0) {
          await this.auditService.record(tx, {
            restaurantId,
            branchId: null,
            actorStaffUserId: null,
            actorPlatformAdminId,
            actorRole: null,
            action: 'RESTAURANT_UPDATED',
            entityType: 'Restaurant',
            entityId: restaurantId,
            before,
            after,
          });
        }

        return updated;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Ese slug ya esta en uso por otro restaurante.',
        );
      }
      throw error;
    }

    if (dto.timezone !== undefined) {
      await this.branchTimezone.invalidateRestaurant(restaurantId);
    }

    return {
      restaurantId: updatedRestaurant.id,
      name: updatedRestaurant.name,
      legalName: updatedRestaurant.legalName,
      contactPhone: updatedRestaurant.contactPhone,
      slug: updatedRestaurant.slug,
      branchQuota: updatedRestaurant.branchQuota,
      status: updatedRestaurant.status,
      country: updatedRestaurant.country,
      currency: updatedRestaurant.currency,
      timezone: updatedRestaurant.timezone,
      defaultLanguage: updatedRestaurant.defaultLanguage,
      createdAt: updatedRestaurant.createdAt.toISOString(),
      branchCount: updatedRestaurant._count.branches,
      staffCount: updatedRestaurant._count.staffUsers,
    };
  }

  private persist(
    client: Pick<Prisma.TransactionClient, 'restaurant'>,
    restaurantId: string,
    data: Prisma.RestaurantUpdateInput,
  ) {
    return client.restaurant.update({
      where: {
        id: restaurantId,
      },
      data,
      include: {
        _count: {
          select: {
            branches: true,
            staffUsers: true,
          },
        },
      },
    });
  }

  private async assertQuotaCoversBranches(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    branchQuota: number,
  ): Promise<void> {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM restaurants WHERE id = ${restaurantId}::uuid FOR NO KEY UPDATE`,
    );

    const branchCount = await tx.branch.count({ where: { restaurantId } });

    if (branchQuota < branchCount) {
      throw new BadRequestException({
        message: `El cupo no puede ser menor que las sucursales existentes (${branchCount}).`,
        code: BRANCH_QUOTA_BELOW_COUNT_CODE,
        branchCount,
      });
    }
  }
}
