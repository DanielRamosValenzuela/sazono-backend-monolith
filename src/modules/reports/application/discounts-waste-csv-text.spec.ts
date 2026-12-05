import { DiscountReason } from '@prisma/client';
import {
  DISCOUNTS_CSV_TEXT,
  WASTE_CSV_TEXT,
  normalizeCsvLocale,
} from './discounts-waste-csv-text';

describe('discounts and waste CSV text', () => {
  it.each(['es', 'en'] as const)(
    'labels every discount reason in %s',
    (locale) => {
      for (const reason of Object.values(DiscountReason)) {
        expect(DISCOUNTS_CSV_TEXT[locale].reasons[reason]).toBeTruthy();
      }
    },
  );

  it('keeps the same column count in both languages', () => {
    expect(DISCOUNTS_CSV_TEXT.en.headers).toHaveLength(
      DISCOUNTS_CSV_TEXT.es.headers.length,
    );
    expect(WASTE_CSV_TEXT.en.headers).toHaveLength(
      WASTE_CSV_TEXT.es.headers.length,
    );
  });

  it('normalizes the locale', () => {
    expect(normalizeCsvLocale('en')).toBe('en');
    expect(normalizeCsvLocale('es')).toBe('es');
    expect(normalizeCsvLocale('fr')).toBe('es');
    expect(normalizeCsvLocale()).toBe('es');
  });
});
