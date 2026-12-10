import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

export const PHONE_PATTERN = /^(\+?[0-9 ()-]{6,30})?$/;

const AT_LEAST_SIX_DIGITS_OR_EMPTY = /^$|^(?:\D*\d){6}/;
const SEPARATORS = /[\s()-]/g;
const PLAIN_PHONE = /^\+?\d+$/;
const CHILE_PREFIX = '56';
const CHILE_NATIONAL_NUMBER = /^[2-9]\d{8}$/;
const CHILE_WITH_PREFIX = /^56[2-9]\d{8}$/;

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export function normalizeContactPhone(
  raw: string | null | undefined,
): string | null {
  const compact = (raw ?? '').replace(SEPARATORS, '');

  if (!PLAIN_PHONE.test(compact)) {
    return null;
  }

  if (compact.startsWith('+')) {
    return compact;
  }

  if (/^00\d{6,}$/.test(compact)) {
    return `+${compact.slice(2)}`;
  }

  if (CHILE_WITH_PREFIX.test(compact)) {
    return `+${compact}`;
  }

  if (CHILE_NATIONAL_NUMBER.test(compact)) {
    return `+${CHILE_PREFIX}${compact}`;
  }

  return compact;
}

export function IsContactPhone(): PropertyDecorator {
  const message = 'contactPhone debe ser un telefono valido.';

  return applyDecorators(
    Transform(trim),
    IsString(),
    Matches(PHONE_PATTERN, { message }),
    Matches(AT_LEAST_SIX_DIGITS_OR_EMPTY, { message }),
  );
}
