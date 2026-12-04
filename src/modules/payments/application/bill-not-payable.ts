import { ConflictException } from '@nestjs/common';
import { BillStatus } from '@prisma/client';

export const BILL_NOT_PAYABLE_CODE = 'BILL_NOT_PAYABLE';

export function billNotPayableException(
  message = 'La cuenta indicada no admite pagos en su estado actual.',
): ConflictException {
  return new ConflictException({ message, code: BILL_NOT_PAYABLE_CODE });
}

export function isResolvedBillStatus(status: BillStatus): boolean {
  return status === BillStatus.ABANDONED || status === BillStatus.VOID;
}
