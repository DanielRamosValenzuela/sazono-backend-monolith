import {
  CSV_HEADERS,
  CsvHeaderError,
  csvToDocument,
  csvUnescape,
  parseCsv,
  productsToCsv,
} from './menu-csv';
import { csvLine } from '../../../reports/application/report-csv';
import type { MenuTransferDocument } from '../../domain/menu-transfer';

const header = CSV_HEADERS.join(';');

const sampleDocument = (): MenuTransferDocument => ({
  format: 'sazono-menu',
  version: 1,
  exportedAt: '2026-12-04T00:00:00.000Z',
  source: { branchName: 'Central', menuName: 'Carta' },
  menu: { name: 'Carta', defaultLanguage: 'es' },
  stations: [{ name: 'Cocina', stationType: 'KITCHEN' }],
  modifierGroups: [
    {
      key: 'g1',
      name: 'Acompañamiento',
      selectionType: 'ONE',
      minSelect: 1,
      maxSelect: 1,
      isRequired: true,
      options: [],
    },
  ],
  categories: [
    {
      name: 'Fondos',
      status: 'ACTIVE',
      translations: { en: { name: 'Mains' } },
      items: [],
      children: [
        {
          name: 'Carnes',
          status: 'HIDDEN',
          translations: {},
          children: [],
          items: [
            {
              name: '-Lomo; "vetado"',
              description: 'Con\nsalsa',
              price: '12500',
              sku: '00123',
              itemType: 'FOOD',
              station: 'Cocina',
              isAvailable: false,
              dietaryTags: ['GLUTEN', 'EGG'],
              imageUrl: null,
              translations: { en: { name: 'Beef', description: 'With sauce' } },
              modifierGroups: ['g1'],
            },
          ],
        },
      ],
    },
  ],
});

describe('parseCsv', () => {
  it('parses quotes, escaped quotes and line breaks inside cells', () => {
    const { records } = parseCsv('a;b\r\n"x;y";"he said ""hi"""\r\n"l1\nl2";z');

    expect(records).toEqual([
      ['a', 'b'],
      ['x;y', 'he said "hi"'],
      ['l1\nl2', 'z'],
    ]);
  });

  it('accepts CRLF, LF and CR and a missing final newline', () => {
    expect(parseCsv('a;b\r\nc;d\r\n').records).toHaveLength(2);
    expect(parseCsv('a;b\nc;d').records).toHaveLength(2);
    expect(parseCsv('a;b\rc;d\r').records).toHaveLength(2);
  });

  it('detects the separator outside quotes in the first record', () => {
    expect(parseCsv('a,b,c\r\n1,2,3').records[0]).toEqual(['a', 'b', 'c']);
    expect(parseCsv('"a,b";c\r\n1;2').records[0]).toEqual(['a,b', 'c']);
  });

  it('drops empty records but keeps the real record numbers', () => {
    const parsed = parseCsv('a;b\r\n\r\n;\r\nc;d\r\n');

    expect(parsed.records).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(parsed.rowNumbers).toEqual([1, 4]);
  });

  it('stops at the record and column limits', () => {
    expect(parseCsv('a;b\n'.repeat(2001)).limit).toBeNull();
    expect(parseCsv('a;b\n'.repeat(2002)).limit).toBe('rows');
    expect(parseCsv('\n'.repeat(5000)).limit).toBe('rows');
    expect(parseCsv(`${Array(31).fill('c').join(';')}\n`).limit).toBe(
      'columns',
    );
    expect(parseCsv(`${Array(30).fill('c').join(';')}\n`).limit).toBeNull();
  });
});

describe('csvUnescape', () => {
  it('undoes the formula prefix and the spreadsheet number wrapper', () => {
    expect(csvUnescape("'=SUMA(1)")).toBe('=SUMA(1)');
    expect(csvUnescape("'-Lomo")).toBe('-Lomo');
    expect(csvUnescape("'+56")).toBe('+56');
    expect(csvUnescape("'@user")).toBe('@user');
    expect(csvUnescape('="00123"')).toBe('00123');
    expect(csvUnescape('="1e5"')).toBe('1e5');
  });

  it('keeps normal text untouched', () => {
    expect(csvUnescape("'normal")).toBe("'normal");
    expect(csvUnescape('="abc"')).toBe('="abc"');
    expect(csvUnescape('Papas')).toBe('Papas');
  });
});

describe('productsToCsv', () => {
  it('writes a BOM, the header and one row per product', () => {
    const text = productsToCsv(sampleDocument());

    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text.split('\r\n')[0]).toBe(`\uFEFF${header}`);
    expect(text.split('\r\n').filter((line) => line !== '')).toHaveLength(2);
  });

  it('round trips through parse and csvToDocument keeping the product intact', () => {
    const text = productsToCsv(sampleDocument()).replace('\uFEFF', '');
    const parsed = parseCsv(text);
    const { document } = csvToDocument(parsed.records, parsed.rowNumbers);
    const categories = document.categories as Array<Record<string, unknown>>;
    const mains = categories[0];
    const meats = (mains.children as Array<Record<string, unknown>>)[0];
    const item = (meats.items as Array<Record<string, unknown>>)[0];

    expect(mains.name).toBe('Fondos');
    expect(mains.translations).toEqual({ en: { name: 'Mains' } });
    expect(meats.name).toBe('Carnes');
    expect(meats.status).toBe('HIDDEN');
    expect(item).toMatchObject({
      name: '-Lomo; "vetado"',
      description: 'Con\nsalsa',
      price: '12500',
      station: 'Cocina',
      itemType: 'FOOD',
      isAvailable: false,
      sku: '00123',
      dietaryTags: ['GLUTEN', 'EGG'],
      modifierGroups: ['Acompañamiento'],
      translations: { en: { name: 'Beef', description: 'With sauce' } },
    });
  });

  it('writes the English category path with the Spanish name for untranslated levels', () => {
    const text = productsToCsv(sampleDocument());
    const row = parseCsv(text.replace('\uFEFF', '')).records[1];

    expect(row[CSV_HEADERS.indexOf('categoria')]).toBe('Fondos > Carnes');
    expect(row[CSV_HEADERS.indexOf('categoria_en')]).toBe('Mains > Carnes');
  });
});

describe('csvToDocument', () => {
  it('imports a CSV that looks like the one Excel es-CL saves', () => {
    const text = [
      '\uFEFFCategoría;Producto;Descripción;Precio;Estación',
      'Bebidas;Pisco sour;"Pisco, limón\nclara";$ 5.900;Barra',
      'Bebidas > Cafés;Café;;"2.500";Barra',
      'Fondos;Lomo;;12 500;Cocina',
      '',
    ].join('\r\n');
    const parsed = parseCsv(text.replace('\uFEFF', ''));
    const { document } = csvToDocument(parsed.records, parsed.rowNumbers);
    const categories = document.categories as Array<Record<string, unknown>>;
    const drinks = categories[0];
    const items = drinks.items as Array<Record<string, unknown>>;

    expect(categories.map((category) => category.name)).toEqual([
      'Bebidas',
      'Fondos',
    ]);
    expect(items[0]).toMatchObject({
      name: 'Pisco sour',
      price: '$ 5.900',
      description: 'Pisco, limón\nclara',
      station: 'Barra',
    });
    expect(
      (drinks.children as Array<Record<string, unknown>>)[0].items,
    ).toHaveLength(1);
    expect(
      (categories[1].items as Array<Record<string, unknown>>)[0].price,
    ).toBe('12 500');
  });

  it('merges categories case insensitively with the first appearance defining the order', () => {
    const parsed = parseCsv(
      'categoria;producto;precio\nFondos;A;1\nBebidas;B;2\nfondos;C;3',
    );
    const { document } = csvToDocument(parsed.records, parsed.rowNumbers);
    const categories = document.categories as Array<Record<string, unknown>>;

    expect(categories.map((category) => category.name)).toEqual([
      'Fondos',
      'Bebidas',
    ]);
    expect(categories[0].items).toHaveLength(2);
  });

  it('maps type aliases, booleans, tags and modifier names', () => {
    const parsed = parseCsv(
      'categoria;producto;precio;tipo;disponible;etiquetas;modificadores\nA;x;1;Bebida;No;GLUTEN|EGG;Salsa|Punto\nA;y;1;POSTRE;x;SPICY,VEGAN;',
    );
    const { document } = csvToDocument(parsed.records, parsed.rowNumbers);
    const items = (
      (document.categories as Array<Record<string, unknown>>)[0].items as Array<
        Record<string, unknown>
      >
    ).map((item) => item);

    expect(items[0]).toMatchObject({
      itemType: 'DRINK',
      isAvailable: false,
      dietaryTags: ['GLUTEN', 'EGG'],
      modifierGroups: ['Salsa', 'Punto'],
    });
    expect(items[1]).toMatchObject({
      itemType: 'DESSERT',
      isAvailable: true,
      dietaryTags: ['SPICY', 'VEGAN'],
      modifierGroups: [],
    });
  });

  it('fails with the missing required columns', () => {
    const parsed = parseCsv('categoria;producto\nA;x');

    expect(() => csvToDocument(parsed.records, parsed.rowNumbers)).toThrow(
      CsvHeaderError,
    );

    try {
      csvToDocument(parsed.records, parsed.rowNumbers);
    } catch (error) {
      expect((error as CsvHeaderError).missing).toEqual(['precio']);
    }
  });

  it('reports ignored columns and rows with extra cells', () => {
    const parsed = parseCsv(
      'categoria;producto;precio;color\nA;x;1;rojo\nA;y;2;azul;sobra',
    );
    const { issues } = csvToDocument(parsed.records, parsed.rowNumbers);

    expect(issues.map((issue) => issue.code)).toEqual([
      'CSV_COLUMN_IGNORED',
      'CSV_ROW_COLUMNS',
    ]);
    expect(issues[0].params).toEqual({ columns: 'color' });
    expect(issues[1].row).toBe(3);
  });

  it('warns when categoria_en has a different number of levels', () => {
    const parsed = parseCsv(
      'categoria;producto;precio;categoria_en\nA > B;x;1;Only',
    );
    const { issues } = csvToDocument(parsed.records, parsed.rowNumbers);

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: 'CSV_COLUMN_IGNORED',
      row: 2,
      column: 'categoria_en',
    });
  });

  it('locates document paths in rows and columns', () => {
    const parsed = parseCsv(
      'categoria;producto;precio\n\nA;x;1\nA > B;y;2\nA > B;z;3',
    );
    const { locate } = csvToDocument(parsed.records, parsed.rowNumbers);

    expect(locate('categories[0].items[0].price')).toEqual({
      row: 3,
      column: 'precio',
    });
    expect(locate('categories[0].children[0].items[1].name')).toEqual({
      row: 5,
      column: 'producto',
    });
    expect(locate('categories[0].children[0].name')).toEqual({
      row: 4,
      column: 'categoria',
    });
    expect(locate('categories[0].items[0].translations.en.name')).toEqual({
      row: 3,
      column: 'nombre_en',
    });
    expect(locate('categories[0].items[0].modifierGroups[1]')).toEqual({
      row: 3,
      column: 'modificadores',
    });
    expect(locate('menu.name')).toBeNull();
    expect(locate('categories[9].name')).toBeNull();
  });

  it('keeps the csv cell written by csvLine for names that look like formulas', () => {
    const line = csvLine(['=A1', '+x', '9000']);
    const parsed = parseCsv(
      `categoria;producto;precio\r\n${line.replace('\r\n', '')}`,
    );
    const { document } = csvToDocument(parsed.records, parsed.rowNumbers);
    const category = (document.categories as Array<Record<string, unknown>>)[0];

    expect(category.name).toBe('=A1');
    expect((category.items as Array<Record<string, unknown>>)[0].name).toBe(
      '+x',
    );
  });
});
