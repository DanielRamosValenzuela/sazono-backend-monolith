import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  TaxDocumentStatus,
  TaxDocumentType,
  TaxProviderAccountStatus,
  TaxProviderEnvironment,
} from '@prisma/client';

export class PutTaxProviderDto {
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  apiKey!: string;

  @IsEnum(TaxProviderEnvironment)
  environment!: TaxProviderEnvironment;
}

export class ListTaxDocumentsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  billId?: string;

  @ApiPropertyOptional({ enum: TaxDocumentStatus })
  @IsOptional()
  @IsEnum(TaxDocumentStatus)
  status?: TaxDocumentStatus;

  @ApiPropertyOptional({ enum: TaxDocumentType })
  @IsOptional()
  @IsEnum(TaxDocumentType)
  type?: TaxDocumentType;

  @ApiPropertyOptional({ description: 'Folio exacto del documento.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  folio?: number;

  @ApiPropertyOptional({
    description: 'Instante ISO 8601 inicial (createdAt, inclusivo).',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Instante ISO 8601 final (createdAt, inclusivo).',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({
    description:
      'Cursor: createdAt del ultimo documento recibido. Se usa junto con beforeId.',
  })
  @IsOptional()
  @IsDateString()
  before?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Cursor: id del ultimo documento recibido.',
  })
  @IsOptional()
  @IsUUID()
  beforeId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export type TaxProviderStateDto = {
  configured: boolean;
  provider: 'OPENFACTURA';
  status: TaxProviderAccountStatus | null;
  environment: TaxProviderEnvironment | null;
  apiKeyConfigured: boolean;
  lastVerifiedAt: string | null;
  lastErrorMessage: string | null;
  missingFiscalData: string[];
  pendingDocuments: number;
  stuckDocuments: number;
};

export type TaxDocumentResponseDto = {
  id: string;
  type: string;
  status: string;
  billId: string;
  billLabel: string | null;
  branchId: string;
  refundId: string | null;
  referenceDocumentId: string | null;
  referenceCode: number | null;
  folio: number | null;
  issuedAt: string | null;
  netAmount: string;
  vatAmount: string;
  tipAmount: string;
  totalAmount: string;
  provider: string | null;
  providerStatus: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  needsManualRetry: boolean;
  canRetry: boolean;
  hasPdf: boolean;
  pdfUrl: string | null;
  reason: string | null;
  createdAt: string;
};
