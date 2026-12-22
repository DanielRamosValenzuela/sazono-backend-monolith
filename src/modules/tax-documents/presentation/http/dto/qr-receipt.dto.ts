import { ApiProperty } from '@nestjs/swagger';
import { BillStatus, TaxDocumentStatus, TaxDocumentType } from '@prisma/client';

export type QrReceiptPaymentCategory = 'CASH' | 'CARD' | 'ONLINE' | 'OTHER';

class QrReceiptLineDto {
  @ApiProperty({ example: 'Pisco sour' })
  name!: string;

  @ApiProperty({ example: 2 })
  quantity!: number;

  @ApiProperty({ example: '9000' })
  totalPrice!: string;
}

class QrReceiptPaymentDto {
  @ApiProperty({ enum: ['CASH', 'CARD', 'ONLINE', 'OTHER'] })
  method!: QrReceiptPaymentCategory;

  @ApiProperty({ example: '12800' })
  amount!: string;
}

class QrReceiptDocumentDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: TaxDocumentType, enumName: 'TaxDocumentType' })
  type!: TaxDocumentType;

  @ApiProperty({ nullable: true, example: 734085 })
  folio!: number | null;

  @ApiProperty({ enum: TaxDocumentStatus, enumName: 'TaxDocumentStatus' })
  status!: TaxDocumentStatus;

  @ApiProperty()
  hasPdf!: boolean;
}

export class QrReceiptResponseDto {
  @ApiProperty({ format: 'uuid' })
  billId!: string;

  @ApiProperty({ enum: BillStatus, enumName: 'BillStatus' })
  status!: BillStatus;

  @ApiProperty()
  restaurantName!: string;

  @ApiProperty({ nullable: true })
  restaurantTaxId!: string | null;

  @ApiProperty({ example: 'RUT' })
  restaurantTaxIdLabel!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty({ nullable: true })
  billNumber!: number | null;

  @ApiProperty({ nullable: true })
  paidAt!: string | null;

  @ApiProperty({ type: [QrReceiptLineDto] })
  lines!: QrReceiptLineDto[];

  @ApiProperty({ example: '23600' })
  subtotalAmount!: string;

  @ApiProperty({ example: '0' })
  discountAmount!: string;

  @ApiProperty({ example: '1000' })
  tipAmount!: string;

  @ApiProperty({ example: '24600' })
  totalAmount!: string;

  @ApiProperty({ example: '0' })
  remainingAmount!: string;

  @ApiProperty({ type: [QrReceiptPaymentDto] })
  payments!: QrReceiptPaymentDto[];

  @ApiProperty({ type: [QrReceiptDocumentDto] })
  documents!: QrReceiptDocumentDto[];
}
