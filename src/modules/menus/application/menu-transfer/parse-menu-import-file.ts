import { BadRequestException } from '@nestjs/common';
import {
  makeIssue,
  MAX_CSV_COLUMNS,
  MAX_CSV_RECORDS,
  MENU_TRANSFER_FORMAT,
  MENU_TRANSFER_VERSION,
  type ImportSource,
} from '../../domain/menu-transfer';
import { CsvHeaderError, csvToDocument, parseCsv } from './menu-csv';

export const MENU_IMPORT_INVALID_FILE_CODE = 'MENU_IMPORT_INVALID_FILE';

export type ImportFileReason =
  'EMPTY' | 'JSON' | 'CSV_HEADER' | 'ENCODING' | 'FORMAT' | 'VERSION';

const REASON_MESSAGES: Record<ImportFileReason, string> = {
  EMPTY: 'El archivo está vacío.',
  JSON: 'No se pudo leer el archivo JSON: está incompleto o mal formado.',
  CSV_HEADER:
    'El CSV necesita una fila de cabecera con al menos las columnas categoria, producto y precio.',
  ENCODING:
    'El archivo no está en UTF-8. En Excel guárdalo como «CSV UTF-8 (delimitado por comas)».',
  FORMAT: 'El archivo no es una carta exportada desde Sazono.',
  VERSION:
    'El archivo viene de una versión más nueva de Sazono y no se puede importar.',
};

export function invalidImportFile(reason: ImportFileReason) {
  return new BadRequestException({
    message: REASON_MESSAGES[reason],
    code: MENU_IMPORT_INVALID_FILE_CODE,
    reason,
  });
}

export type ParsedImportFile =
  | { format: 'json'; document: unknown; source: ImportSource }
  | { format: 'csv'; document: unknown; source: ImportSource };

function decodeUtf8(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw invalidImportFile('ENCODING');
  }
}

function parseJson(text: string): ParsedImportFile {
  let document: unknown;

  try {
    document = JSON.parse(text);
  } catch {
    throw invalidImportFile('JSON');
  }

  if (
    typeof document !== 'object' ||
    document === null ||
    Array.isArray(document) ||
    (document as Record<string, unknown>).format !== MENU_TRANSFER_FORMAT
  ) {
    throw invalidImportFile('FORMAT');
  }

  const version = (document as Record<string, unknown>).version;

  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    throw invalidImportFile('FORMAT');
  }

  if (version > MENU_TRANSFER_VERSION) {
    throw invalidImportFile('VERSION');
  }

  return { format: 'json', document, source: { format: 'json' } };
}

function parseCsvText(text: string): ParsedImportFile {
  const parsed = parseCsv(text);

  if (parsed.limit !== null) {
    return {
      format: 'csv',
      document: {},
      source: {
        format: 'csv',
        locate: () => null,
        issues: [
          makeIssue(
            'LIMIT_EXCEEDED',
            {},
            {
              limit:
                parsed.limit === 'rows' ? MAX_CSV_RECORDS - 1 : MAX_CSV_COLUMNS,
              what: parsed.limit,
            },
          ),
        ],
      },
    };
  }

  try {
    const { document, locate, issues } = csvToDocument(
      parsed.records,
      parsed.rowNumbers,
    );

    return {
      format: 'csv',
      document,
      source: { format: 'csv', locate, issues },
    };
  } catch (error) {
    if (error instanceof CsvHeaderError) {
      throw invalidImportFile('CSV_HEADER');
    }

    throw error;
  }
}

export function parseImportFile(buffer: Buffer): ParsedImportFile {
  if (buffer.length === 0) {
    throw invalidImportFile('EMPTY');
  }

  const text = decodeUtf8(buffer).trimStart();

  if (text === '') {
    throw invalidImportFile('EMPTY');
  }

  return text.startsWith('{') || text.startsWith('[')
    ? parseJson(text)
    : parseCsvText(text);
}
