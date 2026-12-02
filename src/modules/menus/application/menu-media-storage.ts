import type { Logger } from '@nestjs/common';
import type { SupabaseService } from '../../../common/supabase/supabase.service';

export const MENU_MEDIA_BUCKET = 'menu-media';

const REMOVE_CHUNK_SIZE = 100;

export const menuItemImagePath = (menuItemId: string): string =>
  `menu-items/${menuItemId}/primary`;

export const modifierOptionImagePath = (modifierOptionId: string): string =>
  `modifier-options/${modifierOptionId}/primary`;

export async function removeMenuMediaObjects(
  supabaseService: SupabaseService,
  paths: string[],
  logger: Logger,
): Promise<void> {
  for (let start = 0; start < paths.length; start += REMOVE_CHUNK_SIZE) {
    const chunk = paths.slice(start, start + REMOVE_CHUNK_SIZE);

    try {
      const { error } = await supabaseService.adminClient.storage
        .from(MENU_MEDIA_BUCKET)
        .remove(chunk);

      if (error) {
        logger.warn(
          `No se pudieron borrar ${chunk.length} imagenes de la carta: ${error.message}`,
        );
      }
    } catch (error) {
      logger.warn(
        `No se pudieron borrar ${chunk.length} imagenes de la carta: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
