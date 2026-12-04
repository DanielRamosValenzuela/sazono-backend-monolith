import { csvLine } from '../../../reports/application/report-csv';
import {
  makeIssue,
  MAX_CSV_COLUMNS,
  MAX_CSV_RECORDS,
  MENU_TRANSFER_FORMAT,
  MENU_TRANSFER_VERSION,
  type CsvLocation,
  type ImportIssue,
  type MenuTransferDocument,
} from '../../domain/menu-transfer';
import { normalizeKey, stripAccents } from './menu-transfer-text';

const BOM = '\uFEFF';
const CATEGORY_PATH_SEPARATOR = ' > ';
const CATEGORY_PATH_SPLIT = /\s+>\s+/;
const SPREADSHEET_NUMBER_LOOKALIKE = /^(0\d+|\d+e[+-]?\d+)$/i;
const FORMULA_ESCAPED_PREFIXES = ['=', '+', '-', '@', '\t', '\r'];
const NODE_KEY_SEPARATOR = '\u0001';
const MAX_IGNORED_COLUMNS_TEXT = 200;

export const CSV_HEADERS = [
  'categoria',
  'producto',
  'descripcion',
  'precio',
  'estacion',
  'tipo',
  'disponible',
  'sku',
  'etiquetas',
  'imagen',
  'nombre_en',
  'descripcion_en',
  'categoria_en',
  'estado_categoria',
  'modificadores',
] as const;

export const CSV_REQUIRED_HEADERS = [
  'categoria',
  'producto',
  'precio',
] as const;

export type ParsedCsv = {
  records: string[][];
  rowNumbers: number[];
  limit: 'rows' | 'columns' | null;
};

export class CsvHeaderError extends Error {
  constructor(readonly missing: string[]) {
    super('CSV header is missing required columns');
  }
}

function detectSeparator(text: string): ';' | ',' {
  let inQuotes = false;
  let semicolons = 0;
  let commas = 0;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (char === ';') {
        semicolons += 1;
      } else if (char === ',') {
        commas += 1;
      } else if (char === '\n' || char === '\r') {
        break;
      }
    }
  }

  return commas > semicolons ? ',' : ';';
}

export function parseCsv(text: string): ParsedCsv {
  const separator = detectSeparator(text);
  const records: string[][] = [];
  const rowNumbers: number[] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let recordNumber = 0;
  let limit: ParsedCsv['limit'] = null;

  const finishRecord = (): void => {
    row.push(cell);
    recordNumber += 1;

    if (recordNumber > MAX_CSV_RECORDS) {
      limit = 'rows';
    } else if (row.length > MAX_CSV_COLUMNS) {
      limit = 'columns';
    } else if (row.some((value) => value.trim() !== '')) {
      records.push(row);
      rowNumbers.push(recordNumber);
    }

    row = [];
    cell = '';
  };

  for (let index = 0; index < text.length && limit === null; index += 1) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === '') {
      inQuotes = true;
    } else if (char === separator) {
      row.push(cell);
      cell = '';

      if (row.length > MAX_CSV_COLUMNS) {
        limit = 'columns';
      }
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }

      finishRecord();
    } else {
      cell += char;
    }
  }

  if (limit === null && (cell !== '' || row.length > 0)) {
    finishRecord();
  }

  return { records, rowNumbers, limit };
}

export function csvUnescape(cell: string): string {
  if (
    cell.length > 1 &&
    cell[0] === "'" &&
    FORMULA_ESCAPED_PREFIXES.includes(cell[1])
  ) {
    return cell.slice(1);
  }

  const quoted = /^="(.*)"$/.exec(cell);

  if (quoted && SPREADSHEET_NUMBER_LOOKALIKE.test(quoted[1])) {
    return quoted[1];
  }

  return cell;
}

function yesNo(value: boolean): string {
  return value ? 'sí' : 'no';
}

export function productsToCsv(document: MenuTransferDocument): string {
  const groupNames = new Map<string, string>();

  for (const group of document.modifierGroups) {
    if (group.key) {
      groupNames.set(group.key, group.name);
    }
  }

  const lines: string[] = [BOM + csvLine([...CSV_HEADERS])];

  const visit = (
    categories: MenuTransferDocument['categories'],
    chain: MenuTransferDocument['categories'],
  ): void => {
    for (const category of categories) {
      const path = [...chain, category];
      const englishNames = path.map((node) => node.translations.en?.name);
      const categoryEnglish = englishNames.every((name) => !name)
        ? ''
        : path
            .map((node, index) => englishNames[index] || node.name)
            .join(CATEGORY_PATH_SEPARATOR);

      for (const item of category.items) {
        lines.push(
          csvLine([
            path.map((node) => node.name).join(CATEGORY_PATH_SEPARATOR),
            item.name,
            item.description ?? '',
            item.price,
            item.station,
            item.itemType ?? '',
            yesNo(item.isAvailable),
            item.sku ?? '',
            item.dietaryTags.join('|'),
            item.imageUrl ?? '',
            item.translations.en?.name ?? '',
            item.translations.en?.description ?? '',
            categoryEnglish,
            category.status,
            item.modifierGroups
              .map((key) => groupNames.get(key) ?? key)
              .join('|'),
          ]),
        );
      }

      visit(category.children, path);
    }
  };

  visit(document.categories, []);

  return lines.join('');
}

function normalizeHeader(value: string): string {
  return stripAccents(value).trim().toLowerCase().replace(/\s+/g, '_');
}

const ITEM_TYPE_ALIASES: Record<string, string> = {
  food: 'FOOD',
  comida: 'FOOD',
  plato: 'FOOD',
  drink: 'DRINK',
  bebida: 'DRINK',
  bebestible: 'DRINK',
  dessert: 'DESSERT',
  postre: 'DESSERT',
  packaged: 'PACKAGED',
  envasado: 'PACKAGED',
  service: 'SERVICE',
  servicio: 'SERVICE',
};

const CATEGORY_STATUS_ALIASES: Record<string, string> = {
  active: 'ACTIVE',
  activa: 'ACTIVE',
  activo: 'ACTIVE',
  hidden: 'HIDDEN',
  oculta: 'HIDDEN',
  oculto: 'HIDDEN',
  archived: 'ARCHIVED',
  archivada: 'ARCHIVED',
  archivado: 'ARCHIVED',
};

const TRUE_WORDS = new Set(['si', 's', '1', 'true', 'x', 'yes', 'y']);
const FALSE_WORDS = new Set(['no', 'n', '0', 'false']);

function mapAlias(
  value: string,
  aliases: Record<string, string>,
): string | undefined {
  if (value === '') {
    return undefined;
  }

  return aliases[stripAccents(value).toLowerCase()] ?? value.toUpperCase();
}

function mapBoolean(value: string): boolean | string | undefined {
  if (value === '') {
    return undefined;
  }

  const word = stripAccents(value).toLowerCase();

  if (TRUE_WORDS.has(word)) {
    return true;
  }

  return FALSE_WORDS.has(word) ? false : value;
}

type CsvCategoryNode = {
  key: string;
  name: string;
  row: number;
  status?: string;
  english?: string;
  children: CsvCategoryNode[];
  items: Array<{ row: number; doc: Record<string, unknown> }>;
};

const ITEM_COLUMN_BY_FIELD: Record<string, string> = {
  name: 'producto',
  description: 'descripcion',
  price: 'precio',
  station: 'estacion',
  itemType: 'tipo',
  isAvailable: 'disponible',
  sku: 'sku',
  dietaryTags: 'etiquetas',
  imageUrl: 'imagen',
  modifierGroups: 'modificadores',
};

const CATEGORY_COLUMN_BY_FIELD: Record<string, string> = {
  name: 'categoria',
  children: 'categoria',
  status: 'estado_categoria',
  translations: 'categoria_en',
};

const PATH_PATTERN =
  /^(categories\[\d+\](?:\.children\[\d+\])*)(?:\.items\[(\d+)\])?(?:\.(.+))?$/;

function columnFor(
  field: string | undefined,
  isItem: boolean,
): string | undefined {
  if (field === undefined) {
    return undefined;
  }

  const head = field.split(/[.[]/)[0];

  if (head === 'translations') {
    if (!isItem) {
      return 'categoria_en';
    }

    return field.endsWith('description') ? 'descripcion_en' : 'nombre_en';
  }

  return (isItem ? ITEM_COLUMN_BY_FIELD : CATEGORY_COLUMN_BY_FIELD)[head];
}

export type CsvConversion = {
  document: Record<string, unknown>;
  locate: (path: string) => CsvLocation | null;
  issues: ImportIssue[];
};

export function csvToDocument(
  records: string[][],
  rowNumbers: number[],
): CsvConversion {
  const header = (records[0] ?? []).map(normalizeHeader);
  const known = new Set<string>(CSV_HEADERS);
  const indexByColumn = new Map<string, number>();
  const ignored: string[] = [];

  header.forEach((name, index) => {
    if (known.has(name) && !indexByColumn.has(name)) {
      indexByColumn.set(name, index);
    } else if (name !== '') {
      ignored.push(name);
    }
  });

  const missing = CSV_REQUIRED_HEADERS.filter(
    (name) => !indexByColumn.has(name),
  );

  if (missing.length > 0) {
    throw new CsvHeaderError([...missing]);
  }

  const issues: ImportIssue[] = [];

  if (ignored.length > 0) {
    issues.push(
      makeIssue(
        'CSV_COLUMN_IGNORED',
        {},
        {
          columns: ignored.join(', ').slice(0, MAX_IGNORED_COLUMNS_TEXT),
        },
      ),
    );
  }

  const roots: CsvCategoryNode[] = [];
  const nodes = new Map<string, CsvCategoryNode>();

  for (let recordIndex = 1; recordIndex < records.length; recordIndex += 1) {
    const cells = records[recordIndex];
    const row = rowNumbers[recordIndex];
    const get = (column: string): string => {
      const index = indexByColumn.get(column);

      return index === undefined
        ? ''
        : csvUnescape((cells[index] ?? '').trim());
    };

    if (cells.slice(header.length).some((value) => value.trim() !== '')) {
      issues.push(makeIssue('CSV_ROW_COLUMNS', { row }));
    }

    const pathNames = get('categoria').split(CATEGORY_PATH_SPLIT);
    const englishParts = get('categoria_en');
    const englishNames =
      englishParts === '' ? [] : englishParts.split(CATEGORY_PATH_SPLIT);
    let siblings = roots;
    let parentKey = '';
    let leaf: CsvCategoryNode | undefined;

    for (const [level, levelName] of pathNames.entries()) {
      const key = `${parentKey}${NODE_KEY_SEPARATOR}${normalizeKey(levelName)}`;
      let node = nodes.get(key);

      if (!node) {
        node = { key, name: levelName.trim(), row, children: [], items: [] };
        nodes.set(key, node);
        siblings.push(node);
      }

      if (englishNames.length === pathNames.length && !node.english) {
        node.english = englishNames[level].trim();
      }

      siblings = node.children;
      parentKey = key;
      leaf = node;
    }

    if (englishNames.length > 0 && englishNames.length !== pathNames.length) {
      issues.push(
        makeIssue(
          'CSV_COLUMN_IGNORED',
          { row, column: 'categoria_en' },
          { columns: 'categoria_en' },
        ),
      );
    }

    if (!leaf) {
      continue;
    }

    const status = mapAlias(get('estado_categoria'), CATEGORY_STATUS_ALIASES);

    if (status !== undefined && leaf.status === undefined) {
      leaf.status = status;
    }

    const englishName = get('nombre_en');
    const englishDescription = get('descripcion_en');
    const translations: Record<string, unknown> = {};

    if (englishName !== '' || englishDescription !== '') {
      translations.en = { name: englishName, description: englishDescription };
    }

    const tags = get('etiquetas')
      .split(/[|,]/)
      .map((tag) => tag.trim())
      .filter((tag) => tag !== '');
    const groups = get('modificadores')
      .split('|')
      .map((name) => name.trim())
      .filter((name) => name !== '');
    const itemType = mapAlias(get('tipo'), ITEM_TYPE_ALIASES);
    const station = get('estacion');

    leaf.items.push({
      row,
      doc: {
        name: get('producto'),
        description: get('descripcion'),
        price: get('precio'),
        sku: get('sku'),
        ...(itemType === undefined ? {} : { itemType }),
        station,
        isAvailable: mapBoolean(get('disponible')),
        dietaryTags: tags,
        imageUrl: get('imagen'),
        translations,
        modifierGroups: groups,
      },
    });
  }

  const rowByPath = new Map<string, number>();

  const build = (
    siblings: CsvCategoryNode[],
    pathPrefix: string,
  ): Array<Record<string, unknown>> =>
    siblings.map((node, index) => {
      const path = `${pathPrefix}${index}]`;
      rowByPath.set(path, node.row);

      node.items.forEach((item, itemIndex) => {
        rowByPath.set(`${path}.items[${itemIndex}]`, item.row);
      });

      return {
        name: node.name,
        ...(node.status === undefined ? {} : { status: node.status }),
        translations: node.english ? { en: { name: node.english } } : {},
        children: build(node.children, `${path}.children[`),
        items: node.items.map((item) => item.doc),
      };
    });

  const categories = build(roots, 'categories[');

  const locate = (path: string): CsvLocation | null => {
    const match = PATH_PATTERN.exec(path);

    if (!match) {
      return null;
    }

    const [, categoryPath, itemIndex, field] = match;
    const isItem = itemIndex !== undefined;
    const row = rowByPath.get(
      isItem ? `${categoryPath}.items[${itemIndex}]` : categoryPath,
    );

    if (row === undefined) {
      return null;
    }

    const column = columnFor(field, isItem);

    return column === undefined ? { row } : { row, column };
  };

  return {
    document: {
      format: MENU_TRANSFER_FORMAT,
      version: MENU_TRANSFER_VERSION,
      exportedAt: '',
      source: { branchName: '', menuName: '' },
      menu: { name: 'Carta importada', defaultLanguage: 'es' },
      stations: [],
      modifierGroups: [],
      categories,
    },
    locate,
    issues,
  };
}
