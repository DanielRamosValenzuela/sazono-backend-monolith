import {
  isEmailAddress,
  isMailFrom,
  MAX_EMAIL_ADDRESS_LENGTH,
  MAX_MAIL_FROM_LENGTH,
} from '../../../common/validation/email-address';

export type SettingScalar = string | number | boolean;
export type SettingValue = SettingScalar | string[];
export type SettingType =
  'email' | 'emailList' | 'text' | 'url' | 'integer' | 'boolean';
export type SettingGroup = 'mail' | 'staffApp' | 'realtime';
export type SettingSensitivity = 'normal' | 'high';

export type SettingConstraints = {
  maxItems?: number;
  min?: number;
  max?: number;
  maxLength?: number;
  httpsOnly?: boolean;
};

export type ParseResult =
  { ok: true; value: SettingValue } | { ok: false; rule: string };

export interface SettingValueMap {
  'mail.from': string | null;
  'mail.replyTo': string | null;
  'mail.leadNotifyEmails': string[];
  'staffApp.minVersionCode': number;
  'staffApp.latestVersionName': string | null;
  'staffApp.downloadUrl': string | null;
  'realtime.branchPulseEnabled': boolean;
}

export type SettingKey = keyof SettingValueMap;

export type SettingDefinition = {
  key: SettingKey;
  group: SettingGroup;
  type: SettingType;
  env: string;
  defaultValue: SettingValue | null;
  labelEs: string;
  labelEn: string;
  descriptionEs: string;
  descriptionEn: string;
  sensitivity: SettingSensitivity;
  public: boolean;
  constraints: SettingConstraints;
  parse: (input: unknown) => ParseResult;
  fromEnv: (raw: unknown) => SettingValue | null;
};

export const LEAD_NOTIFY_MAX_EMAILS = 5;
export const MIN_VERSION_CODE_MAX = 1_000_000;
export const VERSION_NAME_MAX_LENGTH = 20;
export const DOWNLOAD_URL_MAX_LENGTH = 500;

function hasControlChars(value: string): boolean {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);

    return code < 32 || code === 127;
  });
}

function fail(rule: string): ParseResult {
  return { ok: false, rule };
}

function ok(value: SettingValue): ParseResult {
  return { ok: true, value };
}

function cleanString(input: unknown): string | ParseResult {
  if (typeof input !== 'string') {
    return fail('invalid_type');
  }

  const value = input.trim();

  if (value.length === 0) {
    return fail('blank');
  }

  if (/[\r\n]/.test(value)) {
    return fail('header_injection');
  }

  return value;
}

function parseEmail(input: unknown): ParseResult {
  const value = cleanString(input);

  if (typeof value !== 'string') {
    return value;
  }

  return isEmailAddress(value) ? ok(value) : fail('invalid_email');
}

function parseMailFrom(input: unknown): ParseResult {
  const value = cleanString(input);

  if (typeof value !== 'string') {
    return value;
  }

  return isMailFrom(value) ? ok(value) : fail('invalid_email');
}

function parseEmailList(input: unknown): ParseResult {
  if (!Array.isArray(input)) {
    return fail('invalid_type');
  }

  if (input.length > LEAD_NOTIFY_MAX_EMAILS) {
    return fail('max_items');
  }

  const seen = new Set<string>();

  for (const item of input) {
    if (typeof item !== 'string') {
      return fail('invalid_type');
    }

    const address = item.trim().toLowerCase();

    if (!isEmailAddress(address)) {
      return fail('invalid_email');
    }

    seen.add(address);
  }

  return ok([...seen]);
}

function parseVersionName(input: unknown): ParseResult {
  const value = cleanString(input);

  if (typeof value !== 'string') {
    return value;
  }

  if (hasControlChars(value)) {
    return fail('invalid_characters');
  }

  return value.length > VERSION_NAME_MAX_LENGTH ? fail('too_long') : ok(value);
}

function parseHttpsUrl(input: unknown): ParseResult {
  const value = cleanString(input);

  if (typeof value !== 'string') {
    return value;
  }

  if (value.length > DOWNLOAD_URL_MAX_LENGTH) {
    return fail('too_long');
  }

  if (/\s/.test(value) || hasControlChars(value)) {
    return fail('invalid_url');
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return fail('invalid_url');
  }

  if (url.protocol !== 'https:') {
    return fail('https_required');
  }

  if (url.username || url.password || !url.hostname.includes('.')) {
    return fail('invalid_url');
  }

  return ok(value);
}

function parseMinVersionCode(input: unknown): ParseResult {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    return fail('invalid_type');
  }

  if (!Number.isInteger(input)) {
    return fail('not_integer');
  }

  return input < 0 || input > MIN_VERSION_CODE_MAX
    ? fail('out_of_range')
    : ok(input);
}

function parseBoolean(input: unknown): ParseResult {
  return typeof input === 'boolean' ? ok(input) : fail('invalid_type');
}

function envString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

function envHttpsUrl(raw: unknown): string | null {
  const parsed = parseHttpsUrl(raw);

  return parsed.ok ? (parsed.value as string) : null;
}

function envEmailList(raw: unknown): string[] | null {
  const text = envString(raw);

  if (!text) {
    return null;
  }

  const addresses = [
    ...new Set(
      text
        .split(',')
        .map((address) => address.trim().toLowerCase())
        .filter((address) => address.length > 0),
    ),
  ].slice(0, LEAD_NOTIFY_MAX_EMAILS);

  return addresses.length > 0 ? addresses : null;
}

function envNumber(raw: unknown): number | null {
  const value = typeof raw === 'string' ? Number(raw) : raw;

  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function envBoolean(raw: unknown): boolean | null {
  return typeof raw === 'boolean' ? raw : null;
}

export const SETTING_DEFINITIONS: Record<SettingKey, SettingDefinition> = {
  'mail.from': {
    key: 'mail.from',
    group: 'mail',
    type: 'text',
    env: 'MAIL_FROM',
    defaultValue: null,
    labelEs: 'Remitente de los correos',
    labelEn: 'Email sender',
    descriptionEs:
      'Dirección desde la que salen los correos de Sazono, por ejemplo "Sazono <no-responder@tu-dominio.cl>". Debe pertenecer a un dominio verificado en el proveedor de correo.',
    descriptionEn:
      'Address the Sazono emails are sent from, for example "Sazono <no-reply@your-domain.com>". It must belong to a domain verified with the mail provider.',
    sensitivity: 'high',
    public: false,
    constraints: { maxLength: MAX_MAIL_FROM_LENGTH },
    parse: parseMailFrom,
    fromEnv: envString,
  },
  'mail.replyTo': {
    key: 'mail.replyTo',
    group: 'mail',
    type: 'email',
    env: 'MAIL_REPLY_TO',
    defaultValue: null,
    labelEs: 'Responder a',
    labelEn: 'Reply-to address',
    descriptionEs:
      'Dirección a la que llegan las respuestas de quienes reciben un correo. Opcional.',
    descriptionEn:
      'Address that receives the replies of the people who get an email. Optional.',
    sensitivity: 'normal',
    public: false,
    constraints: { maxLength: MAX_EMAIL_ADDRESS_LENGTH },
    parse: parseEmail,
    fromEnv: envString,
  },
  'mail.leadNotifyEmails': {
    key: 'mail.leadNotifyEmails',
    group: 'mail',
    type: 'emailList',
    env: 'LEAD_NOTIFY_EMAILS',
    defaultValue: [],
    labelEs: 'Avisos de nuevos leads',
    labelEn: 'New lead notifications',
    descriptionEs:
      'Correos que reciben el aviso cuando alguien escribe desde la landing (hasta 5). Si la lista queda vacía, el aviso llega a los administradores de plataforma activos.',
    descriptionEn:
      'Addresses that get the notice when someone writes from the landing page (up to 5). When the list is empty, the notice goes to the active platform administrators.',
    sensitivity: 'normal',
    public: false,
    constraints: { maxItems: LEAD_NOTIFY_MAX_EMAILS },
    parse: parseEmailList,
    fromEnv: envEmailList,
  },
  'staffApp.minVersionCode': {
    key: 'staffApp.minVersionCode',
    group: 'staffApp',
    type: 'integer',
    env: 'STAFF_APP_MIN_VERSION_CODE',
    defaultValue: 0,
    labelEs: 'Versión mínima de la app del personal',
    labelEn: 'Minimum staff app version',
    descriptionEs:
      'Código de versión (versionCode) mínimo. Las tablets con una versión menor ven la pantalla de actualización obligatoria. 0 no bloquea a nadie.',
    descriptionEn:
      'Minimum version code. Tablets running an older version see the mandatory update screen. 0 blocks nobody.',
    sensitivity: 'high',
    public: true,
    constraints: { min: 0, max: MIN_VERSION_CODE_MAX },
    parse: parseMinVersionCode,
    fromEnv: envNumber,
  },
  'staffApp.latestVersionName': {
    key: 'staffApp.latestVersionName',
    group: 'staffApp',
    type: 'text',
    env: 'STAFF_APP_LATEST_VERSION_NAME',
    defaultValue: null,
    labelEs: 'Última versión publicada',
    labelEn: 'Latest published version',
    descriptionEs:
      'Nombre de la versión más reciente (por ejemplo 1.4.2). Solo se muestra en la pantalla de actualización.',
    descriptionEn:
      'Name of the latest version (for example 1.4.2). It is only shown on the update screen.',
    sensitivity: 'normal',
    public: true,
    constraints: { maxLength: VERSION_NAME_MAX_LENGTH },
    parse: parseVersionName,
    fromEnv: envString,
  },
  'staffApp.downloadUrl': {
    key: 'staffApp.downloadUrl',
    group: 'staffApp',
    type: 'url',
    env: 'STAFF_APP_DOWNLOAD_URL',
    defaultValue: null,
    labelEs: 'Enlace de descarga de la app',
    labelEn: 'Staff app download link',
    descriptionEs:
      'Dirección https adonde la pantalla de actualización envía al personal (tienda de apps o archivo APK).',
    descriptionEn:
      'https address the update screen sends the staff to (app store or APK file).',
    sensitivity: 'high',
    public: true,
    constraints: { maxLength: DOWNLOAD_URL_MAX_LENGTH, httpsOnly: true },
    parse: parseHttpsUrl,
    fromEnv: envHttpsUrl,
  },
  'realtime.branchPulseEnabled': {
    key: 'realtime.branchPulseEnabled',
    group: 'realtime',
    type: 'boolean',
    env: 'BRANCH_PULSE_ENABLED',
    defaultValue: true,
    labelEs: 'Actualización en vivo de la sucursal',
    labelEn: 'Live branch updates',
    descriptionEs:
      'Mantiene las pantallas del local conectadas para que los cambios aparezcan al instante. Si se apaga, las pantallas consultan cada pocos segundos y todo sigue funcionando.',
    descriptionEn:
      'Keeps the venue screens connected so changes show up instantly. When off, the screens poll every few seconds and everything keeps working.',
    sensitivity: 'normal',
    public: false,
    constraints: {},
    parse: parseBoolean,
    fromEnv: envBoolean,
  },
};

export const SETTING_KEYS = Object.keys(SETTING_DEFINITIONS) as SettingKey[];

export function findSettingDefinition(
  key: string,
): SettingDefinition | undefined {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFINITIONS, key)
    ? SETTING_DEFINITIONS[key as SettingKey]
    : undefined;
}
