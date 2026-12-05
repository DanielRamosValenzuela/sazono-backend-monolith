import type {
  MenuCategoryStatus,
  MenuItemType,
  ModifierSelectionType,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import type { CategoryAvailability } from './availability-schedule';

export const MENU_TRANSFER_FORMAT = 'sazono-menu';
export const MENU_TRANSFER_VERSION = 1;
export const MENU_TRANSFER_MAX_FILE_BYTES = 1_048_576;
export const MAX_ITEMS = 500;
export const MAX_CATEGORIES = 150;
export const MAX_ROOT_GROUPS = 100;
export const MAX_GROUPS = 300;
export const MAX_OPTIONS = 2000;
export const MAX_OPTIONS_PER_GROUP = 200;
export const MAX_REPORTED_ISSUES = 200;
export const MAX_CSV_RECORDS = 2001;
export const MAX_CSV_COLUMNS = 30;
export const MAX_STATION_NAME = 80;
export const MAX_URL = 2048;
export const MAX_MENU_NAME = 120;
export const MAX_CATEGORY_NAME = 100;
export const MAX_ITEM_NAME = 120;
export const MAX_OPTION_NAME = 120;
export const MAX_GROUP_NAME = 120;
export const MAX_DESCRIPTION = 1000;
export const MAX_SKU = 60;
export const MAX_SELECT = 50;
export const MAX_AUDITED_STATION_NAMES = 50;

export const PRICE_PATTERN = /^[0-9]{1,9}$/;
export const PRICE_DELTA_PATTERN = /^-?[0-9]{1,9}$/;

export const TRANSFER_LOCALES = ['es', 'en'] as const;
export type TransferLocale = (typeof TRANSFER_LOCALES)[number];

export type IssueSeverity = 'error' | 'warning';

export const ISSUE_CATALOG = {
  REQUIRED: { severity: 'error', params: [] },
  TYPE_INVALID: { severity: 'error', params: [] },
  TEXT_INVALID: { severity: 'error', params: [] },
  TOO_LONG: { severity: 'error', params: ['max'] },
  PRICE_INVALID: { severity: 'error', params: [] },
  PRICE_DELTA_INVALID: { severity: 'error', params: [] },
  ENUM_INVALID: { severity: 'error', params: [] },
  DIETARY_TAG_UNKNOWN: { severity: 'error', params: ['tag'] },
  STATION_REQUIRED: { severity: 'error', params: [] },
  STATION_NOT_FOUND: { severity: 'error', params: ['station'] },
  CATEGORY_NAME_DUPLICATE: { severity: 'error', params: [] },
  CATEGORY_DEPTH_EXCEEDED: { severity: 'error', params: [] },
  CATEGORY_AVAILABILITY_INVALID: { severity: 'error', params: [] },
  MODIFIER_DEPTH_EXCEEDED: { severity: 'error', params: [] },
  MODIFIER_GROUP_KEY_DUPLICATE: { severity: 'error', params: ['key'] },
  MODIFIER_GROUP_KEY_UNKNOWN: { severity: 'error', params: ['key'] },
  MODIFIER_GROUP_NOT_FOUND: { severity: 'error', params: ['group'] },
  MODIFIER_GROUP_AMBIGUOUS: { severity: 'error', params: ['group'] },
  GROUP_SHAPE_INVALID: { severity: 'error', params: [] },
  CSV_ROW_COLUMNS: { severity: 'error', params: [] },
  NO_ITEMS: { severity: 'error', params: [] },
  LIMIT_EXCEEDED: { severity: 'error', params: ['limit', 'what'] },
  STATION_FALLBACK: { severity: 'warning', params: ['station'] },
  STATION_INACTIVE: { severity: 'warning', params: ['station'] },
  MODIFIER_GROUP_UNUSED: { severity: 'warning', params: ['group'] },
  MODIFIER_GROUP_SIMILAR_EXISTS: { severity: 'warning', params: ['group'] },
  ITEM_GROUP_DUPLICATE: { severity: 'warning', params: ['group'] },
  IMAGE_URL_NOT_ALLOWED: { severity: 'warning', params: [] },
  OPTION_IMAGE_SKIPPED: { severity: 'warning', params: ['count'] },
  TRANSLATION_LOCALE_UNSUPPORTED: { severity: 'warning', params: ['locale'] },
  TRANSLATION_LOCALE_DUPLICATE: { severity: 'warning', params: ['locale'] },
  ITEM_NAME_DUPLICATE: { severity: 'warning', params: [] },
  ITEM_PRICE_ZERO: { severity: 'warning', params: [] },
  DEFAULT_LANGUAGE_FALLBACK: { severity: 'warning', params: [] },
  CSV_COLUMN_IGNORED: { severity: 'warning', params: ['columns'] },
} as const satisfies Record<
  string,
  { severity: IssueSeverity; params: readonly string[] }
>;

export type ImportIssueCode = keyof typeof ISSUE_CATALOG;

export const ISSUE_MESSAGES: Record<ImportIssueCode, string> = {
  REQUIRED: 'Este dato es obligatorio.',
  TYPE_INVALID: 'El valor no tiene el tipo esperado.',
  TEXT_INVALID: 'El texto contiene caracteres no permitidos.',
  TOO_LONG: 'El texto supera el máximo de {max} caracteres.',
  PRICE_INVALID:
    'El precio debe ser un número entero en pesos (CLP), sin decimales ni signo, de hasta 9 dígitos.',
  PRICE_DELTA_INVALID:
    'El costo adicional debe ser un número entero en pesos (CLP), sin decimales, de hasta 9 dígitos.',
  ENUM_INVALID: 'El valor no es uno de los permitidos.',
  DIETARY_TAG_UNKNOWN: 'La etiqueta dietética «{tag}» no existe.',
  STATION_REQUIRED:
    'El producto no tiene estación y no elegiste una estación por defecto.',
  STATION_NOT_FOUND:
    'La estación «{station}» no existe en la sucursal de destino.',
  CATEGORY_NAME_DUPLICATE:
    'Ya hay una categoría con ese nombre en el mismo nivel.',
  CATEGORY_DEPTH_EXCEEDED: 'Las categorías admiten como máximo 3 niveles.',
  CATEGORY_AVAILABILITY_INVALID:
    'La ventana horaria de la categoría no es válida: indica días del 1 (lunes) al 7 (domingo) o un horario con inicio y término distintos en formato HH:MM.',
  MODIFIER_DEPTH_EXCEEDED:
    'Las opciones anidadas admiten como máximo 3 niveles.',
  MODIFIER_GROUP_KEY_DUPLICATE: 'La clave de grupo «{key}» está repetida.',
  MODIFIER_GROUP_KEY_UNKNOWN:
    'El producto usa el grupo «{key}», que no está definido en el archivo.',
  MODIFIER_GROUP_NOT_FOUND:
    'El grupo de modificadores «{group}» no existe en la sucursal de destino.',
  MODIFIER_GROUP_AMBIGUOUS:
    'Hay más de un grupo de modificadores llamado «{group}» en la sucursal de destino. Renombra los grupos o usa el archivo JSON.',
  GROUP_SHAPE_INVALID:
    'La combinación de tipo de selección, mínimo y máximo no es válida.',
  CSV_ROW_COLUMNS: 'La fila tiene más celdas que la cabecera.',
  NO_ITEMS: 'El archivo no tiene ningún producto para importar.',
  LIMIT_EXCEEDED: 'El archivo supera el límite de {limit} {what}.',
  STATION_FALLBACK:
    'La estación «{station}» no existe en el destino: sus productos usarán la estación por defecto.',
  STATION_INACTIVE:
    'La estación «{station}» está inactiva en el destino. Los productos se importan igual.',
  MODIFIER_GROUP_UNUSED:
    'El grupo «{group}» no lo usa ningún producto y no se importa.',
  MODIFIER_GROUP_SIMILAR_EXISTS:
    'Ya existe un grupo llamado «{group}» con otra configuración: se creará uno nuevo.',
  ITEM_GROUP_DUPLICATE:
    'El producto repite el grupo «{group}»: se usa una sola vez.',
  IMAGE_URL_NOT_ALLOWED:
    'La imagen no pertenece a Sazono y se omite: el producto se importa sin imagen.',
  OPTION_IMAGE_SKIPPED:
    '{count} opciones de modificadores tienen imagen. Las imágenes de opciones no se copian.',
  TRANSLATION_LOCALE_UNSUPPORTED:
    'El idioma «{locale}» no está soportado y se omite.',
  TRANSLATION_LOCALE_DUPLICATE:
    'El idioma «{locale}» aparece dos veces: se usa la primera traducción.',
  ITEM_NAME_DUPLICATE:
    'Hay otro producto con el mismo nombre en esta categoría.',
  ITEM_PRICE_ZERO: 'El producto tiene precio 0.',
  DEFAULT_LANGUAGE_FALLBACK:
    'El idioma de la carta no es «es» ni «en»: se usa español.',
  CSV_COLUMN_IGNORED: 'No se usan estas columnas: {columns}.',
};

export const LIMIT_EXCEEDED_WHAT = [
  'items',
  'categories',
  'rootGroups',
  'groups',
  'options',
  'optionsPerGroup',
  'rows',
  'columns',
] as const;

export type LimitExceededWhat = (typeof LIMIT_EXCEEDED_WHAT)[number];

const LIMIT_LABELS: Record<LimitExceededWhat, string> = {
  items: 'productos',
  categories: 'categorías',
  rootGroups: 'grupos de modificadores',
  groups: 'grupos de modificadores en total',
  options: 'opciones de modificadores en total',
  optionsPerGroup: 'opciones por grupo',
  rows: 'filas',
  columns: 'columnas',
};

export type IssueParams = Record<string, string | number>;

export type ImportIssue = {
  code: ImportIssueCode;
  message: string;
  path?: string;
  row?: number;
  column?: string;
  params?: IssueParams;
};

export type IssueLocation = { path?: string; row?: number; column?: string };

export function issueSeverity(code: ImportIssueCode): IssueSeverity {
  return ISSUE_CATALOG[code].severity;
}

export function renderIssueMessage(
  code: ImportIssueCode,
  params: IssueParams = {},
): string {
  return ISSUE_MESSAGES[code].replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = params[key];

    if (value === undefined) {
      return '';
    }

    if (code === 'LIMIT_EXCEEDED' && key === 'what') {
      return LIMIT_LABELS[value as LimitExceededWhat] ?? String(value);
    }

    return String(value);
  });
}

export function makeIssue(
  code: ImportIssueCode,
  location: IssueLocation = {},
  params?: IssueParams,
): ImportIssue {
  return {
    code,
    message: renderIssueMessage(code, params),
    ...(location.path === undefined ? {} : { path: location.path }),
    ...(location.row === undefined ? {} : { row: location.row }),
    ...(location.column === undefined ? {} : { column: location.column }),
    ...(params === undefined ? {} : { params }),
  };
}

export type TransferTranslationEntry = {
  name: string;
  description?: string | null;
};

export type CategoryTranslationsDoc = Partial<
  Record<TransferLocale, { name: string }>
>;

export type ItemTranslationsDoc = Partial<
  Record<TransferLocale, TransferTranslationEntry>
>;

export type ModifierTranslationsDoc = Partial<
  Record<TransferLocale, { name: string }>
>;

export type OptionDoc = {
  name: string;
  priceDelta: string;
  isAvailable: boolean;
  imageUrl: string | null;
  translations?: ModifierTranslationsDoc;
  childGroups: GroupDoc[];
};

export type GroupDoc = {
  key?: string;
  name: string;
  selectionType: ModifierSelectionType;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  translations?: ModifierTranslationsDoc;
  options: OptionDoc[];
};

export type ItemDoc = {
  name: string;
  description: string | null;
  price: string;
  sku: string | null;
  itemType?: MenuItemType;
  station: string;
  isAvailable: boolean;
  dietaryTags: string[];
  imageUrl: string | null;
  translations: ItemTranslationsDoc;
  modifierGroups: string[];
};

export type CategoryDoc = {
  name: string;
  status: MenuCategoryStatus;
  availability?: CategoryAvailability | null;
  translations: CategoryTranslationsDoc;
  children: CategoryDoc[];
  items: ItemDoc[];
};

export type StationDoc = { name: string; stationType: PreparationStationType };

export type MenuTransferDocument = {
  format: typeof MENU_TRANSFER_FORMAT;
  version: number;
  exportedAt: string;
  source: { branchName: string; menuName: string };
  menu: { name: string; defaultLanguage: 'es' | 'en' };
  stations: StationDoc[];
  modifierGroups: GroupDoc[];
  categories: CategoryDoc[];
};

export type ImportOptions = {
  name: string | null;
  nameSuffix: string;
  createMissingStations: boolean;
  defaultStationId: string | null;
};

export type ContextStation = {
  id: string;
  name: string;
  stationType: PreparationStationType;
  status: PreparationStationStatus;
};

export type ContextOption = {
  name: string;
  priceDelta: { toString(): string } | string | number;
  childGroups?: ContextGroupNode[];
};

export type ContextGroupNode = {
  name: string;
  selectionType: string;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  options: ContextOption[];
};

export type ContextRootGroup = ContextGroupNode & { id: string };

export type ImportContext = {
  stations: ContextStation[];
  rootGroups: ContextRootGroup[];
  supabaseUrl: string | null;
};

export type CsvLocation = { row: number; column?: string };

export type ImportSource =
  | { format: 'json' }
  | {
      format: 'csv';
      locate: (path: string) => CsvLocation | null;
      issues: ImportIssue[];
    };

export type StationResolution = 'MATCHED' | 'CREATE' | 'FALLBACK' | 'MISSING';

export type ImportSummary = {
  categories: number;
  items: number;
  modifierGroupsCreated: number;
  modifierGroupsReused: number;
  optionsCreated: number;
  translations: number;
  imagesKept: number;
  imagesDropped: number;
  itemsWithoutStation: number;
  stations: Array<{
    name: string;
    resolution: StationResolution;
    targetStationId: string | null;
    itemCount: number;
  }>;
};

export type ImportReport = {
  valid: boolean;
  format: 'json' | 'csv';
  menuName: string;
  summary: ImportSummary;
  errors: ImportIssue[];
  warnings: ImportIssue[];
  totalErrors: number;
  totalWarnings: number;
  truncated: boolean;
};

export type PlannedStation = {
  id: string;
  name: string;
  stationType: PreparationStationType;
};

export type PlannedGroup = {
  id: string;
  level: number;
  parentOptionId: string | null;
  name: string;
  selectionType: ModifierSelectionType;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  sortOrder: number;
};

export type PlannedOption = {
  id: string;
  level: number;
  modifierGroupId: string;
  name: string;
  priceDelta: string;
  isAvailable: boolean;
  sortOrder: number;
};

export type PlannedCategory = {
  id: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
  status: MenuCategoryStatus;
  availability: CategoryAvailability | null;
};

export type PlannedItem = {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  price: string;
  sku: string | null;
  itemType: MenuItemType;
  preparationStationId: string;
  isAvailable: boolean;
  dietaryTags: string[];
  sortOrder: number;
  imageUrl: string | null;
  groupLinks: Array<{ modifierGroupId: string; sortOrder: number }>;
};

export type PlannedTranslation = {
  entityType:
    'MENU_CATEGORY' | 'MENU_ITEM' | 'MODIFIER_GROUP' | 'MODIFIER_OPTION';
  entityId: string;
  locale: TransferLocale;
  fieldName: 'name' | 'description';
  translatedValue: string;
};

export type ImportPlan = {
  menu: { id: string; name: string; defaultLanguage: 'es' | 'en' };
  stationsToCreate: PlannedStation[];
  groups: PlannedGroup[];
  options: PlannedOption[];
  categories: PlannedCategory[];
  items: PlannedItem[];
  translations: PlannedTranslation[];
  groupsCreated: number;
  groupsReused: number;
  imagesDropped: number;
};
