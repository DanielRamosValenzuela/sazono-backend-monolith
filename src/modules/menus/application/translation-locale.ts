import { BadRequestException } from '@nestjs/common';

export const SUPPORTED_TRANSLATION_LOCALES = ['es', 'en'] as const;

export type TranslationLocale = (typeof SUPPORTED_TRANSLATION_LOCALES)[number];

const LOCALE_SHAPE = /^([a-z]{2,3})(?:[-_][a-z0-9]{2,8})?$/;
const MAX_LOCALE_LENGTH = 10;
const MIN_LOCALE_LENGTH = 2;

export function normalizeTranslationLocale(
  raw: unknown,
): TranslationLocale | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const value = raw.trim().toLowerCase();

  if (value.length < MIN_LOCALE_LENGTH || value.length > MAX_LOCALE_LENGTH) {
    return null;
  }

  const primary = LOCALE_SHAPE.exec(value)?.[1];

  return (
    SUPPORTED_TRANSLATION_LOCALES.find((locale) => locale === primary) ?? null
  );
}

export function parseTranslationLocale(raw: string): TranslationLocale {
  const locale = normalizeTranslationLocale(raw);

  if (!locale) {
    throw new BadRequestException({
      message: 'Idioma no soportado. Usa "es" o "en".',
      code: 'TRANSLATION_LOCALE_UNSUPPORTED',
    });
  }

  return locale;
}
