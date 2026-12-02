import {
  buildMediaStoragePath,
  storagePathFromPublicUrl,
} from './menu-media-storage';

describe('menu media storage helpers', () => {
  it('derives the path from the file content so a new image gets a new URL', () => {
    const first = buildMediaStoragePath('menu-items', 'item-1', {
      buffer: Buffer.from('one'),
      mimetype: 'image/jpeg',
    });
    const second = buildMediaStoragePath('menu-items', 'item-1', {
      buffer: Buffer.from('two'),
      mimetype: 'image/jpeg',
    });
    const again = buildMediaStoragePath('menu-items', 'item-1', {
      buffer: Buffer.from('one'),
      mimetype: 'image/jpeg',
    });

    expect(first).toMatch(/^menu-items\/item-1\/[0-9a-f]{16}\.jpg$/);
    expect(second).not.toBe(first);
    expect(again).toBe(first);
  });

  it('uses the extension of the mime type', () => {
    const file = { buffer: Buffer.from('x') };

    expect(
      buildMediaStoragePath('menu-items', 'i', {
        ...file,
        mimetype: 'image/webp',
      }),
    ).toMatch(/\.webp$/);
    expect(
      buildMediaStoragePath('menu-items', 'i', {
        ...file,
        mimetype: 'image/png',
      }),
    ).toMatch(/\.png$/);
  });

  it('extracts the object path from a public URL and ignores the query string', () => {
    expect(
      storagePathFromPublicUrl(
        'https://ref.supabase.co/storage/v1/object/public/menu-media/modifier-options/o-1/primary?v=123',
      ),
    ).toBe('modifier-options/o-1/primary');
  });

  it('returns null for URLs that do not belong to the menu bucket', () => {
    expect(storagePathFromPublicUrl(null)).toBeNull();
    expect(storagePathFromPublicUrl('https://example.com/a.png')).toBeNull();
  });
});
