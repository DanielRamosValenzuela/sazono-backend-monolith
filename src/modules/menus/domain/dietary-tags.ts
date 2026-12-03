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
