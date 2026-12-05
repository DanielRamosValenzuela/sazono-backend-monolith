import { BadRequestException } from '@nestjs/common';
import { parseImportFile } from './parse-menu-import-file';

const validJson = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: 'sazono-menu',
    version: 1,
    menu: { name: 'Carta', defaultLanguage: 'es' },
    categories: [],
    ...extra,
  });

const failure = (buffer: Buffer) => {
  try {
    parseImportFile(buffer);
  } catch (error) {
    return error as BadRequestException;
  }

  throw new Error('expected parseImportFile to throw');
};

describe('parseImportFile', () => {
  it.each([
    ['empty buffer', Buffer.alloc(0), 'EMPTY'],
    ['only whitespace', Buffer.from('  \r\n  '), 'EMPTY'],
    ['truncated json', Buffer.from('{"format":"sazono-menu"'), 'JSON'],
    ['another json document', Buffer.from('{"hello":"world"}'), 'FORMAT'],
    ['json array at the root', Buffer.from('[1,2]'), 'FORMAT'],
    ['newer version', Buffer.from(validJson({ version: 2 })), 'VERSION'],
    [
      'missing version',
      Buffer.from(
        JSON.stringify({ format: 'sazono-menu', menu: {}, categories: [] }),
      ),
      'FORMAT',
    ],
    [
      'csv without the price column',
      Buffer.from('categoria;producto\nA;x'),
      'CSV_HEADER',
    ],
    [
      'latin1 bytes',
      Buffer.from('categoria;producto;precio\nCaf\u00e9;x;1', 'latin1'),
      'ENCODING',
    ],
  ])('rejects %s with the reason %s', (_label, buffer, reason) => {
    const error = failure(buffer);

    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({
      code: 'MENU_IMPORT_INVALID_FILE',
      reason,
    });
  });

  it('puts reason at the top level of the body', () => {
    const body = failure(Buffer.alloc(0)).getResponse() as Record<
      string,
      unknown
    >;

    expect(body.reason).toBe('EMPTY');
    expect(typeof body.message).toBe('string');
  });

  it('detects json after a BOM and after leading whitespace', () => {
    const withBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(validJson()),
    ]);
    const spaced = Buffer.from(`  \n  ${validJson()}`);

    expect(parseImportFile(withBom).format).toBe('json');
    expect(parseImportFile(spaced).format).toBe('json');
  });

  it('treats anything else as csv and keeps the document, locator and issues', () => {
    const parsed = parseImportFile(
      Buffer.from('\uFEFFcategoria;producto;precio\r\nA;x;1\r\n', 'utf8'),
    );

    expect(parsed.format).toBe('csv');
    expect(parsed.source.format).toBe('csv');

    if (parsed.source.format === 'csv') {
      expect(parsed.source.locate('categories[0].items[0].price')).toEqual({
        row: 2,
        column: 'precio',
      });
    }
  });

  it('reports a LIMIT_EXCEEDED issue instead of throwing for oversized csv files', () => {
    const parsed = parseImportFile(Buffer.from('a;b\n'.repeat(2500)));

    expect(parsed.format).toBe('csv');

    if (parsed.source.format === 'csv') {
      expect(parsed.source.issues[0]).toMatchObject({
        code: 'LIMIT_EXCEEDED',
        params: { what: 'rows' },
      });
    }
  });

  it('survives 100000 levels of nesting', () => {
    const deep = `${'['.repeat(100000)}${']'.repeat(100000)}`;
    const nestedInsideObject = `{"format":"sazono-menu","version":1,"x":${deep}}`;
    const rootArray = Buffer.from(deep);

    expect(failure(rootArray).getResponse()).toMatchObject({
      code: 'MENU_IMPORT_INVALID_FILE',
    });

    const outcome = (() => {
      try {
        return parseImportFile(Buffer.from(nestedInsideObject)).format;
      } catch (error) {
        return (error as BadRequestException).getResponse() as {
          reason?: string;
        };
      }
    })();

    expect(
      outcome === 'json' || (outcome as { reason?: string }).reason === 'JSON',
    ).toBe(true);
  });
});
