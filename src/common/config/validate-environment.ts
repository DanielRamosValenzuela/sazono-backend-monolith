import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  IsString,
  Min,
  MinLength,
  getMetadataStorage,
  validateSync,
} from 'class-validator';
import { isEmailAddress, isMailFrom } from '../validation/email-address';

function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();

    if (['true', '1', 'yes', 'on'].includes(normalized)) {
      return true;
    }

    if (['false', '0', 'no', 'off'].includes(normalized)) {
      return false;
    }
  }

  return fallback;
}

function toNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);

    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

const JWT_DURATION_PATTERN =
  /^\d+\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|y|yr|yrs|year|years)?$/i;

class EnvironmentVariables {
  @IsOptional()
  @IsIn(['development', 'test', 'production'])
  NODE_ENV?: 'development' | 'test' | 'production';

  @Transform(({ value }) => toNumber(value, 3000))
  @IsInt()
  @Min(1)
  PORT = 3000;

  @IsOptional()
  @IsString()
  API_PREFIX = 'api';

  @Transform(({ value, obj }) =>
    toBoolean(value, (obj as { NODE_ENV?: unknown }).NODE_ENV !== 'production'),
  )
  @IsBoolean()
  SWAGGER_ENABLED = true;

  @IsOptional()
  @IsIn(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  LOG_LEVEL = 'info';

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  CORS_ENABLED = true;

  @IsOptional()
  @IsString()
  CORS_ORIGIN = '*';

  @Transform(({ value }) => toNumber(value, 0))
  @IsInt()
  @Min(0)
  @Max(10)
  TRUST_PROXY_HOPS = 0;

  @IsOptional()
  @IsString()
  @MinLength(32)
  PROXY_SHARED_SECRET?: string;

  @Transform(({ value }) => toNumber(value, 60))
  @IsInt()
  @Min(1)
  THROTTLE_TTL_SECONDS = 60;

  @Transform(({ value }) => toNumber(value, 100))
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT = 100;

  @IsString()
  JWT_ACCESS_TOKEN_SECRET = 'change-me';

  @IsString()
  @Matches(JWT_DURATION_PATTERN)
  JWT_ACCESS_TOKEN_EXPIRES_IN = '15m';

  @IsString()
  JWT_REFRESH_TOKEN_SECRET = 'change-me-refresh';

  @IsString()
  @Matches(JWT_DURATION_PATTERN)
  JWT_REFRESH_TOKEN_EXPIRES_IN = '30d';

  @IsString()
  SUPABASE_URL = '';

  @IsString()
  SUPABASE_ANON_KEY = '';

  @IsString()
  SUPABASE_SERVICE_ROLE_KEY = '';

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  OTEL_ENABLED = false;

  @IsOptional()
  @IsString()
  OTEL_SERVICE_NAME = 'sazono-backend-monolith';

  @IsOptional()
  @IsString()
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  OTEL_DEBUG = false;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  PRISMA_CONNECT_ON_STARTUP = false;

  @IsOptional()
  @IsString()
  DATABASE_URL?: string;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  DB_POOL_MAX = 10;

  @Transform(({ value }) => toNumber(value, 10000))
  @IsInt()
  @Min(1)
  DB_TX_MAX_WAIT_MS = 10000;

  @Transform(({ value }) => toNumber(value, 15000))
  @IsInt()
  @Min(1)
  DB_TX_TIMEOUT_MS = 15000;

  @IsOptional()
  @IsString()
  DIRECT_URL?: string;

  @IsOptional()
  @IsString()
  FIREBASE_PROJECT_ID?: string;

  @IsOptional()
  @IsString()
  FIREBASE_CLIENT_EMAIL?: string;

  @IsOptional()
  @IsString()
  FIREBASE_PRIVATE_KEY?: string;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  MERCADOPAGO_ENABLED = false;

  @IsOptional()
  @IsString()
  MERCADOPAGO_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  MERCADOPAGO_CLIENT_SECRET?: string;

  @IsOptional()
  @IsIn(['sandbox', 'production'])
  MERCADOPAGO_ENVIRONMENT?: 'sandbox' | 'production';

  @IsOptional()
  @IsString()
  MERCADOPAGO_OAUTH_REDIRECT_URI?: string;

  @IsOptional()
  @IsString()
  MERCADOPAGO_WEBHOOK_URL?: string;

  @IsOptional()
  @IsString()
  MERCADOPAGO_WEBHOOK_SECRET?: string;

  @Transform(({ value }) => toNumber(value, 300))
  @IsInt()
  @Min(1)
  MERCADOPAGO_WEBHOOK_TOLERANCE_SECONDS = 300;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  MERCADOPAGO_OAUTH_PKCE_ENABLED = false;

  @IsOptional()
  @IsString()
  PAYMENTS_ENCRYPTION_KEY?: string;

  @IsOptional()
  @IsString()
  PAYMENTS_OAUTH_UI_RETURN_URL?: string;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  PAYMENTS_QR_GATEWAY_REQUIRED = true;

  @Transform(({ value }) => toNumber(value, 0))
  @IsInt()
  @Min(0)
  @Max(10000)
  PAYMENTS_APPLICATION_FEE_BPS = 0;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  PLATFORM_FEE_SCHEDULER_ENABLED = true;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  COUNTER_SESSIONS_SWEEP_ENABLED = true;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  READY_ORDERS_AUTO_DELIVER_ENABLED = true;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  QR_UNPAID_ORDERS_EXPIRE_ENABLED = true;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  PAYMENTS_MAINTENANCE_ENABLED = true;

  @IsIn(['payments', 'orders'])
  MERCADOPAGO_API_MODE: 'payments' | 'orders' = 'payments';

  @Transform(({ value }) => toNumber(value, 15000))
  @IsInt()
  @Min(1)
  MERCADOPAGO_TIMEOUT_MS = 15000;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  MERCADOPAGO_RECONCILIATION_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 5 * 60 * 1000))
  @IsInt()
  @Min(1)
  MERCADOPAGO_RECONCILIATION_INTERVAL_MS = 5 * 60 * 1000;

  @Transform(({ value }) => toNumber(value, 5))
  @IsInt()
  @Min(1)
  MERCADOPAGO_RECONCILIATION_MIN_AGE_MINUTES = 5;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  TRANSBANK_ENABLED = false;

  @IsOptional()
  @IsString()
  TRANSBANK_MALL_COMMERCE_CODE?: string;

  @IsOptional()
  @IsString()
  TRANSBANK_API_KEY?: string;

  @IsOptional()
  @IsIn(['integration', 'production'])
  TRANSBANK_ENVIRONMENT?: 'integration' | 'production';

  @IsOptional()
  @IsString()
  TRANSBANK_RETURN_URL?: string;

  @Transform(({ value }) => toNumber(value, 15000))
  @IsInt()
  @Min(1)
  TRANSBANK_TIMEOUT_MS = 15000;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  TRANSBANK_RECONCILIATION_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 5 * 60 * 1000))
  @IsInt()
  @Min(1)
  TRANSBANK_RECONCILIATION_INTERVAL_MS = 5 * 60 * 1000;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  TRANSBANK_RECONCILIATION_MIN_AGE_MINUTES = 10;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  REFUND_RECONCILIATION_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 2 * 60 * 1000))
  @IsInt()
  @Min(1000)
  REFUND_RECONCILIATION_INTERVAL_MS = 2 * 60 * 1000;

  @Transform(({ value }) => toNumber(value, 2))
  @IsInt()
  @Min(1)
  REFUND_RECONCILIATION_MIN_AGE_MINUTES = 2;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  REFUND_RECONCILIATION_MAX_ATTEMPTS = 10;

  @Transform(({ value }) => toNumber(value, 48))
  @IsInt()
  @Min(1)
  REFUND_RECONCILIATION_MAX_AGE_HOURS = 48;

  @IsOptional()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  OPENFACTURA_SANDBOX_BASE_URL = 'https://dev-api.haulmer.com';

  @IsOptional()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  OPENFACTURA_PRODUCTION_BASE_URL = 'https://api.haulmer.com';

  @Transform(({ value }) => toNumber(value, 15000))
  @IsInt()
  @Min(1)
  OPENFACTURA_TIMEOUT_MS = 15000;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  TAX_DOCUMENTS_WORKER_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 15000))
  @IsInt()
  @Min(1000)
  TAX_DOCUMENTS_WORKER_INTERVAL_MS = 15000;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  @Max(100)
  TAX_DOCUMENTS_WORKER_BATCH_SIZE = 10;

  @Transform(({ value }) => toNumber(value, 8))
  @IsInt()
  @Min(1)
  @Max(50)
  TAX_DOCUMENTS_MAX_ATTEMPTS = 8;

  @Transform(({ value }) => toNumber(value, 30))
  @IsInt()
  @Min(1)
  TAX_DOCUMENTS_RETRY_BASE_SECONDS = 30;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  PRINTING_WORKER_ENABLED = true;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  CARD_TERMINAL_WORKER_ENABLED = true;

  @IsOptional()
  @IsString()
  MERCADOPAGO_POINT_TEST_ACCESS_TOKEN?: string;

  @Transform(({ value, obj }) =>
    toBoolean(value, (obj as { NODE_ENV?: unknown }).NODE_ENV !== 'production'),
  )
  @IsBoolean()
  CARD_TERMINALS_ALLOW_SIMULATED = true;

  @Transform(({ value, obj }) =>
    toBoolean(value, (obj as { NODE_ENV?: unknown }).NODE_ENV !== 'production'),
  )
  @IsBoolean()
  BRANCH_PULSE_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 4000))
  @IsInt()
  @Min(1000)
  CARD_TERMINAL_WORKER_INTERVAL_MS = 4000;

  @Transform(({ value }) => toNumber(value, 20000))
  @IsInt()
  @Min(1000)
  @Max(120000)
  CARD_TERMINAL_IDLE_INTERVAL_MS = 20000;

  @Transform(({ value }) => toNumber(value, 120))
  @IsInt()
  @Min(20)
  CARD_TERMINAL_CHARGE_TIMEOUT_SECONDS = 120;

  @Transform(({ value }) => toNumber(value, 4000))
  @IsInt()
  @Min(0)
  CARD_TERMINAL_SIMULATOR_DELAY_MS = 4000;

  @Transform(({ value }) => toNumber(value, 2000))
  @IsInt()
  @Min(500)
  PRINTING_WORKER_INTERVAL_MS = 2000;

  @Transform(({ value }) => toNumber(value, 10000))
  @IsInt()
  @Min(1000)
  @Max(60000)
  PRINTING_IDLE_INTERVAL_MS = 10000;

  @Transform(({ value }) => toNumber(value, 60000))
  @IsInt()
  @Min(5000)
  PRINTING_RECONCILE_INTERVAL_MS = 60000;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  @Max(100)
  PRINTING_WORKER_BATCH_SIZE = 10;

  @Transform(({ value }) => toNumber(value, 6))
  @IsInt()
  @Min(1)
  @Max(50)
  PRINTING_MAX_ATTEMPTS = 6;

  @Transform(({ value }) => toNumber(value, 5))
  @IsInt()
  @Min(1)
  PRINTING_RETRY_BASE_SECONDS = 5;

  @Transform(({ value }) => toBoolean(value, false))
  @IsBoolean()
  PRINTING_TCP_ENABLED = false;

  @Transform(({ value }) => toNumber(value, 3000))
  @IsInt()
  @Min(500)
  PRINTING_TCP_CONNECT_TIMEOUT_MS = 3000;

  @Transform(({ value }) => toNumber(value, 5000))
  @IsInt()
  @Min(500)
  PRINTING_TCP_WRITE_TIMEOUT_MS = 5000;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  @Max(60)
  PRINTING_PAIRING_TTL_MINUTES = 10;

  @Transform(({ value }) => toNumber(value, 25))
  @IsInt()
  @Min(1)
  @Max(55)
  PRINTING_LONGPOLL_MAX_SECONDS = 25;

  @Transform(({ value }) => toNumber(value, 20000))
  @IsInt()
  @Min(500)
  @Max(60000)
  PRINTING_DEVICE_POLL_FALLBACK_MS = 20000;

  @Transform(({ value }) => toNumber(value, 360))
  @IsInt()
  @Min(1)
  @Max(10080)
  PRINTING_PENDING_MAX_MINUTES = 360;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  PRINTING_WAKE_PUSH_ENABLED = true;

  @IsOptional()
  @IsString()
  @MinLength(32)
  PRINTING_PAIRING_SECRET?: string;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  @Max(1440)
  KITCHEN_READY_VISIBLE_MINUTES = 10;

  @Transform(({ value }) => toNumber(value, 12))
  @IsInt()
  @Min(1)
  @Max(720)
  KITCHEN_STALE_TICKET_HOURS = 12;

  @Transform(({ value }) => toNumber(value, 0))
  @IsInt()
  @Min(0)
  @Max(1000000)
  STAFF_APP_MIN_VERSION_CODE = 0;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  STAFF_APP_LATEST_VERSION_NAME?: string;

  @IsOptional()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['https'],
  })
  STAFF_APP_DOWNLOAD_URL?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  MAIL_API_KEY?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  MAIL_FROM?: string;

  @IsOptional()
  @IsString()
  @MaxLength(254)
  MAIL_REPLY_TO?: string;

  @IsOptional()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  MAIL_API_BASE_URL = 'https://api.resend.com';

  @IsOptional()
  @IsUrl({
    require_protocol: true,
    require_tld: false,
    protocols: ['http', 'https'],
  })
  UI_PUBLIC_URL?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  LEAD_NOTIFY_EMAILS?: string;

  @Transform(({ value }) => toNumber(value, 10000))
  @IsInt()
  @Min(1000)
  @Max(60000)
  MAIL_TIMEOUT_MS = 10000;

  @Transform(({ value }) => toBoolean(value, true))
  @IsBoolean()
  MAIL_WORKER_ENABLED = true;

  @Transform(({ value }) => toNumber(value, 10000))
  @IsInt()
  @Min(2000)
  @Max(3600000)
  MAIL_WORKER_INTERVAL_MS = 10000;

  @Transform(({ value }) => toNumber(value, 10))
  @IsInt()
  @Min(1)
  @Max(50)
  MAIL_WORKER_BATCH_SIZE = 10;

  @Transform(({ value }) => toNumber(value, 6))
  @IsInt()
  @Min(1)
  @Max(20)
  MAIL_MAX_ATTEMPTS = 6;

  @Transform(({ value }) => toNumber(value, 30))
  @IsInt()
  @Min(1)
  @Max(3600)
  MAIL_RETRY_BASE_SECONDS = 30;
}

const MERCADOPAGO_REQUIRED_VARIABLE_NAMES: Array<keyof EnvironmentVariables> = [
  'MERCADOPAGO_CLIENT_ID',
  'MERCADOPAGO_CLIENT_SECRET',
  'MERCADOPAGO_OAUTH_REDIRECT_URI',
  'MERCADOPAGO_WEBHOOK_URL',
  'MERCADOPAGO_WEBHOOK_SECRET',
  'PAYMENTS_OAUTH_UI_RETURN_URL',
  'PAYMENTS_ENCRYPTION_KEY',
];

const TRANSBANK_REQUIRED_VARIABLE_NAMES: Array<keyof EnvironmentVariables> = [
  'TRANSBANK_MALL_COMMERCE_CODE',
  'TRANSBANK_API_KEY',
  'TRANSBANK_RETURN_URL',
];

const PAYMENTS_ENCRYPTION_KEY_LENGTH_BYTES = 32;
const MIN_DISTINCT_ENCRYPTION_KEY_BYTES = 16;
const ENCRYPTION_KEY_GENERATION_COMMAND = 'openssl rand -base64 32';

function encryptionKeyLengthProblem(rawKey: string): string | null {
  const length = Buffer.from(rawKey, 'base64').length;

  if (length === PAYMENTS_ENCRYPTION_KEY_LENGTH_BYTES) {
    return null;
  }

  return `PAYMENTS_ENCRYPTION_KEY debe decodificar a ${PAYMENTS_ENCRYPTION_KEY_LENGTH_BYTES} bytes en base64 (se obtuvieron ${length}). Genera una con: ${ENCRYPTION_KEY_GENERATION_COMMAND}`;
}

function encryptionKeyProductionProblem(rawKey: string): string | null {
  const lengthProblem = encryptionKeyLengthProblem(rawKey);

  if (lengthProblem) {
    return lengthProblem;
  }

  if (
    new Set(Buffer.from(rawKey, 'base64')).size <
    MIN_DISTINCT_ENCRYPTION_KEY_BYTES
  ) {
    return `PAYMENTS_ENCRYPTION_KEY parece un valor de ejemplo (casi todos sus bytes se repiten). Genera una con: ${ENCRYPTION_KEY_GENERATION_COMMAND}`;
  }

  return null;
}

function validateMercadoPagoCrossFields(
  validatedConfig: EnvironmentVariables,
): void {
  if (!validatedConfig.MERCADOPAGO_ENABLED) {
    return;
  }

  const missingVariableNames = MERCADOPAGO_REQUIRED_VARIABLE_NAMES.filter(
    (variableName) => !validatedConfig[variableName],
  );

  if (missingVariableNames.length > 0) {
    throw new Error(
      `MERCADOPAGO_ENABLED=true requiere las siguientes variables: ${missingVariableNames.join(', ')}`,
    );
  }

  const encryptionKeyProblem = encryptionKeyLengthProblem(
    validatedConfig.PAYMENTS_ENCRYPTION_KEY as string,
  );

  if (encryptionKeyProblem) {
    throw new Error(encryptionKeyProblem);
  }
}

function validateTransbankCrossFields(
  validatedConfig: EnvironmentVariables,
): void {
  if (!validatedConfig.TRANSBANK_ENABLED) {
    return;
  }

  const missingVariableNames = TRANSBANK_REQUIRED_VARIABLE_NAMES.filter(
    (variableName) => !validatedConfig[variableName],
  );

  if (missingVariableNames.length > 0) {
    throw new Error(
      `TRANSBANK_ENABLED=true requiere las siguientes variables: ${missingVariableNames.join(', ')}`,
    );
  }
}

const MAX_LEAD_NOTIFY_EMAILS = 5;

function validateMailCrossFields(validatedConfig: EnvironmentVariables): void {
  const problems: string[] = [];

  if (validatedConfig.MAIL_API_KEY) {
    if (!validatedConfig.UI_PUBLIC_URL) {
      problems.push('MAIL_API_KEY requiere la variable: UI_PUBLIC_URL');
    }
  }

  if (validatedConfig.MAIL_FROM && !isMailFrom(validatedConfig.MAIL_FROM)) {
    problems.push('MAIL_FROM debe ser un correo o "Nombre <correo>"');
  }

  if (
    validatedConfig.MAIL_REPLY_TO &&
    !isEmailAddress(validatedConfig.MAIL_REPLY_TO)
  ) {
    problems.push('MAIL_REPLY_TO debe ser un correo válido');
  }

  if (validatedConfig.LEAD_NOTIFY_EMAILS) {
    const addresses = validatedConfig.LEAD_NOTIFY_EMAILS.split(',').map(
      (address) => address.trim(),
    );

    if (addresses.length > MAX_LEAD_NOTIFY_EMAILS) {
      problems.push(
        `LEAD_NOTIFY_EMAILS admite como máximo ${MAX_LEAD_NOTIFY_EMAILS} correos`,
      );
    }

    if (addresses.some((address) => !isEmailAddress(address))) {
      problems.push('LEAD_NOTIFY_EMAILS contiene un correo inválido');
    }
  }

  if (validatedConfig.NODE_ENV === 'production') {
    for (const variableName of [
      'MAIL_API_BASE_URL',
      'UI_PUBLIC_URL',
    ] as const) {
      const value = validatedConfig[variableName];

      if (value && !value.toLowerCase().startsWith('https://')) {
        problems.push(`${variableName} debe usar https en producción`);
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `Configuración de correo inválida: ${problems.join('; ')}.`,
    );
  }
}

const MIN_JWT_SECRET_LENGTH = 32;
const PLACEHOLDER_SECRET_PREFIX = 'change-me';

function validateProductionSafety(validatedConfig: EnvironmentVariables): void {
  if (validatedConfig.NODE_ENV !== 'production') {
    return;
  }

  const problems: string[] = [];

  for (const variableName of [
    'JWT_ACCESS_TOKEN_SECRET',
    'JWT_REFRESH_TOKEN_SECRET',
  ] as const) {
    const secret = validatedConfig[variableName];

    if (
      secret.length < MIN_JWT_SECRET_LENGTH ||
      secret.toLowerCase().startsWith(PLACEHOLDER_SECRET_PREFIX)
    ) {
      problems.push(
        `${variableName} debe tener al menos ${MIN_JWT_SECRET_LENGTH} caracteres y no puede ser el valor por defecto`,
      );
    }
  }

  if (
    validatedConfig.JWT_ACCESS_TOKEN_SECRET ===
    validatedConfig.JWT_REFRESH_TOKEN_SECRET
  ) {
    problems.push(
      'JWT_ACCESS_TOKEN_SECRET y JWT_REFRESH_TOKEN_SECRET deben ser distintos',
    );
  }

  for (const variableName of [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'DATABASE_URL',
  ] as const) {
    if (!validatedConfig[variableName]?.trim()) {
      problems.push(`${variableName} es obligatoria`);
    }
  }

  const encryptionKey = validatedConfig.PAYMENTS_ENCRYPTION_KEY;

  if (!encryptionKey) {
    problems.push(
      `PAYMENTS_ENCRYPTION_KEY es obligatoria (clave de ${PAYMENTS_ENCRYPTION_KEY_LENGTH_BYTES} bytes en base64, se genera con: ${ENCRYPTION_KEY_GENERATION_COMMAND})`,
    );
  } else {
    const encryptionKeyProblem = encryptionKeyProductionProblem(encryptionKey);

    if (encryptionKeyProblem) {
      problems.push(encryptionKeyProblem);
    }
  }

  if (!validatedConfig.PRINTING_PAIRING_SECRET) {
    problems.push(
      `PRINTING_PAIRING_SECRET es obligatoria (mínimo ${MIN_JWT_SECRET_LENGTH} caracteres, propia y distinta de PAYMENTS_ENCRYPTION_KEY)`,
    );
  } else if (validatedConfig.PRINTING_PAIRING_SECRET === encryptionKey) {
    problems.push(
      'PRINTING_PAIRING_SECRET debe ser distinta de PAYMENTS_ENCRYPTION_KEY',
    );
  }

  if (!validatedConfig.PROXY_SHARED_SECRET) {
    problems.push(
      `PROXY_SHARED_SECRET es obligatoria (mínimo ${MIN_JWT_SECRET_LENGTH} caracteres, igual a BACKEND_PROXY_SECRET de la UI)`,
    );
  }

  if (!validatedConfig.PAYMENTS_QR_GATEWAY_REQUIRED) {
    problems.push(
      'PAYMENTS_QR_GATEWAY_REQUIRED no puede ser false (un restaurante sin pasarela registraría pagos QR sin cobrarlos)',
    );
  }

  if (validatedConfig.CARD_TERMINALS_ALLOW_SIMULATED) {
    problems.push('CARD_TERMINALS_ALLOW_SIMULATED no puede ser true');
  }

  if (validatedConfig.SWAGGER_ENABLED) {
    problems.push('SWAGGER_ENABLED no puede ser true');
  }

  if (validatedConfig.MERCADOPAGO_POINT_TEST_ACCESS_TOKEN) {
    problems.push(
      'MERCADOPAGO_POINT_TEST_ACCESS_TOKEN no debe estar definida (es solo para pruebas)',
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `Configuración insegura para producción: ${problems.join('; ')}.`,
    );
  }
}

function withoutBlankValues(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const present: Record<string, unknown> = {};
  const declaredNames = new Set(
    getMetadataStorage()
      .getTargetValidationMetadatas(EnvironmentVariables, '', false, false)
      .map((metadata) => metadata.propertyName),
  );

  for (const [name, value] of Object.entries(config)) {
    if (typeof value === 'string' && value.trim() === '') {
      if (declaredNames.has(name) && process.env[name]?.trim() === '') {
        delete process.env[name];
      }

      continue;
    }

    present[name] = value;
  }

  return present;
}

export function validateEnvironment(rawConfig: Record<string, unknown>) {
  const config = withoutBlankValues(rawConfig);
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: false,
  });

  for (const variableName of [
    'SWAGGER_ENABLED',
    'CARD_TERMINALS_ALLOW_SIMULATED',
    'BRANCH_PULSE_ENABLED',
  ] as const) {
    if (config[variableName] === undefined) {
      validatedConfig[variableName] = validatedConfig.NODE_ENV !== 'production';
    }
  }

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    throw new Error(errors.toString());
  }

  validateMercadoPagoCrossFields(validatedConfig);
  validateTransbankCrossFields(validatedConfig);
  validateMailCrossFields(validatedConfig);
  validateProductionSafety(validatedConfig);

  return validatedConfig;
}
