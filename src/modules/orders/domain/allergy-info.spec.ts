import { ALLERGEN_TAGS, DIETARY_TAGS } from '../../menus/domain/dietary-tags';
import {
  allergenPrintLabels,
  allergensOf,
  hasAllergyNote,
} from './allergy-info';

describe('allergensOf', () => {
  it('keeps only allergen tags, deduplicated and in canonical order', () => {
    expect(
      allergensOf(['SPICY', 'LACTOSE', 'GLUTEN', 'GLUTEN', 'XYZ']),
    ).toEqual(['GLUTEN', 'LACTOSE']);
  });

  it('returns an empty list without allergen tags', () => {
    expect(allergensOf(['VEGAN', 'SPICY'])).toEqual([]);
    expect(allergensOf(null)).toEqual([]);
    expect(allergensOf(undefined)).toEqual([]);
    expect(allergensOf([])).toEqual([]);
  });

  it('maps allergens to printable Spanish labels', () => {
    expect(
      allergenPrintLabels(['SEAFOOD', 'NUTS', 'EGG', 'LACTOSE', 'GLUTEN']),
    ).toEqual(['gluten', 'lactosa', 'frutos secos', 'huevo', 'mariscos']);
  });

  it('is a strict subset of dietary tags without the diet ones', () => {
    for (const tag of ALLERGEN_TAGS) {
      expect(DIETARY_TAGS).toContain(tag);
    }

    expect(ALLERGEN_TAGS.length).toBeLessThan(DIETARY_TAGS.length);
    expect(ALLERGEN_TAGS).not.toContain('VEGETARIAN');
    expect(ALLERGEN_TAGS).not.toContain('VEGAN');
    expect(ALLERGEN_TAGS).not.toContain('SPICY');
  });
});

describe('hasAllergyNote', () => {
  it.each([
    'Alergia al maní',
    'ALÉRGICO a los mariscos',
    'alergico',
    'Allergy to nuts',
    'soy celíaca',
    'celiaco',
    'tengo celiaquía',
    'coeliac',
    'intolerante a la lactosa',
    'sin cebolla, alergia',
    'anafilaxia',
    'sin gluten por favor',
    'sin lactosa',
  ])('detects "%s"', (text) => {
    expect(hasAllergyNote([text])).toBe(true);
  });

  it.each([
    'sin cebolla',
    'Galería',
    'malergia',
    'galergia',
    '',
    null,
    undefined,
    'extra picante',
    'bien cocido',
    'sin sal',
  ])('ignores %p', (text) => {
    expect(hasAllergyNote([text])).toBe(false);
  });

  it('detects a match in any element', () => {
    expect(hasAllergyNote([null, 'sin sal', 'alergia a la nuez'])).toBe(true);
    expect(hasAllergyNote([])).toBe(false);
  });
});
