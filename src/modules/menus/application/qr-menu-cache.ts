import { randomUUID } from 'node:crypto';
import type { CacheStore } from '../../../common/cache/cache-store';

export const QR_MENU_CACHE_TTL_MS = 30_000;
const QR_MENU_STAMP_TTL_MS = QR_MENU_CACHE_TTL_MS * 10;
const NO_STAMP = '0';

const stampKey = (branchId: string) => `qr-menu-stamp:${branchId}`;

export async function qrMenuCacheKey(
  cache: CacheStore,
  branchId: string,
  menuId: string,
  version: number,
  locale: string | undefined,
): Promise<string> {
  const stamp = (await cache.get<string>(stampKey(branchId))) ?? NO_STAMP;

  return `qr-menu:${menuId}:${version}:${locale ?? 'default'}:${stamp}`;
}

export function invalidateQrMenuCache(
  cache: CacheStore,
  branchId: string,
): Promise<void> {
  return cache.set(stampKey(branchId), randomUUID(), QR_MENU_STAMP_TTL_MS);
}
