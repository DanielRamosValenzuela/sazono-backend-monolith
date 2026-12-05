import { BadRequestException } from '@nestjs/common';
import {
  normalizeTranslationLocale,
  parseTranslationLocale,
} from './translation-locale';

describe('normalizeTranslationLocale', () => {
  it.each([
    ['EN', 'en'],
    [' es-CL ', 'es'],
    ['en_US', 'en'],
    ['EN-us', 'en'],
    ['es-419', 'es'],
    ['es', 'es'],
  ])('normalizes %p to %p', (raw, expected) => {
    expect(normalizeTranslationLocale(raw)).toBe(expected);
  });

  it.each([
    'fr',
    '',
    undefined,
    null,
    'pt-BR',
    'a'.repeat(300),
    '<script>',
    'e n',
    ['en', 'es'],
    {},
    5,
  ])('returns null for %p', (raw) => {
    expect(normalizeTranslationLocale(raw)).toBeNull();
  });
});

describe('parseTranslationLocale', () => {
  it('returns the normalized locale', () => {
    expect(parseTranslationLocale('EN')).toBe('en');
  });

  it('throws a stable code for unsupported locales', () => {
    expect.assertions(2);

    try {
      parseTranslationLocale('fr');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: 'TRANSLATION_LOCALE_UNSUPPORTED',
      });
    }
  });
});
