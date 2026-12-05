import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { BranchFloorSettingsService } from '../../../common/branch-access/branch-floor-settings.service';
import { BranchTimezoneService } from '../../../common/branch-access/branch-timezone.service';
import { QR_ORDERING_ENABLED_DEFAULT } from '../../floor/domain/qr-branch-availability';
import {
  normalizeOpeningHours,
  parseStoredOpeningHours,
  type OpeningWindow,
} from '../../menus/domain/availability-schedule';
import { mapBranchToResponse } from './branch-mapper';
import { BranchTipConfigService } from './branch-tip-config.service';
import type { TipConfig } from './branch-tip-config.service';
import type {
  BranchResponseDto,
  UpdateBranchDto,
} from '../presentation/http/dto/branch.dto';

const OPENING_HOURS_ERRORS = {
  EMPTY: {
    code: 'OPENING_HOURS_EMPTY',
    message:
      'El horario de atención no puede estar vacío. Para cerrar los pedidos por QR usa el interruptor.',
  },
  TOO_MANY_PER_DAY: {
    code: 'OPENING_HOURS_TOO_MANY_PER_DAY',
    message: 'Un día admite como máximo 4 franjas horarias.',
  },
  SAME_TIME: {
    code: 'OPENING_HOURS_SAME_TIME',
    message: 'La hora de apertura y la de cierre no pueden ser iguales.',
  },
  OVERLAP: {
    code: 'OPENING_HOURS_OVERLAP',
    message: 'Hay franjas horarias que se traslapan.',
  },
  FORMAT: {
    code: 'OPENING_HOURS_INVALID',
    message: 'El horario de atención no es válido.',
  },
} as const;

@Injectable()
export class UpdateBranchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly branchAccessService: BranchAccessService,
    private readonly auditService: AuditService,
    private readonly branchFloorSettings: BranchFloorSettingsService,
    private readonly branchTimezone: BranchTimezoneService,
    private readonly branchTipConfigService: BranchTipConfigService,
  ) {}

  async execute(
    authUser: JwtPayload,
    branchId: string,
    dto: UpdateBranchDto,
  ): Promise<BranchResponseDto> {
    const context = await this.branchAccessService.getStaffContext(authUser);

    const hasChanges =
      dto.name !== undefined ||
      dto.address !== undefined ||
      dto.status !== undefined ||
      dto.settings !== undefined;

    if (!hasChanges) {
      throw new BadRequestException(
        'Debes enviar al menos un campo para actualizar.',
      );
    }

    const branch = await this.prisma.branch.findFirst({
      where: {
        id: branchId,
        restaurantId: context.restaurantId,
      },
      select: {
        id: true,
      },
    });

    if (!branch) {
      throw new NotFoundException(
        'La sucursal no existe en el restaurante autenticado.',
      );
    }

    if (!context.adminBranchIds.has(branchId)) {
      throw new ForbiddenException(
        'Debes tener rol ADMIN en la sucursal para actualizarla.',
      );
    }

    const tipPatch = {
      tipDefaultPercent: dto.settings?.tipDefaultPercent,
      tipPresets: dto.settings?.tipPresets,
    };
    const tipTouched =
      tipPatch.tipDefaultPercent !== undefined ||
      tipPatch.tipPresets !== undefined;
    let tipBefore: TipConfig | null = null;

    if (tipTouched) {
      await this.branchTipConfigService.ensureWritable();
      tipBefore = await this.branchTipConfigService.readOne(branchId);
    }

    let openingHoursNext: OpeningWindow[] | null | undefined;

    if (dto.settings?.openingHours !== undefined) {
      if (dto.settings.openingHours === null) {
        openingHoursNext = null;
      } else {
        const normalized = normalizeOpeningHours(dto.settings.openingHours);

        if (!normalized.ok) {
          throw new BadRequestException(
            OPENING_HOURS_ERRORS[normalized.reason],
          );
        }

        openingHoursNext = normalized.value;
      }
    }

    const updatedBranch = await this.prisma.$transaction(async (tx) => {
      const data: Prisma.BranchUpdateInput = {};

      if (dto.name !== undefined) {
        data.name = dto.name;
      }

      if (dto.address !== undefined) {
        data.address = dto.address;
      }

      if (dto.status !== undefined) {
        data.status = dto.status;
      }

      if (Object.keys(data).length > 0) {
        await tx.branch.update({
          where: {
            id: branchId,
          },
          data,
        });
      }

      if (dto.settings !== undefined) {
        const settingsUpdate: Prisma.BranchSettingsUpdateInput = {};

        if (dto.settings.qrOrderingEnabled !== undefined) {
          settingsUpdate.qrOrderingEnabled = dto.settings.qrOrderingEnabled;
        }

        if (dto.settings.qrPaymentMode !== undefined) {
          settingsUpdate.qrPaymentMode = dto.settings.qrPaymentMode;
        }

        if (dto.settings.splitBillEnabled !== undefined) {
          settingsUpdate.splitBillEnabled = dto.settings.splitBillEnabled;
        }

        if (dto.settings.partialDeliveryEnabled !== undefined) {
          settingsUpdate.partialDeliveryEnabled =
            dto.settings.partialDeliveryEnabled;
        }

        if (dto.settings.autoDeliverAfterMinutes !== undefined) {
          settingsUpdate.autoDeliverAfterMinutes =
            dto.settings.autoDeliverAfterMinutes;
        }

        if (dto.settings.tableAssignmentEnabled !== undefined) {
          settingsUpdate.tableAssignmentEnabled =
            dto.settings.tableAssignmentEnabled;
        }

        if (dto.settings.cashierRefundLimit !== undefined) {
          settingsUpdate.cashierRefundLimit = dto.settings.cashierRefundLimit;
        }

        if (dto.settings.refundTipDefault !== undefined) {
          settingsUpdate.refundTipDefault = dto.settings.refundTipDefault;
        }

        if (dto.settings.discountApprovalPercent !== undefined) {
          settingsUpdate.discountApprovalPercent =
            dto.settings.discountApprovalPercent;
        }

        if (dto.settings.discountApprovalAmount !== undefined) {
          settingsUpdate.discountApprovalAmount =
            dto.settings.discountApprovalAmount;
        }

        if (dto.settings.requireOpenCashSession !== undefined) {
          settingsUpdate.requireOpenCashSession =
            dto.settings.requireOpenCashSession;
        }

        if (dto.settings.businessDayStartHour !== undefined) {
          settingsUpdate.businessDayStartHour =
            dto.settings.businessDayStartHour;
        }

        const openingHoursValue =
          openingHoursNext === undefined
            ? undefined
            : openingHoursNext === null
              ? Prisma.DbNull
              : (openingHoursNext as unknown as Prisma.InputJsonValue);

        if (openingHoursValue !== undefined) {
          settingsUpdate.openingHours = openingHoursValue;
        }

        const openingHoursBefore =
          openingHoursValue !== undefined
            ? await tx.branchSettings.findUnique({
                where: { branchId },
                select: { openingHours: true },
              })
            : null;

        const cashSettingsTouched =
          dto.settings.requireOpenCashSession !== undefined;
        const cashSettingsBefore = cashSettingsTouched
          ? await tx.branchSettings.findUnique({
              where: { branchId },
              select: { requireOpenCashSession: true },
            })
          : null;

        const discountSettingsTouched =
          dto.settings.discountApprovalPercent !== undefined ||
          dto.settings.discountApprovalAmount !== undefined;
        const discountSettingsBefore = discountSettingsTouched
          ? await tx.branchSettings.findUnique({
              where: { branchId },
              select: {
                discountApprovalPercent: true,
                discountApprovalAmount: true,
              },
            })
          : null;

        const refundSettingsTouched =
          dto.settings.cashierRefundLimit !== undefined ||
          dto.settings.refundTipDefault !== undefined;
        const refundSettingsBefore = refundSettingsTouched
          ? await tx.branchSettings.findUnique({
              where: { branchId },
              select: { cashierRefundLimit: true, refundTipDefault: true },
            })
          : null;

        const savedSettings = await tx.branchSettings.upsert({
          where: {
            branchId,
          },
          update: settingsUpdate,
          create: {
            branchId,
            qrOrderingEnabled:
              dto.settings.qrOrderingEnabled ?? QR_ORDERING_ENABLED_DEFAULT,
            qrPaymentMode: dto.settings.qrPaymentMode ?? 'prepaid_order',
            splitBillEnabled: dto.settings.splitBillEnabled ?? true,
            partialDeliveryEnabled: dto.settings.partialDeliveryEnabled ?? true,
            autoDeliverAfterMinutes:
              dto.settings.autoDeliverAfterMinutes ?? null,
            tableAssignmentEnabled:
              dto.settings.tableAssignmentEnabled ?? false,
            cashierRefundLimit: dto.settings.cashierRefundLimit ?? null,
            refundTipDefault: dto.settings.refundTipDefault ?? false,
            ...(dto.settings.discountApprovalPercent !== undefined
              ? {
                  discountApprovalPercent: dto.settings.discountApprovalPercent,
                }
              : {}),
            ...(dto.settings.discountApprovalAmount !== undefined
              ? { discountApprovalAmount: dto.settings.discountApprovalAmount }
              : {}),
            ...(dto.settings.requireOpenCashSession !== undefined
              ? { requireOpenCashSession: dto.settings.requireOpenCashSession }
              : {}),
            ...(dto.settings.businessDayStartHour !== undefined
              ? { businessDayStartHour: dto.settings.businessDayStartHour }
              : {}),
            ...(openingHoursValue !== undefined
              ? { openingHours: openingHoursValue }
              : {}),
          },
        });

        if (openingHoursValue !== undefined) {
          const before = {
            openingHours: parseStoredOpeningHours(
              openingHoursBefore?.openingHours,
            ),
          };
          const after = {
            openingHours: parseStoredOpeningHours(savedSettings.openingHours),
          };

          if (JSON.stringify(before) !== JSON.stringify(after)) {
            await this.auditService.record(tx, {
              restaurantId: context.restaurantId,
              branchId,
              actorStaffUserId: context.staffUserId,
              actorRole: Role.ADMIN,
              action: 'BRANCH_OPENING_HOURS_CHANGED',
              entityType: 'BranchSettings',
              entityId: branchId,
              before,
              after,
            });
          }
        }

        if (tipTouched) {
          await this.branchTipConfigService.write(tx, branchId, tipPatch);
          await this.auditService.record(tx, {
            restaurantId: context.restaurantId,
            branchId,
            actorStaffUserId: context.staffUserId,
            actorRole: Role.ADMIN,
            action: 'BRANCH_TIP_SETTINGS_CHANGED',
            entityType: 'BranchSettings',
            entityId: branchId,
            before: tipBefore ?? undefined,
            after: {
              ...(tipBefore ?? {}),
              ...(tipPatch.tipDefaultPercent !== undefined
                ? { tipDefaultPercent: tipPatch.tipDefaultPercent }
                : {}),
              ...(tipPatch.tipPresets !== undefined
                ? { tipPresets: tipPatch.tipPresets }
                : {}),
            },
          });
        }

        if (cashSettingsTouched) {
          const before = {
            requireOpenCashSession:
              cashSettingsBefore?.requireOpenCashSession ?? false,
          };
          const after = {
            requireOpenCashSession: savedSettings.requireOpenCashSession,
          };

          if (JSON.stringify(before) !== JSON.stringify(after)) {
            await this.auditService.record(tx, {
              restaurantId: context.restaurantId,
              branchId,
              actorStaffUserId: context.staffUserId,
              actorRole: Role.ADMIN,
              action: 'BRANCH_CASH_SETTINGS_CHANGED',
              entityType: 'BranchSettings',
              entityId: branchId,
              before,
              after,
            });
          }
        }

        if (discountSettingsTouched) {
          const toDiscountJson = (
            value: {
              discountApprovalPercent: Prisma.Decimal | null;
              discountApprovalAmount: Prisma.Decimal | null;
            } | null,
          ) => ({
            discountApprovalPercent:
              value?.discountApprovalPercent?.toString() ?? null,
            discountApprovalAmount:
              value?.discountApprovalAmount?.toString() ?? null,
          });
          const before = toDiscountJson(discountSettingsBefore);
          const after = toDiscountJson(savedSettings);

          if (JSON.stringify(before) !== JSON.stringify(after)) {
            await this.auditService.record(tx, {
              restaurantId: context.restaurantId,
              branchId,
              actorStaffUserId: context.staffUserId,
              actorRole: Role.ADMIN,
              action: 'BRANCH_DISCOUNT_SETTINGS_CHANGED',
              entityType: 'BranchSettings',
              entityId: branchId,
              before,
              after,
            });
          }
        }

        if (refundSettingsTouched) {
          const toJson = (
            value: {
              cashierRefundLimit: Prisma.Decimal | null;
              refundTipDefault: boolean;
            } | null,
          ) => ({
            cashierRefundLimit: value?.cashierRefundLimit?.toString() ?? null,
            refundTipDefault: value?.refundTipDefault ?? false,
          });
          const before = toJson(refundSettingsBefore);
          const after = toJson(savedSettings);

          if (JSON.stringify(before) !== JSON.stringify(after)) {
            await this.auditService.record(tx, {
              restaurantId: context.restaurantId,
              branchId,
              actorStaffUserId: context.staffUserId,
              actorRole: Role.ADMIN,
              action: 'BRANCH_REFUND_SETTINGS_CHANGED',
              entityType: 'BranchSettings',
              entityId: branchId,
              before,
              after,
            });
          }
        }
      }

      return tx.branch.findUniqueOrThrow({
        where: {
          id: branchId,
        },
        include: {
          settings: true,
        },
      });
    });

    if (dto.settings !== undefined) {
      await Promise.all([
        this.branchFloorSettings.invalidate(branchId),
        this.branchTimezone.invalidateBranch(branchId),
      ]);
    }

    if (dto.status !== undefined) {
      await this.branchAccessService.invalidateRestaurant(context.restaurantId);
    }

    return mapBranchToResponse(
      updatedBranch,
      await this.branchTipConfigService.readOne(branchId),
    );
  }
}
