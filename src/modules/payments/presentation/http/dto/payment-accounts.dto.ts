import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentAccountStatus, PaymentGatewayProvider } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

const TRANSBANK_CHILD_COMMERCE_CODE_PATTERN = /^\d{12}$/;

export class ConnectTransbankAccountDto {
  @ApiProperty({
    example: '597055555536',
    description:
      'Codigo de comercio hijo (tienda) que Transbank asigno a este restaurante dentro del Mall de Sazono.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Matches(TRANSBANK_CHILD_COMMERCE_CODE_PATTERN, {
    message: 'El código de comercio de Transbank debe tener 12 dígitos.',
  })
  childCommerceCode!: string;

  @ApiPropertyOptional({
    enum: ['integration', 'production'],
    description:
      'Si se omite, se usa TRANSBANK_ENVIRONMENT del backend (integration por defecto).',
  })
  @IsOptional()
  @IsIn(['integration', 'production'])
  environment?: 'integration' | 'production';
}

export class MercadoPagoAuthorizationUrlResponseDto {
  @ApiProperty({
    description:
      'URL a la que se debe redirigir al staff ADMIN para autorizar la conexion en Mercado Pago.',
  })
  authorizationUrl!: string;

  @ApiProperty({
    description:
      'Valor opaco de proteccion CSRF, igual al que Mercado Pago devuelve en el callback.',
  })
  state!: string;

  @ApiProperty()
  expiresAt!: string;

  @ApiProperty({
    example: 'sandbox',
    description:
      'Ambiente de Mercado Pago contra el que se hara la conexion (sandbox o production).',
  })
  environment!: string;
}

export class PaymentAccountStatusResponseDto {
  @ApiProperty({
    enum: PaymentGatewayProvider,
    enumName: 'PaymentGatewayProvider',
  })
  provider!: PaymentGatewayProvider;

  @ApiProperty({
    enum: PaymentAccountStatus,
    enumName: 'PaymentAccountStatus',
  })
  status!: PaymentAccountStatus;

  @ApiProperty({ example: 'sandbox' })
  environment!: string;

  @ApiProperty({
    description:
      'Prioridad de visualizacion frente a otras pasarelas del mismo restaurante. Mayor valor = se muestra primero.',
  })
  displayPriority!: number;

  @ApiPropertyOptional({ nullable: true })
  externalAccountId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  publicKey!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Codigo de comercio hijo de Transbank Webpay Mall.',
  })
  childCommerceCode!: string | null;

  @ApiProperty()
  liveMode!: boolean;

  @ApiPropertyOptional({ nullable: true })
  scope!: string | null;

  @ApiPropertyOptional({ nullable: true })
  connectedAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  accessTokenExpiresAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  lastErrorMessage!: string | null;
}

export class TransbankReturnDto {
  @ApiPropertyOptional({
    maxLength: 256,
    description:
      'Presente cuando Transbank confirma que el cliente completo el pago.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  token_ws?: string;

  @ApiPropertyOptional({
    maxLength: 256,
    description:
      'Presente sin token_ws cuando el cliente cancela el pago en Transbank.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  TBK_TOKEN?: string;

  @ApiPropertyOptional({ maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  TBK_ORDEN_COMPRA?: string;

  @ApiPropertyOptional({ maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  TBK_ID_SESION?: string;
}
