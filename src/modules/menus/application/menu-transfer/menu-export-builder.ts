import type {
  MenuCategoryStatus,
  MenuItemType,
  ModifierSelectionType,
  PreparationStationType,
} from '@prisma/client';
import {
  MENU_TRANSFER_FORMAT,
  MENU_TRANSFER_VERSION,
  type CategoryDoc,
  type CategoryTranslationsDoc,
  type GroupDoc,
  type ItemDoc,
  type ItemTranslationsDoc,
  type MenuTransferDocument,
  type StationDoc,
  type TransferLocale,
} from '../../domain/menu-transfer';
import { parseStoredAvailability } from '../../domain/availability-schedule';
import { keepReachableCategories } from '../menu-category-tree';
import {
  groupTranslationsByEntity,
  type TranslationEntry,
  type TranslationRecord,
} from '../menu-mapper';

type DecimalLike = { toString(): string } | string | number;

export type ExportOption = {
  id: string;
  name: string;
  priceDelta: DecimalLike;
  isAvailable: boolean;
  sortOrder: number;
  imageUrl: string | null;
  createdAt?: Date;
  childGroups?: ExportGroup[];
};

export type ExportGroup = {
  id: string;
  name: string;
  selectionType: ModifierSelectionType;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  sortOrder: number;
  options: ExportOption[];
};

export type ExportItem = {
  id: string;
  name: string;
  description: string | null;
  price: DecimalLike;
  sku: string | null;
  itemType: MenuItemType;
  isAvailable: boolean;
  dietaryTags: string[];
  sortOrder: number;
  media: Array<{ id?: string; url: string; sortOrder: number }>;
  preparationStation: { name: string; stationType: PreparationStationType };
  modifierGroups: Array<{ sortOrder: number; modifierGroup: ExportGroup }>;
};

export type ExportCategory = {
  id: string;
  name: string;
  sortOrder: number;
  status: MenuCategoryStatus;
  parentId: string | null;
  availability?: unknown;
  items: ExportItem[];
};

export type ExportMenu = {
  name: string;
  defaultLanguage: string;
  categories: ExportCategory[];
};

export type BuildTransferInput = {
  menu: ExportMenu;
  branchName: string;
  translations: TranslationRecord[];
  exportedAt: Date;
};

const TRANSFER_LOCALE_SET: readonly string[] = ['es', 'en'];

function compareText(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  return left > right ? 1 : 0;
}

function bySortOrderNameId(
  left: { sortOrder: number; name: string; id: string },
  right: { sortOrder: number; name: string; id: string },
): number {
  return (
    left.sortOrder - right.sortOrder ||
    compareText(left.name, right.name) ||
    compareText(left.id, right.id)
  );
}

function byOptionOrder(left: ExportOption, right: ExportOption): number {
  return (
    left.sortOrder - right.sortOrder ||
    (left.createdAt?.getTime() ?? 0) - (right.createdAt?.getTime() ?? 0) ||
    compareText(left.id, right.id)
  );
}

function wholeNumber(value: DecimalLike): string {
  return Number(String(value)).toFixed(0);
}

function transferEntries(
  entries: TranslationEntry[] | undefined,
): Array<TranslationEntry & { locale: TransferLocale }> {
  return (entries ?? []).filter(
    (entry): entry is TranslationEntry & { locale: TransferLocale } =>
      TRANSFER_LOCALE_SET.includes(entry.locale),
  );
}

function nameTranslations(
  entries: TranslationEntry[] | undefined,
): CategoryTranslationsDoc {
  const result: CategoryTranslationsDoc = {};

  for (const entry of transferEntries(entries)) {
    result[entry.locale] = { name: entry.name };
  }

  return result;
}

function itemTranslations(
  entries: TranslationEntry[] | undefined,
): ItemTranslationsDoc {
  const result: ItemTranslationsDoc = {};

  for (const entry of transferEntries(entries)) {
    result[entry.locale] = {
      name: entry.name,
      description: entry.description,
    };
  }

  return result;
}

export function buildTransferDocument(
  input: BuildTransferInput,
): MenuTransferDocument {
  const translationsByEntity = groupTranslationsByEntity(input.translations);
  const stations = new Map<string, StationDoc>();
  const groupKeys = new Map<string, string>();
  const rootGroups: GroupDoc[] = [];

  const buildGroup = (group: ExportGroup, key?: string): GroupDoc => ({
    ...(key === undefined ? {} : { key }),
    name: group.name,
    selectionType: group.selectionType,
    minSelect: group.minSelect,
    maxSelect: group.maxSelect,
    isRequired: group.isRequired,
    translations: nameTranslations(translationsByEntity.get(group.id)),
    options: [...group.options].sort(byOptionOrder).map((option) => ({
      name: option.name,
      priceDelta: wholeNumber(option.priceDelta),
      isAvailable: option.isAvailable,
      imageUrl: option.imageUrl,
      translations: nameTranslations(translationsByEntity.get(option.id)),
      childGroups: [...(option.childGroups ?? [])]
        .sort(bySortOrderNameId)
        .map((child) => buildGroup(child)),
    })),
  });

  const keyFor = (group: ExportGroup): string => {
    const existing = groupKeys.get(group.id);

    if (existing) {
      return existing;
    }

    const key = `g${groupKeys.size + 1}`;
    groupKeys.set(group.id, key);
    rootGroups.push(buildGroup(group, key));

    return key;
  };

  const buildItem = (item: ExportItem): ItemDoc => {
    const station = item.preparationStation;

    if (!stations.has(station.name)) {
      stations.set(station.name, {
        name: station.name,
        stationType: station.stationType,
      });
    }

    const image = [...item.media].sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        compareText(left.id ?? '', right.id ?? ''),
    )[0];

    return {
      name: item.name,
      description: item.description === '' ? null : item.description,
      price: wholeNumber(item.price),
      sku: item.sku,
      itemType: item.itemType,
      station: station.name,
      isAvailable: item.isAvailable,
      dietaryTags: [...item.dietaryTags],
      imageUrl: image?.url ?? null,
      translations: itemTranslations(translationsByEntity.get(item.id)),
      modifierGroups: [...item.modifierGroups]
        .sort(
          (left, right) =>
            left.sortOrder - right.sortOrder ||
            compareText(left.modifierGroup.name, right.modifierGroup.name) ||
            compareText(left.modifierGroup.id, right.modifierGroup.id),
        )
        .map((link) => keyFor(link.modifierGroup)),
    };
  };

  const reachable = keepReachableCategories(input.menu.categories);
  const childrenOf = new Map<string | null, ExportCategory[]>();

  for (const category of reachable) {
    const siblings = childrenOf.get(category.parentId) ?? [];
    siblings.push(category);
    childrenOf.set(category.parentId, siblings);
  }

  const buildCategories = (parentId: string | null): CategoryDoc[] =>
    [...(childrenOf.get(parentId) ?? [])]
      .sort(bySortOrderNameId)
      .map((category) => ({
        name: category.name,
        status: category.status,
        availability: parseStoredAvailability(category.availability),
        translations: nameTranslations(translationsByEntity.get(category.id)),
        items: [...category.items].sort(bySortOrderNameId).map(buildItem),
        children: buildCategories(category.id),
      }));

  const categories = buildCategories(null);

  return {
    format: MENU_TRANSFER_FORMAT,
    version: MENU_TRANSFER_VERSION,
    exportedAt: input.exportedAt.toISOString(),
    source: { branchName: input.branchName, menuName: input.menu.name },
    menu: {
      name: input.menu.name,
      defaultLanguage: input.menu.defaultLanguage === 'en' ? 'en' : 'es',
    },
    stations: [...stations.values()],
    modifierGroups: rootGroups,
    categories,
  };
}
