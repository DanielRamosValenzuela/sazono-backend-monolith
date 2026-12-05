import { MAX_URL } from '../../domain/menu-transfer';
import { MENU_MEDIA_BUCKET } from '../menu-media-storage';
import { hasInvalidChars } from './menu-transfer-text';

const PATH_PATTERN = new RegExp(
  `^/storage/v1/object/public/${MENU_MEDIA_BUCKET}/menu-items/[0-9a-fA-F-]{36}/[A-Za-z0-9._-]{1,120}$`,
);
const VERSION_QUERY = /^\?v=[0-9]{1,16}$/;

function originOf(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function isAllowedMenuImageUrl(
  url: unknown,
  supabaseUrl: string | null | undefined,
): url is string {
  if (
    typeof url !== 'string' ||
    url.length === 0 ||
    url.length > MAX_URL ||
    url !== url.trim() ||
    hasInvalidChars(url)
  ) {
    return false;
  }

  const allowedOrigin = originOf(supabaseUrl);

  if (!allowedOrigin || allowedOrigin === 'null') {
    return false;
  }

  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  return (
    parsed.href === url &&
    parsed.origin === allowedOrigin &&
    parsed.username === '' &&
    parsed.password === '' &&
    !url.includes('#') &&
    PATH_PATTERN.test(parsed.pathname) &&
    (!url.includes('?') || VERSION_QUERY.test(parsed.search))
  );
}
