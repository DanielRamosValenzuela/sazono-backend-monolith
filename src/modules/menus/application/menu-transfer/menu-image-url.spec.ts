import { isAllowedMenuImageUrl } from './menu-image-url';

describe('isAllowedMenuImageUrl', () => {
  const host = 'https://abc.supabase.co';
  const base = `${host}/storage/v1/object/public/menu-media/menu-items`;
  const uuid = '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';

  it('accepts the legacy and the current storage shapes and returns them untouched', () => {
    const urls = [
      `${base}/${uuid}/primary`,
      `${base}/${uuid}/0123456789abcdef.webp?v=1733300000000`,
      `${base}/${uuid}/0123456789abcdef.webp`,
    ];

    for (const url of urls) {
      expect(isAllowedMenuImageUrl(url, host)).toBe(true);
    }
  });

  it('rejects other schemes, hosts, ports, buckets and folders', () => {
    const rejected = [
      `http://abc.supabase.co/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp`,
      `https://abc.supabase.co.evil.com/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp`,
      `https://evil.com/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp`,
      `https://abc.supabase.co:8443/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp`,
      `${host}/storage/v1/object/public/other-bucket/menu-items/${uuid}/a.webp`,
      `${host}/storage/v1/object/public/menu-media/modifier-options/${uuid}/a.webp`,
      'https://example.com/x.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
    ];

    for (const url of rejected) {
      expect(isAllowedMenuImageUrl(url, host)).toBe(false);
    }
  });

  it('rejects credentials, fragments and queries other than v=<digits>', () => {
    const rejected = [
      `https://user:pass@abc.supabase.co/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp`,
      `${base}/${uuid}/a.webp#x`,
      `${base}/${uuid}/a.webp#`,
      `${base}/${uuid}/a.webp?w=100`,
      `${base}/${uuid}/a.webp?`,
      `${base}/${uuid}/a.webp?v=abc`,
      `${base}/${uuid}/a.webp?v=1&w=2`,
    ];

    for (const url of rejected) {
      expect(isAllowedMenuImageUrl(url, host)).toBe(false);
    }
  });

  it('rejects urls longer than 2048 characters', () => {
    const long = `${base}/${uuid}/${'a'.repeat(2049)}`;

    expect(isAllowedMenuImageUrl(long, host)).toBe(false);
  });

  it('rejects everything without throwing when SUPABASE_URL is missing or invalid', () => {
    const url = `${base}/${uuid}/a.webp`;

    expect(isAllowedMenuImageUrl(url, undefined)).toBe(false);
    expect(isAllowedMenuImageUrl(url, null)).toBe(false);
    expect(isAllowedMenuImageUrl(url, '')).toBe(false);
    expect(isAllowedMenuImageUrl(url, 'not a url')).toBe(false);
  });

  it('rejects non canonical forms that URL would silently rewrite', () => {
    const rejected = [
      `${base}/${uuid}/a\n.png`,
      `${base}/${uuid}/a\t.png`,
      `${host}/storage/v1/object/public/menu-media/menu-items\\${uuid}/a.png`,
      `https://ABC.supabase.co/storage/v1/object/public/menu-media/menu-items/${uuid}/a.png`,
      `https://abc.supabase.co:443/storage/v1/object/public/menu-media/menu-items/${uuid}/a.png`,
      ` ${base}/${uuid}/a.png`,
      `${base}/${uuid}/a.png `,
      `${base}/${uuid}/..`,
      `${base}/${uuid}/%2e%2e`,
      `${base}/${uuid}/a b.png`,
    ];

    for (const url of rejected) {
      expect(isAllowedMenuImageUrl(url, host)).toBe(false);
    }
  });

  it('supports an http SUPABASE_URL with a port in development', () => {
    const local = 'http://localhost:54321';
    const url = `${local}/storage/v1/object/public/menu-media/menu-items/${uuid}/a.webp?v=1`;

    expect(isAllowedMenuImageUrl(url, local)).toBe(true);
    expect(isAllowedMenuImageUrl(url, host)).toBe(false);
  });

  it('rejects non strings', () => {
    expect(isAllowedMenuImageUrl(null, host)).toBe(false);
    expect(isAllowedMenuImageUrl(42, host)).toBe(false);
    expect(isAllowedMenuImageUrl(undefined, host)).toBe(false);
  });
});
