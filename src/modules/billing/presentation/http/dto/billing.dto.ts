import { ApiProperty } from '@nestjs/swagger';
import { BillStatus, TableSessionStatus } from '@prisma/client';
import { ActiveBillSplitSummaryResponseDto } from '../../../../payments/presentation/http/dto/diner-split.dto';

export class BillResponseDto {
  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  status!: BillStatus;

  @ApiProperty({ example: '0' })
  subtotalAmount!: string;

  @ApiProperty({ example: '0' })
  taxAmount!: string;

  @ApiProperty({ example: '0' })
  discountAmount!: string;

  @ApiProperty({ example: '0', description: 'subtotal - descuento' })
  consumptionAmount!: string;

  @ApiProperty({ example: '0' })
  tipAmount!: string;

  @ApiProperty({ example: '0' })
  totalAmount!: string;

  @ApiProperty({ example: '0' })
  remainingAmount!: string;

  @ApiProperty()
  openedAt!: string;

  @ApiProperty({ nullable: true, required: false })
  closedAt!: string | null;

  @ApiProperty({ nullable: true, required: false })
  closeReason!: string | null;

  @ApiProperty({
    type: ActiveBillSplitSummaryResponseDto,
    nullable: true,
    description:
      'Resumen de la división de cuenta en curso (null si no hay o la cuenta ya no admite pagos).',
  })
  activeSplit!: ActiveBillSplitSummaryResponseDto | null;
}

export class BranchOpenBillResponseDto {
  @ApiProperty({ format: 'uuid' })
  tableId!: string;

  @ApiProperty({ example: 'M01' })
  tableCode!: string;

  @ApiProperty({ example: false })
  isCounter!: boolean;

  @ApiProperty({ nullable: true, example: 12 })
  ticketNumber!: number | null;

  @ApiProperty({ nullable: true, example: 'Ana' })
  customerLabel!: string | null;

  @ApiProperty()
  tableName!: string;

  @ApiProperty({ format: 'uuid' })
  tableSessionId!: string;

  @ApiProperty({ enum: TableSessionStatus, enumName: 'TableSessionStatus' })
  sessionStatus!: TableSessionStatus;

  @ApiProperty()
  sessionOpenedAt!: string;

  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ example: '0' })
  discountAmount!: string;

  @ApiProperty({ example: '0' })
  totalAmount!: string;

  @ApiProperty({ example: '0' })
  remainingAmount!: string;

  @ApiProperty({
    type: ActiveBillSplitSummaryResponseDto,
    nullable: true,
    description:
      'Resumen de la división de cuenta en curso (null si no hay o la cuenta ya no admite pagos).',
  })
  activeSplit!: ActiveBillSplitSummaryResponseDto | null;
}
