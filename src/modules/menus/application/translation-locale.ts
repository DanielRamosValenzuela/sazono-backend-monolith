import { BadRequestException } from '@nestjs/common';

const SUPPORTED_LOCALES = ['es', 'en'];

export function parseTranslationLocale(locale: string): string {
  const normalized = locale.trim().toLowerCase();

  if (!SUPPORTED_LOCALES.includes(normalized)) {
    throw new BadRequestException('Idioma no soportado. Usa "es" o "en".');
  }

  return normalized;
}
