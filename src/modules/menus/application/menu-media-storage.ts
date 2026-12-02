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

const COPY_CONCURRENCY = 5;

export const menuItemImageUrl = (
  supabaseService: SupabaseService,
  menuItemId: string,
): string =>
  supabaseService.adminClient.storage
    .from(MENU_MEDIA_BUCKET)
    .getPublicUrl(menuItemImagePath(menuItemId)).data.publicUrl;

export async function copyMenuItemImages(
  supabaseService: SupabaseService,
  pairs: { fromItemId: string; toItemId: string }[],
  logger: Logger,
): Promise<string[]> {
  const failedItemIds: string[] = [];

  for (let start = 0; start < pairs.length; start += COPY_CONCURRENCY) {
    await Promise.all(
      pairs.slice(start, start + COPY_CONCURRENCY).map(async (pair) => {
        try {
          const { error } = await supabaseService.adminClient.storage
            .from(MENU_MEDIA_BUCKET)
            .copy(
              menuItemImagePath(pair.fromItemId),
              menuItemImagePath(pair.toItemId),
            );

          if (error) {
            throw error;
          }
        } catch (error) {
          logger.warn(
            `No se pudo copiar la imagen del item ${pair.fromItemId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          failedItemIds.push(pair.toItemId);
        }
      }),
    );
  }

  return failedItemIds;
}
