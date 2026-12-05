import type {
  MenuCategoryStatus,
  MenuItemType,
  MenuStatus,
  ModifierSelectionType,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import {
  findUnsatisfiedChildGroup,
  isOptionEffectivelyAvailable,
  type ModifierTreeGroup,
  type ModifierTreeOption,
} from '../domain/modifier-tree';
import { parseStoredAvailability } from '../domain/availability-schedule';
import type {
  MenuDetailResponseDto,
  MenuListItemResponseDto,
  ModifierGroupResponseDto,
  ModifierOptionResponseDto,
  PreparationStationResponseDto,
  QrMenuResponseDto,
  QrModifierGroupDto,
} from '../presentation/http/dto/menus.dto';

type ModifierOptionRecord = {
  id: string;
  name: string;
  priceDelta: { toString(): string };
  isAvailable: boolean;
  sortOrder: number;
  imageUrl: string | null;
  childGroups?: ModifierGroupRecord[];
};

export type ModifierGroupRecord = {
  id: string;
  branchId: string;
  parentOptionId?: string | null;
  name: string;
  selectionType: ModifierSelectionType;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  sortOrder: number;
  options: ModifierOptionRecord[];
};

const toTreeGroup = (group: ModifierGroupRecord): ModifierTreeGroup => ({
  ...group,
  options: group.options.map(toTreeOption),
});

const toTreeOption = (option: ModifierOptionRecord): ModifierTreeOption => ({
  ...option,
  priceDelta: option.priceDelta as ModifierTreeOption['priceDelta'],
  childGroups: (option.childGroups ?? []).map(toTreeGroup),
});

export const mapModifierOption = (
  option: ModifierOptionRecord,
  depth = 1,
  publicView = false,
  translations?: Map<string, TranslationEntry[]>,
): ModifierOptionResponseDto => {
  const available = publicView
    ? isOptionEffectivelyAvailable(toTreeOption(option))
    : option.isAvailable;

  return {
    modifierOptionId: option.id,
    name: option.name,
    priceDelta: option.priceDelta.toString(),
    isAvailable: available,
    sortOrder: option.sortOrder,
    imageUrl: option.imageUrl,
    childGroups:
      publicView && !available
        ? []
        : (option.childGroups ?? []).map((group) =>
            mapModifierGroup(group, depth + 1, publicView, translations),
          ),
    ...(translations
      ? { translations: translations.get(option.id) ?? [] }
      : {}),
  };
};

export const mapModifierGroup = (
  group: ModifierGroupRecord,
  depth = 1,
  publicView = false,
  translations?: Map<string, TranslationEntry[]>,
): ModifierGroupResponseDto => ({
  modifierGroupId: group.id,
  branchId: group.branchId,
  parentOptionId: group.parentOptionId ?? null,
  depth,
  name: group.name,
  selectionType: group.selectionType,
  minSelect: group.minSelect,
  maxSelect: group.maxSelect,
  isRequired: group.isRequired,
  sortOrder: group.sortOrder,
  options: group.options.map((option) =>
    mapModifierOption(option, depth, publicView, translations),
  ),
  ...(translations ? { translations: translations.get(group.id) ?? [] } : {}),
});

export type MenuPublishWarning = {
  code: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE';
  optionName: string;
  groupName: string;
};

export const collectModifierWarnings = (
  groups: ModifierGroupRecord[],
): MenuPublishWarning[] => {
  const seen = new Set<string>();
  const warnings: MenuPublishWarning[] = [];

  const visit = (group: ModifierTreeGroup): void => {
    for (const option of group.options) {
      const blocking = option.isAvailable
        ? findUnsatisfiedChildGroup(option)
        : undefined;

      if (blocking && !seen.has(option.id)) {
        seen.add(option.id);
        warnings.push({
          code: 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE',
          optionName: option.name,
          groupName: blocking.name,
        });
      }

      (option.childGroups ?? []).forEach(visit);
    }
  };

  groups.map(toTreeGroup).forEach(visit);

  return warnings;
};

export const mapMenuItemModifierGroups = (
  links: Array<{ sortOrder: number; modifierGroup: ModifierGroupRecord }>,
  publicView = false,
  translations?: Map<string, TranslationEntry[]>,
): ModifierGroupResponseDto[] =>
  [...links]
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((link) =>
      mapModifierGroup(link.modifierGroup, 1, publicView, translations),
    );

export type TranslationEntry = {
  locale: string;
  name: string;
  description: string | null;
};

export type TranslationRecord = {
  entityId: string;
  locale: string;
  fieldName: string;
  translatedValue: string;
};

export const groupTranslationsByEntity = (
  rows: TranslationRecord[],
): Map<string, TranslationEntry[]> => {
  const byEntityAndLocale = new Map<string, Map<string, TranslationEntry>>();

  for (const row of rows) {
    const byLocale =
      byEntityAndLocale.get(row.entityId) ??
      new Map<string, TranslationEntry>();
    const entry = byLocale.get(row.locale) ?? {
      locale: row.locale,
      name: '',
      description: null,
    };

    if (row.fieldName === 'name') {
      entry.name = row.translatedValue;
    } else if (row.fieldName === 'description') {
      entry.description = row.translatedValue;
    }

    byLocale.set(row.locale, entry);
    byEntityAndLocale.set(row.entityId, byLocale);
  }

  const result = new Map<string, TranslationEntry[]>();

  for (const [entityId, byLocale] of byEntityAndLocale) {
    result.set(
      entityId,
      [...byLocale.values()].filter((entry) => entry.name.length > 0),
    );
  }

  return result;
};

export const MENU_COUNTS_INCLUDE = {
  categories: { select: { _count: { select: { items: true } } } },
} as const;

type MenuSummaryWithRelations = {
  id: string;
  branchId: string;
  name: string;
  status: MenuStatus;
  version: number;
  publishedAt: Date | null;
  defaultLanguage: string;
  categories: Array<{ _count: { items: number } }>;
};

type MenuDetailWithRelations = {
  id: string;
  branchId: string;
  name: string;
  status: MenuStatus;
  version: number;
  publishedAt: Date | null;
  defaultLanguage: string;
  categories: Array<{
    id: string;
    name: string;
    sortOrder: number;
    status: MenuCategoryStatus;
    parentId: string | null;
    availability: unknown;
    items: Array<{
      id: string;
      name: string;
      description: string | null;
      price: { toString(): string };
      sku: string | null;
      itemType: MenuItemType;
      isAvailable: boolean;
      dietaryTags: string[];
      sortOrder: number;
      media: Array<{ url: string }>;
      preparationStation: {
        id: string;
        name: string;
        stationType: PreparationStationType;
        status: PreparationStationStatus;
      };
      modifierGroups: Array<{
        sortOrder: number;
        modifierGroup: ModifierGroupRecord;
      }>;
    }>;
  }>;
};

type PreparationStationRecord = {
  id: string;
  branchId: string;
  name: string;
  stationType: PreparationStationType;
  status: PreparationStationStatus;
};

export const mapPreparationStation = (
  station: PreparationStationRecord,
): PreparationStationResponseDto => ({
  preparationStationId: station.id,
  branchId: station.branchId,
  name: station.name,
  stationType: station.stationType,
  status: station.status,
});

export const mapMenuListItem = (
  menu: MenuSummaryWithRelations,
  isDefaultMenu: boolean,
): MenuListItemResponseDto => ({
  menuId: menu.id,
  branchId: menu.branchId,
  name: menu.name,
  status: menu.status,
  version: menu.version,
  defaultLanguage: menu.defaultLanguage,
  publishedAt: menu.publishedAt?.toISOString() ?? null,
  isDefaultMenu,
  categoryCount: menu.categories.length,
  itemCount: menu.categories.reduce(
    (total, category) => total + category._count.items,
    0,
  ),
});

export const mapMenuDetail = (
  menu: MenuDetailWithRelations,
  isDefaultMenu: boolean,
  translationsByEntity: Map<string, TranslationEntry[]> = new Map(),
  publicView = false,
  includeModifierTranslations = false,
): MenuDetailResponseDto => ({
  menuId: menu.id,
  branchId: menu.branchId,
  name: menu.name,
  status: menu.status,
  version: menu.version,
  defaultLanguage: menu.defaultLanguage,
  publishedAt: menu.publishedAt?.toISOString() ?? null,
  isDefaultMenu,
  categories: menu.categories.map((category) => ({
    menuCategoryId: category.id,
    name: category.name,
    sortOrder: category.sortOrder,
    status: category.status,
    parentId: category.parentId,
    availability: parseStoredAvailability(category.availability),
    translations: translationsByEntity.get(category.id) ?? [],
    items: category.items.map((item) => ({
      menuItemId: item.id,
      name: item.name,
      description: item.description,
      price: item.price.toString(),
      sku: item.sku,
      itemType: item.itemType,
      isAvailable: item.isAvailable,
      dietaryTags: item.dietaryTags,
      sortOrder: item.sortOrder,
      imageUrl: item.media[0]?.url ?? null,
      translations: translationsByEntity.get(item.id) ?? [],
      preparationStation: {
        preparationStationId: item.preparationStation.id,
        name: item.preparationStation.name,
        stationType: item.preparationStation.stationType,
        status: item.preparationStation.status,
      },
      modifierGroups: mapMenuItemModifierGroups(
        item.modifierGroups,
        publicView,
        includeModifierTranslations ? translationsByEntity : undefined,
      ),
    })),
  })),
});

type QrMenuSource = {
  id: string;
  name: string;
  defaultLanguage: string;
  categories: Array<{
    id: string;
    name: string;
    sortOrder: number;
    status: MenuCategoryStatus;
    parentId: string | null;
    availability: unknown;
    items: Array<{
      id: string;
      name: string;
      description: string | null;
      price: { toString(): string };
      itemType: MenuItemType;
      isAvailable: boolean;
      dietaryTags: string[];
      sortOrder: number;
      media: Array<{ url: string }>;
      modifierGroups: Array<{
        sortOrder: number;
        modifierGroup: ModifierGroupRecord;
      }>;
    }>;
  }>;
};

const translatedName = (
  entity: { name: string; translations?: TranslationEntry[] },
  locale?: string,
): string =>
  (locale
    ? entity.translations?.find((entry) => entry.locale === locale)?.name
    : undefined) || entity.name;

const toQrModifierGroup = (
  group: ModifierGroupResponseDto,
  locale?: string,
): QrModifierGroupDto => ({
  modifierGroupId: group.modifierGroupId,
  name: translatedName(group, locale),
  selectionType: group.selectionType,
  minSelect: group.minSelect,
  maxSelect: group.maxSelect,
  isRequired: group.isRequired,
  sortOrder: group.sortOrder,
  options: group.options.map((option) => ({
    modifierOptionId: option.modifierOptionId,
    name: translatedName(option, locale),
    priceDelta: option.priceDelta,
    isAvailable: option.isAvailable,
    sortOrder: option.sortOrder,
    imageUrl: option.imageUrl,
    childGroups: option.childGroups.map((child) =>
      toQrModifierGroup(child, locale),
    ),
  })),
});

export type QrMenuContent = Omit<
  QrMenuResponseDto,
  | 'qrOrderingEnabled'
  | 'orderingClosedReason'
  | 'nextOpenAt'
  | 'timeZone'
  | 'hasSchedule'
  | 'hiddenCategories'
  | 'table'
  | 'restaurantName'
  | 'branchName'
>;

export const mapQrMenu = (
  menu: QrMenuSource,
  translationsByEntity: Map<string, TranslationEntry[]> = new Map(),
  locale?: string,
): QrMenuContent => {
  const translationOf = (entityId: string): TranslationEntry | undefined =>
    locale
      ? translationsByEntity
          .get(entityId)
          ?.find((entry) => entry.locale === locale)
      : undefined;

  return {
    menuId: menu.id,
    name: menu.name,
    defaultLanguage: menu.defaultLanguage,
    categories: menu.categories.map((category) => ({
      menuCategoryId: category.id,
      name: translationOf(category.id)?.name || category.name,
      sortOrder: category.sortOrder,
      status: category.status,
      parentId: category.parentId,
      availability: parseStoredAvailability(category.availability),
      items: category.items.map((item) => {
        const translation = translationOf(item.id);

        return {
          menuItemId: item.id,
          name: translation?.name || item.name,
          description: translation?.description || item.description,
          price: item.price.toString(),
          itemType: item.itemType,
          isAvailable: item.isAvailable,
          dietaryTags: item.dietaryTags,
          sortOrder: item.sortOrder,
          imageUrl: item.media[0]?.url ?? null,
          modifierGroups: mapMenuItemModifierGroups(
            item.modifierGroups,
            true,
            translationsByEntity,
          ).map((group) => toQrModifierGroup(group, locale)),
        };
      }),
    })),
  };
};
