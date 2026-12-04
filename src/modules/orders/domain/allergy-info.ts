import {
  ALLERGEN_TAGS,
  type AllergenTag,
} from '../../menus/domain/dietary-tags';

export const ALLERGEN_PRINT_LABELS: Record<AllergenTag, string> = {
  GLUTEN: 'gluten',
  LACTOSE: 'lactosa',
  NUTS: 'frutos secos',
  EGG: 'huevo',
  SEAFOOD: 'mariscos',
};

export function allergensOf(
  tags: readonly string[] | null | undefined,
): AllergenTag[] {
  if (!tags || tags.length === 0) {
    return [];
  }

  return ALLERGEN_TAGS.filter((tag) => tags.includes(tag));
}

export function allergenPrintLabels(
  tags: readonly string[] | null | undefined,
): string[] {
  return allergensOf(tags).map((tag) => ALLERGEN_PRINT_LABELS[tag]);
}

export const ALLERGY_NOTE_PATTERN =
  /(?<![a-z])(al+erg|anafila|anaphyla|celiac|celiaq|coeliac|intoleran|gluten|lactos)/;

export function hasAllergyNote(
  texts: ReadonlyArray<string | null | undefined>,
): boolean {
  return texts.some(
    (text) =>
      !!text &&
      ALLERGY_NOTE_PATTERN.test(
        text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
      ),
  );
}
