import { createHash } from 'node:crypto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';

export const MENU_MEDIA_BUCKET = 'menu-media';
export const MENU_MEDIA_CACHE_CONTROL = '31536000';

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function buildMediaStoragePath(
  folder: string,
  ownerId: string,
  file: { buffer: Buffer; mimetype: string },
): string {
  const hash = createHash('sha256')
    .update(file.buffer)
    .digest('hex')
    .slice(0, 16);

  return `${folder}/${ownerId}/${hash}.${EXTENSION_BY_MIME_TYPE[file.mimetype] ?? 'img'}`;
}

export function storagePathFromPublicUrl(
  url: string | null | undefined,
): string | null {
  const marker = `/${MENU_MEDIA_BUCKET}/`;
  const index = url ? url.indexOf(marker) : -1;

  if (!url || index === -1) {
    return null;
  }

  return decodeURIComponent(url.slice(index + marker.length).split('?')[0]);
}

export async function removeStoredMedia(
  supabaseService: SupabaseService,
  urls: Array<string | null | undefined>,
): Promise<void> {
  const paths = [
    ...new Set(
      urls
        .map((url) => storagePathFromPublicUrl(url))
        .filter((path): path is string => path !== null),
    ),
  ];

  if (paths.length === 0) {
    return;
  }

  try {
    await supabaseService.adminClient.storage
      .from(MENU_MEDIA_BUCKET)
      .remove(paths);
  } catch {
    return;
  }
}

export async function removeUnsharedMenuItemMedia(
  prisma: PrismaService,
  supabaseService: SupabaseService,
  menuItemId: string,
  urls: string[],
): Promise<void> {
  if (urls.length === 0) {
    return;
  }

  const shared = await prisma.menuItemMedia.findMany({
    where: { url: { in: urls }, menuItemId: { not: menuItemId } },
    select: { url: true },
  });
  const sharedUrls = new Set(shared.map((row) => row.url));

  await removeStoredMedia(
    supabaseService,
    urls.filter((url) => !sharedUrls.has(url)),
  );
}

export async function removeUnreferencedMenuItemMedia(
  prisma: PrismaService,
  supabaseService: SupabaseService,
  urls: Array<string | null | undefined>,
): Promise<void> {
  const candidates = [
    ...new Set(urls.filter((url): url is string => Boolean(url))),
  ];

  if (candidates.length === 0) {
    return;
  }

  const referenced = await prisma.menuItemMedia.findMany({
    where: { url: { in: candidates } },
    select: { url: true },
  });
  const referencedUrls = new Set(referenced.map((row) => row.url));

  await removeStoredMedia(
    supabaseService,
    candidates.filter((url) => !referencedUrls.has(url)),
  );
}
