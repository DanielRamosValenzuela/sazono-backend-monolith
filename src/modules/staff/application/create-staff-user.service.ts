import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  BranchRoleStatus,
  Prisma,
  Role,
  StaffUserStatus,
} from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  isClientProviderError,
  isDuplicateEmailError,
  isWeakPasswordError,
} from '../../auth/application/auth-provider-errors';
import { AUTH_PROVIDER } from '../../auth/application/ports/auth-provider.port';
import type { AuthProvider } from '../../auth/application/ports/auth-provider.port';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type {
  CreateStaffUserDto,
  StaffUserResponseDto,
} from '../presentation/http/dto/staff.dto';

type BranchRecord = {
  id: string;
  name: string;
};

const IDENTITY_ALREADY_STAFF_MESSAGE =
  'La identidad base ya tiene un perfil staff en este restaurante.';

@Injectable()
export class CreateStaffUserService {
  private readonly logger = new Logger(CreateStaffUserService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    @Inject(AUTH_PROVIDER)
    private readonly authProvider: AuthProvider,
    private readonly auditService: AuditService,
  ) {}

  async execute(
    authUser: JwtPayload,
    dto: CreateStaffUserDto,
  ): Promise<StaffUserResponseDto> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    if (context.adminBranchIds.size === 0) {
      throw new ForbiddenException(
        'Debes tener al menos un rol ADMIN para administrar usuarios internos.',
      );
    }

    const normalizedEmail = dto.email.trim().toLowerCase();
    const uniqueAssignments = this.getUniqueAssignments(dto.branchRoles);
    const branchIds = [
      ...new Set(uniqueAssignments.map((item) => item.branchId)),
    ];

    for (const branchId of branchIds) {
      if (!context.adminBranchIds.has(branchId)) {
        throw new ForbiddenException(
          'Solo puedes asignar roles sobre sucursales donde seas ADMIN.',
        );
      }
    }

    const branches = await this.prisma.branch.findMany({
      where: {
        id: {
          in: branchIds,
        },
        restaurantId: context.restaurantId,
      },
      select: {
        id: true,
        name: true,
      },
    });

    if (branches.length !== branchIds.length) {
      throw new BadRequestException({
        code: 'BRANCH_SCOPE_INVALID',
        message:
          'Una o mas sucursales no existen o no pertenecen al restaurante autenticado.',
      });
    }

    let authIdentity = await this.authProvider.findUserByEmail(normalizedEmail);
    let createdAuthUserId: string | null = null;

    if (!authIdentity) {
      if (!dto.password) {
        throw new BadRequestException(
          'Debes enviar password cuando el email aun no existe en la identidad base.',
        );
      }

      authIdentity = await this.createAuthIdentity(
        normalizedEmail,
        dto.password,
        dto,
      );
      createdAuthUserId = authIdentity.authUserId;
    } else {
      const platformAdmin = await this.prisma.platformAdmin.findFirst({
        where: { authUserId: authIdentity.authUserId },
        select: { id: true },
      });

      if (platformAdmin) {
        throw new ConflictException(IDENTITY_ALREADY_STAFF_MESSAGE);
      }
    }

    const existingStaffUser = await this.prisma.staffUser.findFirst({
      where: {
        authUserId: authIdentity.authUserId,
        restaurantId: context.restaurantId,
      },
    });

    if (existingStaffUser) {
      throw new ConflictException(IDENTITY_ALREADY_STAFF_MESSAGE);
    }

    try {
      const createdStaffUser = await this.prisma.$transaction(async (tx) => {
        const staffUser = await tx.staffUser.create({
          data: {
            authUserId: authIdentity.authUserId,
            restaurantId: context.restaurantId,
            firstName: dto.firstName,
            lastName: dto.lastName,
            status: StaffUserStatus.ACTIVE,
          },
        });

        await tx.staffUserBranchRole.createMany({
          data: uniqueAssignments.map((assignment) => ({
            staffUserId: staffUser.id,
            branchId: assignment.branchId,
            role: assignment.role,
            status: BranchRoleStatus.ACTIVE,
          })),
        });

        await this.auditService.record(tx, {
          restaurantId: context.restaurantId,
          branchId: null,
          actorStaffUserId: context.staffUserId,
          actorRole: Role.ADMIN,
          action: 'STAFF_CREATED',
          entityType: 'StaffUser',
          entityId: staffUser.id,
          after: {
            email: normalizedEmail,
            firstName: dto.firstName,
            lastName: dto.lastName,
            linkedExistingIdentity: createdAuthUserId === null,
            branchRoles: uniqueAssignments.map((assignment) => ({
              branchId: assignment.branchId,
              role: assignment.role,
            })),
          },
        });

        if (!createdAuthUserId) {
          await this.auditService.record(tx, {
            restaurantId: context.restaurantId,
            branchId: null,
            actorStaffUserId: context.staffUserId,
            actorRole: Role.ADMIN,
            action: 'STAFF_IDENTITY_LINKED',
            entityType: 'StaffUser',
            entityId: staffUser.id,
            after: {
              branchRoles: uniqueAssignments.map(({ branchId, role }) => ({
                branchId,
                role,
              })),
            },
          });
        }

        return tx.staffUser.findUniqueOrThrow({
          where: {
            id: staffUser.id,
          },
          include: {
            branchRoles: {
              where: {
                status: BranchRoleStatus.ACTIVE,
              },
              include: {
                branch: {
                  select: {
                    id: true,
                    name: true,
                  },
                },
              },
            },
          },
        });
      });

      return this.toResponse(createdStaffUser, normalizedEmail);
    } catch (error) {
      if (createdAuthUserId) {
        await this.rollbackCreatedIdentity(createdAuthUserId);
      }

      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(IDENTITY_ALREADY_STAFF_MESSAGE);
      }

      throw error;
    }
  }

  private async createAuthIdentity(
    email: string,
    password: string,
    dto: CreateStaffUserDto,
  ) {
    try {
      return await this.authProvider.createUser({
        email,
        password,
        emailConfirmed: true,
        userMetadata: {
          first_name: dto.firstName,
          last_name: dto.lastName,
          kind: 'staff_user',
        },
      });
    } catch (error) {
      if (isDuplicateEmailError(error)) {
        throw new ConflictException(IDENTITY_ALREADY_STAFF_MESSAGE);
      }

      if (isWeakPasswordError(error)) {
        throw new BadRequestException(
          'La contraseña no cumple los requisitos de seguridad. Usa al menos 8 caracteres y evita contraseñas comunes.',
        );
      }

      if (isClientProviderError(error)) {
        throw new BadRequestException(
          'No se pudo crear la cuenta con el correo y la contraseña entregados.',
        );
      }

      if (await this.identityExists(email)) {
        throw new ConflictException(IDENTITY_ALREADY_STAFF_MESSAGE);
      }

      throw error;
    }
  }

  private async rollbackCreatedIdentity(authUserId: string): Promise<void> {
    try {
      const linkedProfile = await this.prisma.staffUser.findFirst({
        where: { authUserId },
        select: { id: true },
      });

      if (linkedProfile) {
        return;
      }

      await this.authProvider.deleteUser(authUserId);
    } catch (cause) {
      this.logger.error(
        `No se pudo revertir la identidad ${authUserId}: ${String(cause)}`,
      );
    }
  }

  private async identityExists(email: string): Promise<boolean> {
    try {
      return (await this.authProvider.findUserByEmail(email)) !== null;
    } catch {
      return false;
    }
  }

  private getUniqueAssignments(
    branchRoles: CreateStaffUserDto['branchRoles'],
  ): CreateStaffUserDto['branchRoles'] {
    const seen = new Set<string>();

    return branchRoles.filter((branchRole) => {
      const key = `${branchRole.branchId}:${branchRole.role}`;

      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  }

  private toResponse(
    staffUser: {
      id: string;
      authUserId: string;
      restaurantId: string;
      firstName: string;
      lastName: string;
      status: StaffUserStatus;
      branchRoles: Array<{
        branchId: string;
        role: Role;
        branch: BranchRecord;
      }>;
    },
    email: string,
  ): StaffUserResponseDto {
    return {
      staffUserId: staffUser.id,
      authUserId: staffUser.authUserId,
      restaurantId: staffUser.restaurantId,
      email,
      firstName: staffUser.firstName,
      lastName: staffUser.lastName,
      status: staffUser.status,
      branchRoles: staffUser.branchRoles.map((branchRole) => ({
        branchId: branchRole.branchId,
        branchName: branchRole.branch.name,
        role: branchRole.role,
      })),
    };
  }
}
