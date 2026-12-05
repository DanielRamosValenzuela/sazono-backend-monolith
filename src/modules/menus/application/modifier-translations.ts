import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { ModifierGroupRecord, TranslationRecord } from './menu-mapper';

export function collectModifierEntityIds(
  groups: ModifierGroupRecord[],
): string[] {
  const ids = new Set<string>();

  const visit = (group: ModifierGroupRecord): void => {
    ids.add(group.id);

    for (const option of group.options) {
      ids.add(option.id);
      (option.childGroups ?? []).forEach(visit);
    }
  };

  groups.forEach(visit);

  return [...ids];
}

export async function findModifierTranslations(
  prisma: Pick<PrismaService, 'translation'>,
  groups: ModifierGroupRecord[],
): Promise<TranslationRecord[]> {
  const ids = collectModifierEntityIds(groups);

  if (ids.length === 0) {
    return [];
  }

  return prisma.translation.findMany({ where: { entityId: { in: ids } } });
}
