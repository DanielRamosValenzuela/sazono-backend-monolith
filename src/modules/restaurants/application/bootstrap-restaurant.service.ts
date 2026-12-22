import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { slugify } from '../../../common/slug/slugify';
import { normalizeContactPhone } from '../../../common/validation/phone';
import { DEFAULT_COUNTRY, normalizeTaxId } from '../domain/country';
import { isDuplicateEmailError } from '../../auth/application/auth-provider-errors';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type {
  AuthenticatedIdentity,
  AuthProvider,
} from '../../auth/application/ports/auth-provider.port';
import { Inject } from '@nestjs/common';
import {
  BootstrapRestaurantDto,
  BootstrapRestaurantResponseDto,
} from '../presentation/http/dto/bootstrap-restaurant.dto';

@Injectable()
export class BootstrapRestaurantService {
  private readonly logger = new Logger(BootstrapRestaurantService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
  ) {}

  async execute(
    dto: BootstrapRestaurantDto,
  ): Promise<BootstrapRestaurantResponseDto> {
    const country = dto.restaurant.country ?? DEFAULT_COUNTRY;
    const rawTaxId = dto.restaurant.taxId?.trim();
    const taxId = rawTaxId ? normalizeTaxId(country, rawTaxId) : null;

    if (rawTaxId && taxId === null) {
      throw new BadRequestException(
        'El RUT no es valido: revisa el numero y el digito verificador.',
      );
    }

    let authIdentity: AuthenticatedIdentity;
    try {
      authIdentity = await this.authProvider.createUser({
        email: dto.admin.email,
        password: dto.admin.password,
        emailConfirmed: true,
        userMetadata: {
          first_name: dto.admin.firstName,
          last_name: dto.admin.lastName,
          kind: 'staff_admin',
        },
      });
    } catch (error) {
      if (isDuplicateEmailError(error)) {
        throw new ConflictException(
          'Ya existe una cuenta con este correo. Usa otro correo para el primer administrador.',
        );
      }
      throw error;
    }

    try {
      const slug = await this.generateUniqueSlug(dto.restaurant.name);

      const result = await this.prisma.$transaction(async (tx) => {
        const restaurant = await tx.restaurant.create({
          data: {
            name: dto.restaurant.name,
            legalName: dto.restaurant.legalName,
            country,
            taxId,
            contactPhone: normalizeContactPhone(dto.restaurant.contactPhone),
            slug,
            branchQuota: dto.restaurant.branchQuota ?? 1,
            defaultLanguage: dto.restaurant.defaultLanguage,
            timezone: dto.restaurant.timezone,
            currency: dto.restaurant.currency,
          },
        });

        const staffUser = await tx.staffUser.create({
          data: {
            authUserId: authIdentity.authUserId,
            restaurantId: restaurant.id,
            firstName: dto.admin.firstName,
            lastName: dto.admin.lastName,
            status: 'ACTIVE',
          },
        });

        return { restaurant, staffUser };
      });

      return {
        restaurantId: result.restaurant.id,
        restaurantName: result.restaurant.name,
        restaurantSlug: result.restaurant.slug,
        branchQuota: result.restaurant.branchQuota,
        firstAdmin: {
          authUserId: authIdentity.authUserId,
          staffUserId: result.staffUser.id,
          email: authIdentity.email ?? dto.admin.email,
          firstName: result.staffUser.firstName,
          lastName: result.staffUser.lastName,
        },
      };
    } catch (error) {
      try {
        await this.authProvider.deleteUser(authIdentity.authUserId);
      } catch (cause) {
        this.logger.error(
          `No se pudo revertir la identidad ${authIdentity.authUserId}: ${String(cause)}`,
        );
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'Ya existe un restaurante con un nombre parecido. Inténtalo de nuevo.',
        );
      }

      throw error;
    }
  }

  private async generateUniqueSlug(name: string): Promise<string> {
    const base = slugify(name) || 'restaurante';
    const taken = new Set(
      (
        await this.prisma.restaurant.findMany({
          where: { slug: { startsWith: base } },
          select: { slug: true },
        })
      ).map((restaurant) => restaurant.slug),
    );

    let candidate = base;
    let suffix = 2;

    while (taken.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }

    return candidate;
  }
}
