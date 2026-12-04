import type { Prisma } from '@prisma/client';

export const REDACTED_VALUE = '[oculto]';
export const MAX_DEPTH_VALUE = '[profundidad máxima]';

const MAX_STRING = 1000;
const MAX_ARRAY = 200;
const MAX_KEYS = 100;
const MAX_DEPTH = 8;
const MAX_JSON_CHARS = 20000;
const PREVIEW_CHARS = 900;
const ELLIPSIS = '…';

const PARTIAL_SENSITIVE_FRAGMENTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'authorization',
  'credential',
  'cookie',
  'privatekey',
  'signature',
  'pairingcode',
  'cardnumber',
  'accesskey',
  'phone',
  'pinhash',
];

const EXACT_SENSITIVE_KEYS = new Set([
  'otp',
  'cvv',
  'cvc',
  'pan',
  'customeremail',
  'customername',
  'payeremail',
  'payername',
  'buyeremail',
  'buyername',
  'buyerrut',
  'receiverrut',
  'receivername',
]);

type JsonValue = Prisma.JsonValue;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isPartialSensitiveKey(normalized: string): boolean {
  return (
    normalized.endsWith('pin') ||
    PARTIAL_SENSITIVE_FRAGMENTS.some((fragment) =>
      normalized.includes(fragment),
    )
  );
}

function hasToJson(value: object): value is { toJSON: () => unknown } {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}

function redactString(value: string): string {
  return value.length > MAX_STRING
    ? `${value.slice(0, MAX_STRING - 1)}${ELLIPSIS}`
    : value;
}

function redactValue(value: unknown, depth: number): JsonValue | undefined {
  if (value === null) {
    return null;
  }

  switch (typeof value) {
    case 'string':
      return redactString(value);
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    default:
      break;
  }

  const container: object = value;

  if (hasToJson(container)) {
    return redactValue(container.toJSON(), depth);
  }

  if (depth > MAX_DEPTH) {
    return MAX_DEPTH_VALUE;
  }

  if (Array.isArray(container)) {
    const overflow = container.length > MAX_ARRAY;
    const kept = overflow ? MAX_ARRAY - 1 : container.length;
    const items: JsonValue[] = [];

    for (let index = 0; index < kept; index += 1) {
      items.push(redactValue(container[index], depth + 1) ?? null);
    }

    if (overflow) {
      items.push(`${ELLIPSIS} +${container.length - kept} más`);
    }

    return items;
  }

  const entries = Object.entries(container as Record<string, unknown>);
  const overflow = entries.length > MAX_KEYS;
  const kept = overflow ? MAX_KEYS - 1 : entries.length;
  const pairs: [string, JsonValue][] = [];

  for (let index = 0; index < kept; index += 1) {
    const [key, entry] = entries[index];
    const redacted = redactEntry(key, entry, depth + 1);

    if (redacted !== undefined) {
      pairs.push([key, redacted]);
    }
  }

  if (overflow) {
    pairs.push([ELLIPSIS, `+${entries.length - kept} más`]);
  }

  return Object.fromEntries(pairs);
}

function redactEntry(
  key: string,
  entry: unknown,
  depth: number,
): JsonValue | undefined {
  const normalized = normalizeKey(key);
  const exact = EXACT_SENSITIVE_KEYS.has(normalized);
  const partial = !exact && isPartialSensitiveKey(normalized);

  if (!exact && !partial) {
    return redactValue(entry, depth);
  }

  if (entry === null) {
    return null;
  }

  if (entry === undefined) {
    return undefined;
  }

  if (partial && typeof entry === 'boolean') {
    return entry;
  }

  return REDACTED_VALUE;
}

export function redactAuditPayload(value: unknown): JsonValue | undefined {
  const redacted = redactValue(value, 0);

  if (redacted === undefined || redacted === null) {
    return redacted;
  }

  const serialized = JSON.stringify(redacted);

  if (serialized.length <= MAX_JSON_CHARS) {
    return redacted;
  }

  return {
    truncated: true,
    size: serialized.length,
    preview: serialized.slice(0, PREVIEW_CHARS),
  };
}
