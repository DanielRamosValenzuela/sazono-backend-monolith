import type { Branch, BranchSettings } from '@prisma/client';
import { isQrOrderingEnabled } from '../../floor/domain/qr-branch-availability';
import { parseStoredOpeningHours } from '../../menus/domain/availability-schedule';
import type { BranchResponseDto } from '../presentation/http/dto/branch.dto';
import type { TipConfig } from './branch-tip-config.service';

type BranchWithSettings = Branch & {
  settings: BranchSettings | null;
};

export function mapBranchToResponse(
  branch: BranchWithSettings,
  tipConfig: TipConfig | null = null,
): BranchResponseDto {
  return {
    branchId: branch.id,
    restaurantId: branch.restaurantId,
    name: branch.name,
    address: branch.address,
    status: branch.status,
    settings: {
      qrOrderingEnabled: isQrOrderingEnabled(branch.settings),
      qrPaymentMode: branch.settings?.qrPaymentMode ?? 'prepaid_order',
      splitBillEnabled: branch.settings?.splitBillEnabled ?? true,
      partialDeliveryEnabled: branch.settings?.partialDeliveryEnabled ?? true,
      autoDeliverAfterMinutes: branch.settings?.autoDeliverAfterMinutes ?? null,
      tableAssignmentEnabled: branch.settings?.tableAssignmentEnabled ?? false,
      cashierRefundLimit:
        branch.settings?.cashierRefundLimit?.toString() ?? null,
      refundTipDefault: branch.settings?.refundTipDefault ?? false,
      discountApprovalPercent: branch.settings
        ? (branch.settings.discountApprovalPercent?.toString() ?? null)
        : '10',
      discountApprovalAmount:
        branch.settings?.discountApprovalAmount?.toString() ?? null,
      requireOpenCashSession: branch.settings?.requireOpenCashSession ?? false,
      businessDayStartHour: branch.settings?.businessDayStartHour ?? 4,
      openingHours: parseStoredOpeningHours(branch.settings?.openingHours),
      ...(tipConfig ?? {}),
    },
  };
}
