export const DIETARY_TAGS = [
  'GLUTEN',
  'LACTOSE',
  'NUTS',
  'EGG',
  'SEAFOOD',
  'VEGETARIAN',
  'VEGAN',
  'SPICY',
] as const;

export type DietaryTag = (typeof DIETARY_TAGS)[number];

export const ALLERGEN_TAGS = [
  'GLUTEN',
  'LACTOSE',
  'NUTS',
  'EGG',
  'SEAFOOD',
] as const;

export type AllergenTag = (typeof ALLERGEN_TAGS)[number];
