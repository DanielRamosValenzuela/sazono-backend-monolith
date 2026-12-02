import { MenuCategoryStatus, PreparationStationStatus } from '@prisma/client';
import { effectiveMin } from '../domain/modifier-tree';
import {
  keepReachableCategories,
  type CategoryTreeNode,
} from './menu-category-tree';
import {
  collectModifierWarnings,
  type ModifierGroupRecord,
} from './menu-mapper';

export type MenuPublishIssueCode =
  | 'NO_ORDERABLE_ITEMS'
  | 'ITEM_PRICE_INVALID'
  | 'ITEM_UNSATISFIABLE_GROUP'
  | 'ITEM_STATION_INACTIVE'
  | 'ITEM_PRICE_ZERO'
  | 'GROUP_EMPTY'
  | 'OPTION_REQUIRED_SUBGROUP_UNAVAILABLE';

export type MenuPublishIssue = {
  code: MenuPublishIssueCode;
  message: string;
  itemName?: string;
  groupName?: string;
  optionName?: string;
};

export type MenuPublishCheck = {
  errors: MenuPublishIssue[];
  warnings: MenuPublishIssue[];
};

type CheckedItem = {
  name: string;
  price: { toString(): string };
  isAvailable: boolean;
  preparationStation: { status: PreparationStationStatus };
  modifierGroups: Array<{ modifierGroup: ModifierGroupRecord }>;
};

type CheckedCategory = CategoryTreeNode & {
  status: MenuCategoryStatus;
  items: CheckedItem[];
};

const isStructurallyUnsatisfiable = (group: ModifierGroupRecord): boolean => {
  const min = effectiveMin(group);
  const max = group.selectionType === 'ONE' ? 1 : group.maxSelect;

  return group.options.length < min || (max !== null && min > max);
};

export const collectPublishIssues = (
  categories: CheckedCategory[],
): MenuPublishCheck => {
  const errors: MenuPublishIssue[] = [];
  const warnings: MenuPublishIssue[] = [];
  const emptyGroupsSeen = new Set<string>();
  const rootGroups: ModifierGroupRecord[] = [];
  let orderableItems = 0;

  const reachable = keepReachableCategories(
    categories.filter(
      (category) => category.status === MenuCategoryStatus.ACTIVE,
    ),
  );

  for (const item of reachable.flatMap((category) => category.items)) {
    const price = item.price.toString();
    const groups = item.modifierGroups.map((link) => link.modifierGroup);
    rootGroups.push(...groups);

    if (!/^[0-9]+$/.test(price)) {
      errors.push({
        code: 'ITEM_PRICE_INVALID',
        message: `El producto "${item.name}" tiene un precio inválido (${price}). Corrígelo a un entero en pesos antes de publicar.`,
        itemName: item.name,
      });
    } else if (price === '0' && item.isAvailable) {
      warnings.push({
        code: 'ITEM_PRICE_ZERO',
        message: `El producto "${item.name}" tiene precio $0.`,
        itemName: item.name,
      });
    }

    if (!item.isAvailable) {
      continue;
    }

    let orderable = true;

    for (const group of groups) {
      if (isStructurallyUnsatisfiable(group)) {
        orderable = false;
        errors.push({
          code: 'ITEM_UNSATISFIABLE_GROUP',
          message: `El producto "${item.name}" no se puede pedir: el grupo "${group.name}" exige más opciones de las que tiene.`,
          itemName: item.name,
          groupName: group.name,
        });
      } else if (group.options.length === 0 && !emptyGroupsSeen.has(group.id)) {
        emptyGroupsSeen.add(group.id);
        warnings.push({
          code: 'GROUP_EMPTY',
          message: `El grupo "${group.name}" no tiene opciones.`,
          itemName: item.name,
          groupName: group.name,
        });
      }
    }

    if (item.preparationStation.status !== PreparationStationStatus.ACTIVE) {
      orderable = false;
      warnings.push({
        code: 'ITEM_STATION_INACTIVE',
        message: `El producto "${item.name}" está en una estación inactiva y no se podrá pedir hasta reactivarla.`,
        itemName: item.name,
      });
    }

    if (orderable) {
      orderableItems += 1;
    }
  }

  if (orderableItems === 0) {
    errors.unshift({
      code: 'NO_ORDERABLE_ITEMS',
      message:
        'La carta debe tener al menos un producto disponible, con estación activa, en una categoría activa para publicarse.',
    });
  }

  for (const warning of collectModifierWarnings(rootGroups)) {
    warnings.push({
      ...warning,
      message: `La opción "${warning.optionName}" no se podrá elegir porque su grupo "${warning.groupName}" es obligatorio y no tiene opciones disponibles.`,
    });
  }

  return { errors, warnings };
};
