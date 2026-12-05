import {
  MenuStatus,
  PreparationStationStatus,
  type Prisma,
} from '@prisma/client';
import type { ImportPlan } from '../../domain/menu-transfer';
import type { MenuListItemResponseDto } from '../../presentation/http/dto/menus.dto';
import { acquireMenuLock } from '../acquire-menu-lock';
import { mapMenuListItem } from '../menu-mapper';
import { nextMenuVersion } from '../menu-version';
import { normalizeKey } from './menu-transfer-text';

const MAX_LEVEL = 3;
const TRANSLATION_CHUNK = 5000;

export type WriteMenuImportResult = {
  menu: MenuListItemResponseDto;
  version: number;
  stationsCreated: string[];
};

async function writeStations(
  tx: Prisma.TransactionClient,
  plan: ImportPlan,
  branchId: string,
): Promise<{ remap: Map<string, string>; created: string[] }> {
  const remap = new Map<string, string>();
  const created: string[] = [];

  if (plan.stationsToCreate.length === 0) {
    return { remap, created };
  }

  await acquireMenuLock(tx, `menu-import-stations:${branchId}`);

  const existing = await tx.preparationStation.findMany({
    where: { branchId },
    select: { id: true, name: true },
  });
  const byName = new Map(
    existing.map((station) => [normalizeKey(station.name), station.id]),
  );
  const toCreate = plan.stationsToCreate.filter((station) => {
    const existingId = byName.get(normalizeKey(station.name));

    if (existingId) {
      remap.set(station.id, existingId);
    }

    return existingId === undefined;
  });

  if (toCreate.length > 0) {
    await tx.preparationStation.createMany({
      data: toCreate.map((station) => ({
        id: station.id,
        branchId,
        name: station.name,
        stationType: station.stationType,
        status: PreparationStationStatus.ACTIVE,
      })),
    });
    created.push(...toCreate.map((station) => station.name));
  }

  return { remap, created };
}

async function writeModifierTree(
  tx: Prisma.TransactionClient,
  plan: ImportPlan,
  branchId: string,
): Promise<void> {
  for (let level = 1; level <= MAX_LEVEL; level += 1) {
    const groups = plan.groups.filter((group) => group.level === level);
    const options = plan.options.filter((option) => option.level === level);

    if (groups.length > 0) {
      await tx.modifierGroup.createMany({
        data: groups.map((group) => ({
          id: group.id,
          branchId,
          parentOptionId: group.parentOptionId,
          name: group.name,
          selectionType: group.selectionType,
          minSelect: group.minSelect,
          maxSelect: group.maxSelect,
          isRequired: group.isRequired,
          sortOrder: group.sortOrder,
        })),
      });
    }

    if (options.length > 0) {
      await tx.modifierOption.createMany({
        data: options.map((option) => ({
          id: option.id,
          modifierGroupId: option.modifierGroupId,
          name: option.name,
          priceDelta: option.priceDelta,
          isAvailable: option.isAvailable,
          sortOrder: option.sortOrder,
        })),
      });
    }
  }
}

export async function writeMenuImportPlan(
  tx: Prisma.TransactionClient,
  plan: ImportPlan,
  args: { branchId: string },
): Promise<WriteMenuImportResult> {
  const { branchId } = args;
  const { remap, created } = await writeStations(tx, plan, branchId);

  await writeModifierTree(tx, plan, branchId);

  const version = await nextMenuVersion(tx, branchId);

  await tx.menu.create({
    data: {
      id: plan.menu.id,
      branchId,
      name: plan.menu.name,
      defaultLanguage: plan.menu.defaultLanguage,
      status: MenuStatus.DRAFT,
      version,
    },
  });

  if (plan.categories.length > 0) {
    await tx.menuCategory.createMany({
      data: plan.categories.map((category) => ({
        id: category.id,
        menuId: plan.menu.id,
        name: category.name,
        sortOrder: category.sortOrder,
        status: category.status,
        parentId: category.parentId,
        ...(category.availability === null
          ? {}
          : {
              availability: category.availability,
            }),
      })),
    });
  }

  if (plan.items.length > 0) {
    await tx.menuItem.createMany({
      data: plan.items.map((item) => ({
        id: item.id,
        menuCategoryId: item.categoryId,
        name: item.name,
        description: item.description,
        price: item.price,
        sku: item.sku,
        itemType: item.itemType,
        preparationStationId:
          remap.get(item.preparationStationId) ?? item.preparationStationId,
        isAvailable: item.isAvailable,
        dietaryTags: item.dietaryTags,
        sortOrder: item.sortOrder,
      })),
    });
  }

  const media = plan.items.flatMap((item) =>
    item.imageUrl
      ? [
          {
            menuItemId: item.id,
            mediaType: 'IMAGE',
            url: item.imageUrl,
            sortOrder: 0,
          },
        ]
      : [],
  );

  if (media.length > 0) {
    await tx.menuItemMedia.createMany({ data: media });
  }

  const links = plan.items.flatMap((item) =>
    item.groupLinks.map((link) => ({
      menuItemId: item.id,
      modifierGroupId: link.modifierGroupId,
      sortOrder: link.sortOrder,
    })),
  );

  if (links.length > 0) {
    await tx.menuItemModifierGroup.createMany({ data: links });
  }

  for (
    let start = 0;
    start < plan.translations.length;
    start += TRANSLATION_CHUNK
  ) {
    await tx.translation.createMany({
      data: plan.translations
        .slice(start, start + TRANSLATION_CHUNK)
        .map((translation) => ({
          entityType: translation.entityType,
          entityId: translation.entityId,
          locale: translation.locale,
          fieldName: translation.fieldName,
          translatedValue: translation.translatedValue,
        })),
      skipDuplicates: true,
    });
  }

  const itemsByCategory = new Map<string, number>();

  for (const item of plan.items) {
    itemsByCategory.set(
      item.categoryId,
      (itemsByCategory.get(item.categoryId) ?? 0) + 1,
    );
  }

  const menu = mapMenuListItem(
    {
      id: plan.menu.id,
      branchId,
      name: plan.menu.name,
      status: MenuStatus.DRAFT,
      version,
      publishedAt: null,
      defaultLanguage: plan.menu.defaultLanguage,
      categories: plan.categories.map((category) => ({
        _count: { items: itemsByCategory.get(category.id) ?? 0 },
      })),
    },
    false,
  );

  return { menu, version, stationsCreated: created };
}
