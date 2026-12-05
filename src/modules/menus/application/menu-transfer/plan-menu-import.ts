import { BadRequestException } from '@nestjs/common';
import {
  MenuCategoryStatus,
  MenuItemType,
  ModifierSelectionType,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  normalizeCategoryAvailability,
  type CategoryAvailability,
} from '../../domain/availability-schedule';
import { DIETARY_TAGS } from '../../domain/dietary-tags';
import {
  MAX_CATEGORIES,
  MAX_CATEGORY_NAME,
  MAX_DESCRIPTION,
  MAX_GROUPS,
  MAX_GROUP_NAME,
  MAX_ITEMS,
  MAX_ITEM_NAME,
  MAX_MENU_NAME,
  MAX_OPTIONS,
  MAX_OPTIONS_PER_GROUP,
  MAX_OPTION_NAME,
  MAX_REPORTED_ISSUES,
  MAX_ROOT_GROUPS,
  MAX_SELECT,
  MAX_SKU,
  MAX_STATION_NAME,
  MAX_URL,
  PRICE_DELTA_PATTERN,
  PRICE_PATTERN,
  issueSeverity,
  makeIssue,
  type ContextStation,
  type ImportContext,
  type ImportIssue,
  type ImportIssueCode,
  type ImportOptions,
  type ImportPlan,
  type ImportReport,
  type ImportSource,
  type IssueParams,
  type LimitExceededWhat,
  type PlannedCategory,
  type PlannedGroup,
  type PlannedItem,
  type PlannedOption,
  type PlannedStation,
  type PlannedTranslation,
  type StationResolution,
  type TransferLocale,
} from '../../domain/menu-transfer';
import {
  MODIFIER_MAX_DEPTH,
  assertValidGroupShape,
} from '../../domain/modifier-tree';
import { MAX_CATEGORY_DEPTH } from '../menu-category-tree';
import { normalizeTranslationLocale } from '../translation-locale';
import { groupSignature } from './menu-group-signature';
import { isAllowedMenuImageUrl } from './menu-image-url';
import { cleanText, hasInvalidChars, normalizeKey } from './menu-transfer-text';

export type PlanMenuImportInput = {
  document: unknown;
  source: ImportSource;
  context: ImportContext;
  options: ImportOptions;
};

export type PlanMenuImportResult = {
  report: ImportReport;
  plan: ImportPlan | null;
};

const ITEM_TYPES: string[] = Object.values(MenuItemType);
const CATEGORY_STATUSES: string[] = Object.values(MenuCategoryStatus);
const SELECTION_TYPES: string[] = Object.values(ModifierSelectionType);
const STATION_TYPES: string[] = Object.values(PreparationStationType);
const MAX_KEY = 60;
const MAX_PRICE = 999_999_999;
const MAX_PRICE_DIGITS = 9;
const MAX_ECHO = 40;
const GROUPED_PRICE = /^\d{1,3}(?:[. \u00a0\u202f]\d{3})+$/;
const PLAIN_PRICE = /^\d{1,9}$/;
const DEFAULT_CSV_MENU_NAME = 'Carta importada';
const DEFAULT_MENU_BASE_NAME = 'Carta';

class StopPlanning extends Error {}

type Rec = Record<string, unknown>;

type GroupRef = { target: string; path: string };

function asRecord(value: unknown): Rec | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function own(record: Rec, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key)
    ? record[key]
    : undefined;
}

class IssueSink {
  readonly errors: ImportIssue[] = [];
  readonly warnings: ImportIssue[] = [];
  totalErrors = 0;
  totalWarnings = 0;
  truncated = false;

  constructor(private readonly source: ImportSource) {}

  push(issue: ImportIssue): void {
    const isError = issueSeverity(issue.code) === 'error';
    const target = isError ? this.errors : this.warnings;

    if (isError) {
      this.totalErrors += 1;
    } else {
      this.totalWarnings += 1;
    }

    if (target.length < MAX_REPORTED_ISSUES) {
      target.push(issue);
    } else {
      this.truncated = true;
    }
  }

  add(code: ImportIssueCode, path: string, params?: IssueParams): void {
    const located =
      this.source.format === 'csv' ? this.source.locate(path) : null;

    this.push(
      makeIssue(
        code,
        located ? { row: located.row, column: located.column } : { path },
        params,
      ),
    );
  }
}

function parseWholeNumber(
  value: unknown,
  kind: 'price' | 'delta',
  lenient: boolean,
): string | null {
  if (typeof value === 'number') {
    const inRange =
      Number.isInteger(value) &&
      Math.abs(value) <= MAX_PRICE &&
      (kind === 'delta' || value >= 0);

    return inRange ? String(Number(value)) : null;
  }

  if (typeof value !== 'string') {
    return null;
  }

  const pattern = kind === 'price' ? PRICE_PATTERN : PRICE_DELTA_PATTERN;

  if (pattern.test(value)) {
    return String(Number(value));
  }

  if (!lenient || kind !== 'price') {
    return null;
  }

  const stripped = value.replace(/^\$/, '').trim();

  if (!PLAIN_PRICE.test(stripped) && !GROUPED_PRICE.test(stripped)) {
    return null;
  }

  const digits = stripped.replace(/[. \u00a0\u202f]/g, '');

  return digits.length <= MAX_PRICE_DIGITS ? String(Number(digits)) : null;
}

type OptionNode = {
  name: string;
  priceDelta: string;
  isAvailable: boolean;
  translations: ReadTranslation[];
  childGroups: GroupNode[];
};

type GroupNode = {
  key?: string;
  path: string;
  name: string;
  selectionType: ModifierSelectionType;
  minSelect: number;
  maxSelect: number | null;
  isRequired: boolean;
  translations: ReadTranslation[];
  options: OptionNode[];
};

type StationEntry = {
  name: string;
  resolution: StationResolution;
  targetStationId: string | null;
  useId: string | null;
  stationType: PreparationStationType;
  itemCount: number;
};

type ResolvedGroup = { id: string; name: string };

type PendingItem = {
  item: PlannedItem;
  groupRefs: GroupRef[];
};

type ReadTranslation = {
  locale: TransferLocale;
  name: string;
  description: string | null;
};

class Planner {
  private readonly sink: IssueSink;
  private readonly csv: boolean;
  private readonly stationEntries = new Map<string, StationEntry>();
  private readonly declaredStationTypes = new Map<
    string,
    PreparationStationType
  >();
  private readonly stationsToCreate: PlannedStation[] = [];
  private readonly contextStations = new Map<string, ContextStation>();
  private readonly defaultStation: ContextStation | null;
  private readonly existingSignatures = new Map<string, string>();
  private readonly existingByName = new Map<string, string[]>();
  private readonly groupNodes: GroupNode[] = [];
  private readonly groupNodesByKey = new Map<string, GroupNode>();
  private readonly resolvedGroups = new Map<string, ResolvedGroup>();
  private readonly reusedGroupIds = new Set<string>();
  private readonly plannedGroups: PlannedGroup[] = [];
  private readonly plannedOptions: PlannedOption[] = [];
  private readonly categories: PlannedCategory[] = [];
  private readonly pendingItems: PendingItem[] = [];
  private readonly translations: PlannedTranslation[] = [];
  private categoryCount = 0;
  private itemCount = 0;
  private rootGroupCount = 0;
  private groupCount = 0;
  private optionCount = 0;
  private optionImages = 0;
  private imagesKept = 0;
  private imagesDropped = 0;
  private itemsWithoutStation = 0;
  private groupsCreated = 0;
  private optionsCreated = 0;
  private menuName = '';
  private defaultLanguage: 'es' | 'en' = 'es';

  constructor(private readonly input: PlanMenuImportInput) {
    this.sink = new IssueSink(input.source);
    this.csv = input.source.format === 'csv';

    for (const station of input.context.stations) {
      const key = normalizeKey(station.name);
      const current = this.contextStations.get(key);

      if (
        !current ||
        (current.status !== PreparationStationStatus.ACTIVE &&
          station.status === PreparationStationStatus.ACTIVE)
      ) {
        this.contextStations.set(key, station);
      }
    }

    this.defaultStation =
      input.context.stations.find(
        (station) =>
          station.id === input.options.defaultStationId &&
          station.status === PreparationStationStatus.ACTIVE,
      ) ?? null;

    for (const group of input.context.rootGroups) {
      const signature = groupSignature(group);

      if (!this.existingSignatures.has(signature)) {
        this.existingSignatures.set(signature, group.id);
      }

      const nameKey = normalizeKey(group.name);
      const sameName = this.existingByName.get(nameKey) ?? [];

      sameName.push(group.id);
      this.existingByName.set(nameKey, sameName);
    }
  }

  run(): PlanMenuImportResult {
    try {
      this.execute();
    } catch (error) {
      if (!(error instanceof StopPlanning)) {
        throw error;
      }
    }

    return this.finish();
  }

  private execute(): void {
    const { source, document } = this.input;

    if (source.format === 'csv') {
      for (const issue of source.issues) {
        this.sink.push(issue);
      }

      if (source.issues.some((issue) => issue.code === 'LIMIT_EXCEEDED')) {
        throw new StopPlanning();
      }
    }

    const root = asRecord(document);

    if (!root) {
      this.sink.add('TYPE_INVALID', '');
      throw new StopPlanning();
    }

    this.readMenu(root);
    this.readStations(root);
    this.readGroups(root);
    this.readCategories(root);
    this.resolveGroups();
    this.finalizeItems();

    if (this.itemCount === 0) {
      this.sink.add('NO_ITEMS', 'categories');
    }
  }

  private limit(what: LimitExceededWhat, limit: number): never {
    this.sink.push(makeIssue('LIMIT_EXCEEDED', {}, { limit, what }));
    throw new StopPlanning();
  }

  private text(
    record: Rec,
    key: string,
    path: string,
    max: number,
    options: { required?: boolean; multiline?: boolean } = {},
  ): string | undefined {
    const target = `${path}.${key}`;
    const value = own(record, key);

    if (value === undefined || value === null) {
      if (options.required) {
        this.sink.add('REQUIRED', target);
      }

      return undefined;
    }

    if (typeof value !== 'string') {
      this.sink.add('TYPE_INVALID', target);
      return undefined;
    }

    const cleaned = cleanText(value);

    if (hasInvalidChars(cleaned, options.multiline === true)) {
      this.sink.add('TEXT_INVALID', target);
      return undefined;
    }

    if (cleaned === '') {
      if (options.required) {
        this.sink.add('REQUIRED', target);
      }

      return undefined;
    }

    if (cleaned.length > max) {
      this.sink.add('TOO_LONG', target, { max });
      return undefined;
    }

    return cleaned;
  }

  private bool(
    record: Rec,
    key: string,
    path: string,
    fallback: boolean,
  ): boolean {
    const value = own(record, key);

    if (value === undefined || value === null) {
      return fallback;
    }

    if (typeof value !== 'boolean') {
      this.sink.add('TYPE_INVALID', `${path}.${key}`);
      return fallback;
    }

    return value;
  }

  private selectCount(
    record: Rec,
    key: string,
    path: string,
  ): number | null | undefined {
    const value = own(record, key);

    if (value === undefined || value === null) {
      return null;
    }

    if (typeof value !== 'number' || !Number.isInteger(value)) {
      this.sink.add('TYPE_INVALID', `${path}.${key}`);
      return undefined;
    }

    if (value < 0 || value > MAX_SELECT) {
      this.sink.add('GROUP_SHAPE_INVALID', `${path}.${key}`);
      return undefined;
    }

    return value;
  }

  private readMenu(root: Rec): void {
    const suffix = this.input.options.nameSuffix;
    const fixed = this.input.options.name;
    const menu = asRecord(own(root, 'menu'));
    let fileName: string | undefined;

    if (own(root, 'menu') !== undefined && !menu) {
      this.sink.add('TYPE_INVALID', 'menu');
    }

    if (menu && fixed === null) {
      fileName = this.text(menu, 'name', 'menu', MAX_MENU_NAME);
    }

    if (fixed !== null) {
      this.menuName = cleanText(fixed);
    } else if (this.csv) {
      this.menuName = DEFAULT_CSV_MENU_NAME;
    } else {
      const base = fileName ?? DEFAULT_MENU_BASE_NAME;

      this.menuName = `${base.slice(0, MAX_MENU_NAME - suffix.length)}${suffix}`;
    }

    const language = menu ? own(menu, 'defaultLanguage') : undefined;

    if (language === undefined || language === null) {
      return;
    }

    const normalized =
      typeof language === 'string' ? language.trim().toLowerCase() : '';

    if (normalized === 'es' || normalized === 'en') {
      this.defaultLanguage = normalized;
    } else {
      this.sink.add('DEFAULT_LANGUAGE_FALLBACK', 'menu.defaultLanguage');
    }
  }

  private readStations(root: Rec): void {
    const value = own(root, 'stations');

    if (value === undefined || value === null) {
      return;
    }

    if (!Array.isArray(value)) {
      this.sink.add('TYPE_INVALID', 'stations');
      return;
    }

    (value as unknown[]).forEach((entry, index) => {
      const path = `stations[${index}]`;
      const record = asRecord(entry);

      if (!record) {
        this.sink.add('TYPE_INVALID', path);
        return;
      }

      const name = this.text(record, 'name', path, MAX_STATION_NAME, {
        required: true,
      });
      const type = own(record, 'stationType');

      if (typeof type !== 'string' || !STATION_TYPES.includes(type)) {
        this.sink.add(
          type === undefined || type === null ? 'REQUIRED' : 'ENUM_INVALID',
          `${path}.stationType`,
        );
        return;
      }

      if (
        name !== undefined &&
        !this.declaredStationTypes.has(normalizeKey(name))
      ) {
        this.declaredStationTypes.set(
          normalizeKey(name),
          type as PreparationStationType,
        );
      }
    });
  }

  private readGroups(root: Rec): void {
    const value = own(root, 'modifierGroups');

    if (value === undefined || value === null) {
      return;
    }

    if (!Array.isArray(value)) {
      this.sink.add('TYPE_INVALID', 'modifierGroups');
      return;
    }

    (value as unknown[]).forEach((entry, index) => {
      const path = `modifierGroups[${index}]`;

      this.rootGroupCount += 1;

      if (this.rootGroupCount > MAX_ROOT_GROUPS) {
        this.limit('rootGroups', MAX_ROOT_GROUPS);
      }

      const node = this.readGroup(entry, path, 1, true);

      if (!node) {
        return;
      }

      this.groupNodes.push(node);

      if (node.key === undefined) {
        return;
      }

      if (this.groupNodesByKey.has(node.key)) {
        this.sink.add('MODIFIER_GROUP_KEY_DUPLICATE', `${path}.key`, {
          key: node.key,
        });
      } else {
        this.groupNodesByKey.set(node.key, node);
      }
    });
  }

  private readGroup(
    entry: unknown,
    path: string,
    depth: number,
    isRoot: boolean,
  ): GroupNode | null {
    const record = asRecord(entry);

    if (!record) {
      this.sink.add('TYPE_INVALID', path);
      return null;
    }

    this.groupCount += 1;

    if (this.groupCount > MAX_GROUPS) {
      this.limit('groups', MAX_GROUPS);
    }

    const key = isRoot
      ? this.text(record, 'key', path, MAX_KEY, { required: true })
      : undefined;
    const name = this.text(record, 'name', path, MAX_GROUP_NAME, {
      required: true,
    });
    const rawType = own(record, 'selectionType');
    const selectionType =
      typeof rawType === 'string' && SELECTION_TYPES.includes(rawType)
        ? (rawType as ModifierSelectionType)
        : null;

    if (!selectionType) {
      this.sink.add(
        rawType === undefined || rawType === null ? 'REQUIRED' : 'ENUM_INVALID',
        `${path}.selectionType`,
      );
    }

    const minValue = this.selectCount(record, 'minSelect', path);
    const maxSelect = this.selectCount(record, 'maxSelect', path);
    const minSelect = minValue ?? 0;

    if (selectionType && minValue !== undefined && maxSelect !== undefined) {
      try {
        assertValidGroupShape({ selectionType, minSelect, maxSelect });
      } catch (error) {
        if (!(error instanceof BadRequestException)) {
          throw error;
        }

        this.sink.add('GROUP_SHAPE_INVALID', path);
      }
    }

    return {
      key,
      path,
      name: name ?? '',
      selectionType: selectionType ?? ModifierSelectionType.MANY,
      minSelect,
      maxSelect: maxSelect ?? null,
      isRequired: this.bool(record, 'isRequired', path, false),
      translations: this.readTranslations(
        own(record, 'translations'),
        path,
        MAX_GROUP_NAME,
        false,
      ),
      options: this.readOptions(record, path, depth),
    };
  }

  private readOptions(record: Rec, path: string, depth: number): OptionNode[] {
    const value = own(record, 'options');

    if (value === undefined || value === null) {
      return [];
    }

    if (!Array.isArray(value)) {
      this.sink.add('TYPE_INVALID', `${path}.options`);
      return [];
    }

    if (value.length > MAX_OPTIONS_PER_GROUP) {
      this.limit('optionsPerGroup', MAX_OPTIONS_PER_GROUP);
    }

    const options: OptionNode[] = [];

    (value as unknown[]).forEach((entry, index) => {
      const optionPath = `${path}.options[${index}]`;
      const option = asRecord(entry);

      if (!option) {
        this.sink.add('TYPE_INVALID', optionPath);
        return;
      }

      this.optionCount += 1;

      if (this.optionCount > MAX_OPTIONS) {
        this.limit('options', MAX_OPTIONS);
      }

      const name = this.text(option, 'name', optionPath, MAX_OPTION_NAME, {
        required: true,
      });
      const rawDelta = own(option, 'priceDelta');
      let priceDelta = '0';

      if (rawDelta !== undefined && rawDelta !== null) {
        const parsed = parseWholeNumber(rawDelta, 'delta', false);

        if (parsed === null) {
          this.sink.add('PRICE_DELTA_INVALID', `${optionPath}.priceDelta`);
        } else {
          priceDelta = parsed;
        }
      }

      const image = own(option, 'imageUrl');

      if (typeof image === 'string' && image.trim() !== '') {
        this.optionImages += 1;
      }

      options.push({
        name: name ?? '',
        priceDelta,
        isAvailable: this.bool(option, 'isAvailable', optionPath, true),
        translations: this.readTranslations(
          own(option, 'translations'),
          optionPath,
          MAX_OPTION_NAME,
          false,
        ),
        childGroups: this.readChildGroups(option, optionPath, depth),
      });
    });

    return options;
  }

  private readChildGroups(
    option: Rec,
    optionPath: string,
    depth: number,
  ): GroupNode[] {
    const value = own(option, 'childGroups');

    if (value === undefined || value === null) {
      return [];
    }

    if (!Array.isArray(value)) {
      this.sink.add('TYPE_INVALID', `${optionPath}.childGroups`);
      return [];
    }

    if (value.length === 0) {
      return [];
    }

    if (depth >= MODIFIER_MAX_DEPTH) {
      this.sink.add('MODIFIER_DEPTH_EXCEEDED', `${optionPath}.childGroups`);
      return [];
    }

    const children: GroupNode[] = [];

    (value as unknown[]).forEach((entry, index) => {
      const node = this.readGroup(
        entry,
        `${optionPath}.childGroups[${index}]`,
        depth + 1,
        false,
      );

      if (node) {
        children.push(node);
      }
    });

    return children;
  }

  private readCategories(root: Rec): void {
    const value = own(root, 'categories');

    if (value === undefined || value === null) {
      this.sink.add('REQUIRED', 'categories');
      return;
    }

    if (!Array.isArray(value)) {
      this.sink.add('TYPE_INVALID', 'categories');
      return;
    }

    this.readCategoryList(value as unknown[], 'categories', null, 1);
  }

  private readCategoryList(
    list: unknown[],
    pathPrefix: string,
    parentId: string | null,
    level: number,
  ): void {
    const names = new Set<string>();

    list.forEach((entry, index) => {
      this.readCategory(
        entry,
        `${pathPrefix}[${index}]`,
        parentId,
        level,
        index,
        names,
      );
    });
  }

  private readCategory(
    entry: unknown,
    path: string,
    parentId: string | null,
    level: number,
    sortOrder: number,
    siblingNames: Set<string>,
  ): void {
    const record = asRecord(entry);

    if (!record) {
      this.sink.add('TYPE_INVALID', path);
      return;
    }

    this.categoryCount += 1;

    if (this.categoryCount > MAX_CATEGORIES) {
      this.limit('categories', MAX_CATEGORIES);
    }

    const id = randomUUID();
    const name = this.text(record, 'name', path, MAX_CATEGORY_NAME, {
      required: true,
    });

    if (name !== undefined) {
      const key = normalizeKey(name);

      if (siblingNames.has(key)) {
        this.sink.add('CATEGORY_NAME_DUPLICATE', `${path}.name`);
      }

      siblingNames.add(key);
    }

    const rawStatus = own(record, 'status');
    let status: MenuCategoryStatus = MenuCategoryStatus.ACTIVE;

    if (rawStatus !== undefined && rawStatus !== null) {
      if (
        typeof rawStatus === 'string' &&
        CATEGORY_STATUSES.includes(rawStatus)
      ) {
        status = rawStatus as MenuCategoryStatus;
      } else {
        this.sink.add('ENUM_INVALID', `${path}.status`);
      }
    }

    this.categories.push({
      id,
      parentId,
      name: name ?? '',
      sortOrder,
      status,
      availability: this.readAvailability(record, path),
    });

    for (const translation of this.readTranslations(
      own(record, 'translations'),
      path,
      MAX_CATEGORY_NAME,
      false,
    )) {
      this.translations.push({
        entityType: 'MENU_CATEGORY',
        entityId: id,
        locale: translation.locale,
        fieldName: 'name',
        translatedValue: translation.name,
      });
    }

    this.readCategoryItems(record, path, id);
    this.readCategoryChildren(record, path, id, level);
  }

  private readAvailability(
    record: Rec,
    path: string,
  ): CategoryAvailability | null {
    const raw = own(record, 'availability');

    if (raw === undefined || raw === null) {
      return null;
    }

    const result = normalizeCategoryAvailability(raw);

    if (!result.ok) {
      this.sink.add('CATEGORY_AVAILABILITY_INVALID', `${path}.availability`);
      return null;
    }

    return result.value;
  }

  private readCategoryItems(
    record: Rec,
    path: string,
    categoryId: string,
  ): void {
    const items = own(record, 'items');

    if (items === undefined || items === null) {
      return;
    }

    if (!Array.isArray(items)) {
      this.sink.add('TYPE_INVALID', `${path}.items`);
      return;
    }

    const names = new Set<string>();

    (items as unknown[]).forEach((entry, index) => {
      this.readItem(entry, `${path}.items[${index}]`, categoryId, index, names);
    });
  }

  private readCategoryChildren(
    record: Rec,
    path: string,
    categoryId: string,
    level: number,
  ): void {
    const children = own(record, 'children');

    if (children === undefined || children === null) {
      return;
    }

    if (!Array.isArray(children)) {
      this.sink.add('TYPE_INVALID', `${path}.children`);
      return;
    }

    if (children.length === 0) {
      return;
    }

    if (level >= MAX_CATEGORY_DEPTH) {
      this.sink.add('CATEGORY_DEPTH_EXCEEDED', `${path}.children`);
      return;
    }

    this.readCategoryList(
      children as unknown[],
      `${path}.children`,
      categoryId,
      level + 1,
    );
  }

  private readTranslations(
    value: unknown,
    path: string,
    maxName: number,
    withDescription: boolean,
  ): ReadTranslation[] {
    if (value === undefined || value === null) {
      return [];
    }

    const record = asRecord(value);

    if (!record) {
      this.sink.add('TYPE_INVALID', `${path}.translations`);
      return [];
    }

    const result: ReadTranslation[] = [];
    const seen = new Set<string>();

    for (const key of Object.keys(record)) {
      const locale = normalizeTranslationLocale(key);

      if (!locale) {
        this.sink.add(
          'TRANSLATION_LOCALE_UNSUPPORTED',
          `${path}.translations`,
          { locale: key.slice(0, MAX_ECHO) },
        );
        continue;
      }

      if (seen.has(locale)) {
        this.sink.add('TRANSLATION_LOCALE_DUPLICATE', `${path}.translations`, {
          locale,
        });
        continue;
      }

      seen.add(locale);

      const translationPath = `${path}.translations.${key}`;
      const entry = asRecord(own(record, key));

      if (!entry) {
        this.sink.add('TYPE_INVALID', translationPath);
        continue;
      }

      const description = withDescription
        ? this.text(entry, 'description', translationPath, MAX_DESCRIPTION, {
            multiline: true,
          })
        : undefined;
      const name = this.text(entry, 'name', translationPath, maxName, {
        required: description !== undefined,
      });

      if (name !== undefined) {
        result.push({
          locale,
          name,
          description: description ?? null,
        });
      }
    }

    return result;
  }

  private readItem(
    entry: unknown,
    path: string,
    categoryId: string,
    sortOrder: number,
    siblingNames: Set<string>,
  ): void {
    const record = asRecord(entry);

    if (!record) {
      this.sink.add('TYPE_INVALID', path);
      return;
    }

    this.itemCount += 1;

    if (this.itemCount > MAX_ITEMS) {
      this.limit('items', MAX_ITEMS);
    }

    const id = randomUUID();
    const name = this.text(record, 'name', path, MAX_ITEM_NAME, {
      required: true,
    });

    if (name !== undefined) {
      const key = normalizeKey(name);

      if (siblingNames.has(key)) {
        this.sink.add('ITEM_NAME_DUPLICATE', `${path}.name`);
      }

      siblingNames.add(key);
    }

    const description =
      this.text(record, 'description', path, MAX_DESCRIPTION, {
        multiline: true,
      }) ?? null;
    const price = this.readPrice(record, path);
    const sku = this.text(record, 'sku', path, MAX_SKU) ?? null;
    const isAvailable = this.bool(record, 'isAvailable', path, true);
    const station = this.resolveStation(
      this.text(record, 'station', path, MAX_STATION_NAME),
      path,
    );
    const itemType = this.readItemType(record, path, station?.stationType);

    this.pendingItems.push({
      item: {
        id,
        categoryId,
        name: name ?? '',
        description,
        price: price ?? '0',
        sku,
        itemType: itemType ?? MenuItemType.FOOD,
        preparationStationId: station?.useId ?? '',
        isAvailable,
        dietaryTags: this.readTags(record, path),
        sortOrder,
        imageUrl: this.readImage(record, path),
        groupLinks: [],
      },
      groupRefs: this.readGroupRefs(record, path),
    });

    for (const translation of this.readTranslations(
      own(record, 'translations'),
      path,
      MAX_ITEM_NAME,
      true,
    )) {
      this.translations.push({
        entityType: 'MENU_ITEM',
        entityId: id,
        locale: translation.locale,
        fieldName: 'name',
        translatedValue: translation.name,
      });

      if (translation.description) {
        this.translations.push({
          entityType: 'MENU_ITEM',
          entityId: id,
          locale: translation.locale,
          fieldName: 'description',
          translatedValue: translation.description,
        });
      }
    }
  }

  private readPrice(record: Rec, path: string): string | null {
    const raw = own(record, 'price');

    if (raw === undefined || raw === null || raw === '') {
      this.sink.add('REQUIRED', `${path}.price`);
      return null;
    }

    const parsed = parseWholeNumber(raw, 'price', this.csv);

    if (parsed === null) {
      this.sink.add('PRICE_INVALID', `${path}.price`);
      return null;
    }

    if (parsed === '0') {
      this.sink.add('ITEM_PRICE_ZERO', `${path}.price`);
    }

    return parsed;
  }

  private readItemType(
    record: Rec,
    path: string,
    stationType: PreparationStationType | undefined,
  ): MenuItemType | null {
    const raw = own(record, 'itemType');

    if (raw === undefined || raw === null || raw === '') {
      if (!this.csv) {
        this.sink.add('REQUIRED', `${path}.itemType`);
        return null;
      }

      if (
        stationType === PreparationStationType.BAR ||
        stationType === PreparationStationType.COFFEE
      ) {
        return MenuItemType.DRINK;
      }

      return stationType === PreparationStationType.DESSERT
        ? MenuItemType.DESSERT
        : MenuItemType.FOOD;
    }

    if (typeof raw !== 'string' || !ITEM_TYPES.includes(raw)) {
      this.sink.add('ENUM_INVALID', `${path}.itemType`);
      return null;
    }

    return raw as MenuItemType;
  }

  private readTags(record: Rec, path: string): string[] {
    const raw = own(record, 'dietaryTags');

    if (raw === undefined || raw === null) {
      return [];
    }

    if (!Array.isArray(raw)) {
      this.sink.add('TYPE_INVALID', `${path}.dietaryTags`);
      return [];
    }

    const tags: string[] = [];

    for (const entry of raw as unknown[]) {
      const tag = typeof entry === 'string' ? entry.trim().toUpperCase() : '';

      if ((DIETARY_TAGS as readonly string[]).includes(tag)) {
        if (!tags.includes(tag)) {
          tags.push(tag);
        }
      } else {
        this.sink.add('DIETARY_TAG_UNKNOWN', `${path}.dietaryTags`, {
          tag: (typeof entry === 'string' ? entry : '?').slice(0, MAX_ECHO),
        });
      }
    }

    return tags;
  }

  private readImage(record: Rec, path: string): string | null {
    const raw = own(record, 'imageUrl');

    if (raw === undefined || raw === null || raw === '') {
      return null;
    }

    if (
      typeof raw === 'string' &&
      raw.length <= MAX_URL &&
      isAllowedMenuImageUrl(raw, this.input.context.supabaseUrl)
    ) {
      this.imagesKept += 1;
      return raw;
    }

    this.imagesDropped += 1;
    this.sink.add('IMAGE_URL_NOT_ALLOWED', `${path}.imageUrl`);

    return null;
  }

  private readGroupRefs(record: Rec, path: string): GroupRef[] {
    const raw = own(record, 'modifierGroups');

    if (raw === undefined || raw === null) {
      return [];
    }

    if (!Array.isArray(raw)) {
      this.sink.add('TYPE_INVALID', `${path}.modifierGroups`);
      return [];
    }

    const refs: GroupRef[] = [];

    (raw as unknown[]).forEach((entry, index) => {
      const refPath = `${path}.modifierGroups[${index}]`;

      if (typeof entry !== 'string') {
        this.sink.add('TYPE_INVALID', refPath);
        return;
      }

      const reference = cleanText(entry);

      if (reference === '') {
        return;
      }

      if (this.csv) {
        this.readGroupName(reference, refPath, refs);
      } else if (this.groupNodesByKey.has(reference)) {
        refs.push({ target: reference, path: refPath });
      } else {
        this.sink.add('MODIFIER_GROUP_KEY_UNKNOWN', refPath, {
          key: reference.slice(0, MAX_ECHO),
        });
      }
    });

    return refs;
  }

  private readGroupName(name: string, path: string, refs: GroupRef[]): void {
    const matches = this.existingByName.get(normalizeKey(name)) ?? [];

    if (matches.length === 0) {
      this.sink.add('MODIFIER_GROUP_NOT_FOUND', path, {
        group: name.slice(0, MAX_ECHO),
      });
    } else if (matches.length > 1) {
      this.sink.add('MODIFIER_GROUP_AMBIGUOUS', path, {
        group: name.slice(0, MAX_ECHO),
      });
    } else {
      this.reusedGroupIds.add(matches[0]);
      refs.push({ target: matches[0], path });
    }
  }

  private resolveStation(
    name: string | undefined,
    path: string,
  ): StationEntry | null {
    if (name === undefined) {
      this.itemsWithoutStation += 1;

      if (!this.defaultStation) {
        this.sink.add('STATION_REQUIRED', `${path}.station`);
        return null;
      }

      return {
        name: this.defaultStation.name,
        resolution: 'MATCHED',
        targetStationId: this.defaultStation.id,
        useId: this.defaultStation.id,
        stationType: this.defaultStation.stationType,
        itemCount: 0,
      };
    }

    const key = normalizeKey(name);
    let entry = this.stationEntries.get(key);

    if (!entry) {
      entry = this.matchStation(key, name, path);
      this.stationEntries.set(key, entry);
    }

    entry.itemCount += 1;

    if (entry.resolution === 'MISSING') {
      this.sink.add('STATION_NOT_FOUND', `${path}.station`, { station: name });
      return null;
    }

    return entry;
  }

  private matchStation(key: string, name: string, path: string): StationEntry {
    const existing = this.contextStations.get(key);

    if (existing) {
      if (existing.status !== PreparationStationStatus.ACTIVE) {
        this.sink.add('STATION_INACTIVE', `${path}.station`, {
          station: existing.name,
        });
      }

      return {
        name: existing.name,
        resolution: 'MATCHED',
        targetStationId: existing.id,
        useId: existing.id,
        stationType: existing.stationType,
        itemCount: 0,
      };
    }

    if (this.input.options.createMissingStations) {
      const stationType =
        this.declaredStationTypes.get(key) ?? PreparationStationType.OTHER;
      const id = randomUUID();

      this.stationsToCreate.push({ id, name, stationType });

      return {
        name,
        resolution: 'CREATE',
        targetStationId: null,
        useId: id,
        stationType,
        itemCount: 0,
      };
    }

    if (this.defaultStation) {
      this.sink.add('STATION_FALLBACK', `${path}.station`, { station: name });

      return {
        name,
        resolution: 'FALLBACK',
        targetStationId: this.defaultStation.id,
        useId: this.defaultStation.id,
        stationType: this.defaultStation.stationType,
        itemCount: 0,
      };
    }

    return {
      name,
      resolution: 'MISSING',
      targetStationId: null,
      useId: null,
      stationType: PreparationStationType.OTHER,
      itemCount: 0,
    };
  }

  private resolveGroups(): void {
    if (this.csv) {
      return;
    }

    const referenced = new Set<string>();

    for (const pending of this.pendingItems) {
      for (const ref of pending.groupRefs) {
        referenced.add(ref.target);
      }
    }

    const bySignature = new Map<string, ResolvedGroup>();

    for (const node of this.groupNodes) {
      if (
        node.key === undefined ||
        this.groupNodesByKey.get(node.key) !== node
      ) {
        continue;
      }

      if (!referenced.has(node.key)) {
        this.sink.add('MODIFIER_GROUP_UNUSED', node.path, { group: node.name });
        continue;
      }

      const signature = groupSignature(node);
      let resolved = bySignature.get(signature);

      if (!resolved) {
        resolved = this.reuseOrCreateGroup(node, signature);
        bySignature.set(signature, resolved);
      }

      this.resolvedGroups.set(node.key, resolved);
    }

    if (this.optionImages > 0) {
      this.sink.add('OPTION_IMAGE_SKIPPED', 'modifierGroups', {
        count: this.optionImages,
      });
    }
  }

  private reuseOrCreateGroup(
    node: GroupNode,
    signature: string,
  ): ResolvedGroup {
    const existingId = this.existingSignatures.get(signature);

    if (existingId) {
      this.reusedGroupIds.add(existingId);

      return { id: existingId, name: node.name };
    }

    this.groupsCreated += 1;

    if (this.existingByName.has(normalizeKey(node.name))) {
      this.sink.add('MODIFIER_GROUP_SIMILAR_EXISTS', node.path, {
        group: node.name,
      });
    }

    return { id: this.planGroup(node, 1, null, 0), name: node.name };
  }

  private planGroup(
    node: GroupNode,
    level: number,
    parentOptionId: string | null,
    sortOrder: number,
  ): string {
    const id = randomUUID();

    this.plannedGroups.push({
      id,
      level,
      parentOptionId,
      name: node.name,
      selectionType: node.selectionType,
      minSelect: node.minSelect,
      maxSelect:
        node.selectionType === ModifierSelectionType.ONE ? 1 : node.maxSelect,
      isRequired: node.isRequired,
      sortOrder,
    });
    this.planModifierTranslations('MODIFIER_GROUP', id, node.translations);

    node.options.forEach((option, optionIndex) => {
      const optionId = randomUUID();

      this.optionsCreated += 1;
      this.plannedOptions.push({
        id: optionId,
        level,
        modifierGroupId: id,
        name: option.name,
        priceDelta: option.priceDelta,
        isAvailable: option.isAvailable,
        sortOrder: optionIndex,
      });
      this.planModifierTranslations(
        'MODIFIER_OPTION',
        optionId,
        option.translations,
      );

      option.childGroups.forEach((child, childIndex) => {
        this.planGroup(child, level + 1, optionId, childIndex);
      });
    });

    return id;
  }

  private planModifierTranslations(
    entityType: 'MODIFIER_GROUP' | 'MODIFIER_OPTION',
    entityId: string,
    translations: ReadTranslation[],
  ): void {
    for (const translation of translations) {
      this.translations.push({
        entityType,
        entityId,
        locale: translation.locale,
        fieldName: 'name',
        translatedValue: translation.name,
      });
    }
  }

  private finalizeItems(): void {
    for (const pending of this.pendingItems) {
      const linked = new Set<string>();

      for (const ref of pending.groupRefs) {
        const resolved: ResolvedGroup | undefined = this.csv
          ? { id: ref.target, name: this.groupName(ref.target) }
          : this.resolvedGroups.get(ref.target);

        if (!resolved) {
          continue;
        }

        if (linked.has(resolved.id)) {
          this.sink.add('ITEM_GROUP_DUPLICATE', ref.path, {
            group: resolved.name.slice(0, MAX_ECHO),
          });
          continue;
        }

        linked.add(resolved.id);
        pending.item.groupLinks.push({
          modifierGroupId: resolved.id,
          sortOrder: pending.item.groupLinks.length,
        });
      }
    }
  }

  private groupName(id: string): string {
    return (
      this.input.context.rootGroups.find((group) => group.id === id)?.name ?? ''
    );
  }

  private finish(): PlanMenuImportResult {
    const valid = this.sink.totalErrors === 0;
    const report: ImportReport = {
      valid,
      format: this.input.source.format,
      menuName: this.menuName,
      summary: {
        categories: this.categories.length,
        items: this.pendingItems.length,
        modifierGroupsCreated: this.groupsCreated,
        modifierGroupsReused: this.reusedGroupIds.size,
        optionsCreated: this.optionsCreated,
        translations: this.translations.length,
        imagesKept: this.imagesKept,
        imagesDropped: this.imagesDropped,
        itemsWithoutStation: this.itemsWithoutStation,
        stations: [...this.stationEntries.values()].map((entry) => ({
          name: entry.name,
          resolution: entry.resolution,
          targetStationId: entry.targetStationId,
          itemCount: entry.itemCount,
        })),
      },
      errors: this.sink.errors,
      warnings: this.sink.warnings,
      totalErrors: this.sink.totalErrors,
      totalWarnings: this.sink.totalWarnings,
      truncated: this.sink.truncated,
    };

    if (!valid) {
      return { report, plan: null };
    }

    return {
      report,
      plan: {
        menu: {
          id: randomUUID(),
          name: this.menuName,
          defaultLanguage: this.defaultLanguage,
        },
        stationsToCreate: this.stationsToCreate,
        groups: this.plannedGroups,
        options: this.plannedOptions,
        categories: this.categories,
        items: this.pendingItems.map((pending) => pending.item),
        translations: this.translations,
        groupsCreated: this.groupsCreated,
        groupsReused: this.reusedGroupIds.size,
        imagesDropped: this.imagesDropped,
      },
    };
  }
}

export function planMenuImport(
  input: PlanMenuImportInput,
): PlanMenuImportResult {
  return new Planner(input).run();
}
