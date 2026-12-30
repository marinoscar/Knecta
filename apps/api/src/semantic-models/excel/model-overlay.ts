/**
 * Lays an edited workbook over the stored semantic model (XL.5, #1262;
 * `docs/specs/EXCEL-WORKBOOKS.md` sections 3 to 5). Pure: no database, no
 * logging, and the given document is never changed.
 *
 * The workbook shows only part of an element, so only the cells that differ
 * from what `modelRows` writes for the stored element are changes; everything
 * else of the stored element stays.
 *
 * Elements are followed by their position in the document: a rename keeps the
 * position, so the rows of `modelRows` before and after the renames line up.
 */
import { runToEnd, runYielding, type Steps } from '../../common/utils/yield-to-event-loop';
import { CUT_MARK, readCellText, textForCell } from '../../common/excel/cell-text';
import { splitList } from '../../common/excel/cell-list';
import type { RowChange, RowProblem } from '../../common/excel/row-types';
import type { CellText, ReadWorkbook, SheetRow } from '../../common/excel/workbook.types';
import { nameSuggester } from '../../common/utils/closest-name';
import { datasetLabel, setKnectaValues } from '../agent/osi/knecta-extensions';
import { NUMBER_FORMAT_VALUE, type StoredNumberFormat } from '../agent/osi/number-format-value';
import { MAX_DOMAIN_DESCRIPTION, MAX_DOMAIN_NAME, readDomains, writeDomains, type DomainEntry } from '../domains/domain-document';
import { ElementKind, definitionOf, elementId, extractElements, metricKey, metricLabel } from '../elements/element-document';
import { queryCheckOutdated } from '../elements/candidate-fragment';
import { planElementReplace, type ElementReplacePlan, type ReferenceRename } from '../elements/element-replace';
import { SOURCE_KEYS_VALUE, SOURCE_KEY_VALUE, SOURCE_KIND_VALUE, isQueryDataset } from '../sources/dataset-source';
import { MODEL_SHEET_KEYS, modelRows, modelSheetSpecs, type ModelRows, type ModelSheetKey, type SourceInfo } from './model-workbook';
import { NUMBER_FORMAT_EXAMPLE, cellToFormat, formatToCell } from './number-format-cell';

export type ModelChangeKind = ElementKind | 'domain';

export type ModelRowProblemCode =
  | 'NAME_MISSING'
  | 'NAME_DUPLICATE'
  | 'NAME_TOO_LONG'
  | 'CELL_REQUIRED'
  | 'CELL_WAS_CUT'
  | 'UNKNOWN_DATASET'
  | 'UNKNOWN_DOMAIN'
  | 'UNKNOWN_SOURCE_KEY'
  | 'COLUMN_COUNT_DIFFERS'
  | 'VALUE_NOT_ALLOWED'
  | 'COLUMNS_MISSING'
  | 'SHEET_EMPTY'
  // Warnings
  | 'OTHER_DIALECTS_REMOVED'
  | 'FORMULA_NEEDS_EDIT';

export interface ModelOverlayInput {
  stored: unknown;
  /** The row id of each element in the model, by `elementId(kind, key)`. */
  ids: ReadonlyMap<string, string>;
  sources: SourceInfo[];
  databaseType: string | null;
  workbook: ReadWorkbook;
  mode: 'merge' | 'replace';
  /** The SQL engine of the formulas over one dataset; `databaseType` when it gives none. */
  engineOf?: (dataset: unknown) => string | null;
}

export interface ElementRename {
  kind: ElementKind;
  elementId: string;
  from: string;
  to: string;
}

export interface ModelOverlayResult {
  document: Record<string, unknown>;
  /** Every element row whose key changes, those that follow a renamed dataset too. */
  renames: ElementRename[];
  changes: RowChange<ModelChangeKind>[];
  problems: RowProblem<ModelRowProblemCode>[];
  /** By `elementId(kind, key)` of the new document, and `domain:<name>`: the row that stands for it. */
  origin: Map<string, { sheet: string; row: number }>;
  /** The stored document with the renames of this file and none of its other edits. */
  previous: Record<string, unknown>;
  /** Each rename of a dataset or a field, in the order made, for the fragments kept outside the document. */
  proposalRenames: ReferenceRename[];
  /**
   * What an edit of this file makes stale, as the replace of one element would:
   * by key after the import. `evidence` says why.
   */
  stale: { kind: ElementKind; key: string; evidence: string }[];
}

/** Names that hold the place of an element while two names are swapped. */
const TEMPORARY = 'knecta_tmp_';

/** The width of `semantic_model_elements.key`. */
const MAX_KEY = 500;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const named = (list: unknown): Obj[] => (Array.isArray(list) ? list.filter((e) => isObj(e) && typeof e.name === 'string' && e.name !== '') : []);
const lc = (s: string) => s.trim().toLowerCase();
const asRead = (value: CellText | undefined): CellText => readCellText(textForCell(value ?? ''));
const sameList = (a: CellText, b: CellText) => JSON.stringify(splitList(a)) === JSON.stringify(splitList(b));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const SPECS = modelSheetSpecs();

/** The items under each key, in their order. */
function grouped<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(keyOf(item));
    if (list) list.push(item);
    else out.set(keyOf(item), [item]);
  }
  return out;
}

/** The first item of each key. */
function firstBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T> {
  const out = new Map<string, T>();
  for (const item of items) if (!out.has(keyOf(item))) out.set(keyOf(item), item);
  return out;
}
const sheetName = (sheet: ModelSheetKey) => SPECS[sheet].name;
const header = (sheet: ModelSheetKey, key: string) => SPECS[sheet].columns.find((c) => c.key === key)!.header;
const LIST_KEYS = new Set(['synonyms', 'examples', 'primaryKey', 'fromColumns', 'toColumns']);

const SHEET_OF: Record<ModelChangeKind, ModelSheetKey> = {
  dataset: 'datasets',
  field: 'fields',
  relationship: 'relationships',
  metric: 'metrics',
  domain: 'domains',
};
const NAME_CELL: Record<ModelSheetKey, string> = { datasets: 'name', fields: 'field', relationships: 'name', metrics: 'name', domains: 'name' };

type Row = SheetRow & { row: number };

/** A stored element or a new one, and the row that stands for it. */
interface Item {
  kind: ElementKind;
  /** Position among the stored elements of its kind, as `modelRows` lists them; -1 for a new one. */
  at: number;
  /** The stored name; for a new element, the name of its row. */
  oldName: string;
  name: string;
  row?: Row;
  /** A field's dataset. */
  parent?: Item;
  removed?: boolean;
  /** The row cannot be applied: its name or its dataset has a problem. */
  refused?: boolean;
}

const isNew = (item: Item) => item.at < 0;

export function overlayModel(input: ModelOverlayInput): ModelOverlayResult {
  return runToEnd(overlaySteps(input));
}

/** `overlayModel` for the API's thread: other work runs between its steps (#1279). */
export function overlayModelYielding(input: ModelOverlayInput): Promise<ModelOverlayResult> {
  return runYielding(overlaySteps(input));
}

function* overlaySteps(input: ModelOverlayInput): Steps<ModelOverlayResult> {
  const { stored, ids, sources, databaseType, workbook, mode } = input;
  const replace = mode === 'replace';
  const problems: ModelOverlayResult['problems'] = [];
  const changes: ModelOverlayResult['changes'] = [];
  const origin: ModelOverlayResult['origin'] = new Map();

  const problem = (
    code: ModelRowProblemCode,
    sheet: ModelSheetKey,
    row: number | null,
    column: string | null,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => problems.push({ severity, code, sheet: sheetName(sheet), row, column: column && header(sheet, column), message });

  // ─── The sheets ────────────────────────────────────────────────────────────

  const present = new Set<ModelSheetKey>();
  const rowsOf = {} as Record<ModelSheetKey, Row[]>;
  for (const key of MODEL_SHEET_KEYS) {
    const sheet = workbook.sheets[key];
    rowsOf[key] = [];
    if (!sheet) continue;
    if (sheet.missingColumns.length > 0) {
      problems.push({
        severity: 'error',
        code: 'COLUMNS_MISSING',
        sheet: sheetName(key),
        row: null,
        column: sheet.missingColumns[0],
        message: `The sheet has no ${sheet.missingColumns.join(', ')} column.`,
      });
      continue;
    }
    present.add(key);
    rowsOf[key] = sheet.rows;
  }
  const emptied = replace && present.has('datasets') && rowsOf.datasets.length === 0;
  if (emptied) problem('SHEET_EMPTY', 'datasets', null, null, 'The Datasets sheet has no rows. A model cannot be emptied from a workbook.');

  /** The cell as the reader gives it; undefined when the column is not in the file. */
  const cell = (row: Row, key: string): CellText | undefined => (key in row.cells ? asRead(row.cells[key]) : undefined);

  // ─── The stored elements ───────────────────────────────────────────────────

  const def = definitionOf(stored) ?? {};
  const before = modelRows(stored, ids, sources);
  const item = (kind: ElementKind, at: number, name: string, parent?: Item): Item => ({ kind, at, oldName: name, name, parent });

  const datasets: Item[] = [];
  const fields: Item[] = [];
  for (const ds of named(def.datasets)) {
    const dataset = item('dataset', datasets.length, ds.name);
    datasets.push(dataset);
    for (const f of named(ds.fields)) fields.push(item('field', fields.length, f.name, dataset));
  }
  const relationships = named(def.relationships).map((r, at) => item('relationship', at, r.name));
  const metrics = named(def.metrics).map((m, at) => item('metric', at, m.name));

  // ─── 1. Match ──────────────────────────────────────────────────────────────

  /**
   * Give each row its stored element: by Knecta ID, else by name (exact, then
   * ignoring letter case). `fits` keeps a field inside its dataset.
   */
  function* match(items: Item[], sheet: ModelSheetKey, rows: Row[], fits: (i: Item, row: Row) => boolean, idOf: (i: Item) => string | undefined) {
    const nameCell = NAME_CELL[sheet];
    const byId = new Map<string, Item>();
    for (const i of items) {
      const id = idOf(i);
      if (id !== undefined && !byId.has(id)) byId.set(id, i);
    }
    const claims = new Map<Item, Row[]>();
    for (const row of rows) {
      const found = row.id === null ? undefined : byId.get(row.id);
      if (!found || !fits(found, row)) continue;
      const claimed = claims.get(found);
      if (claimed) claimed.push(row);
      else claims.set(found, [row]);
    }
    const taken = new Set<Row>();
    // A copied row: the one with the stored name keeps the id
    for (const [found, claimed] of claims) {
      found.row = claimed.find((row) => cell(row, nameCell) === asRead(found.oldName)) ?? claimed[0];
      taken.add(found.row);
    }
    for (const fold of [(a: string) => a, (a: string) => a.toLowerCase()]) {
      const byName = grouped(items, (i) => fold(i.oldName.trim()));
      for (const row of rows) {
        const name = cell(row, nameCell)?.trim();
        if (taken.has(row) || !name) continue;
        const found = byName.get(fold(name))?.find((i) => !i.row && fits(i, row));
        yield;
        if (!found) continue;
        found.row = row;
        taken.add(row);
      }
    }
    return rows.filter((row) => !taken.has(row));
  }

  const idOfElement = (kind: ElementKind, key: string) => ids.get(elementId(kind, key));

  const newDatasetRows = yield* match(datasets, 'datasets', rowsOf.datasets, () => true, (i) => idOfElement('dataset', i.oldName));
  const addedDatasets = newDatasetRows.map((row): Item => {
    const name = cell(row, 'name')?.trim() ?? '';
    return { kind: 'dataset', at: -1, oldName: name, name, row };
  });
  const allDatasets = [...datasets, ...addedDatasets];

  for (const d of datasets) {
    d.removed = replace && present.has('datasets') && !emptied && !d.row;
  }

  // ─── Names of datasets and fields ──────────────────────────────────────────

  /** The rename a row asks for: its name, when it is not the stored one. */
  function wantedName(i: Item, sheet: ModelSheetKey): string | null {
    const column = NAME_CELL[sheet];
    const value = i.row && cell(i.row, column);
    if (value === undefined || value === asRead(i.oldName)) return null;
    if (value === null || value.trim() === '') {
      problem('NAME_MISSING', sheet, i.row!.row, column, 'This cell is empty. Write a name.');
      return null;
    }
    if (value.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', sheet, i.row!.row, column, 'This text was too long for a cell. Edit it in Knecta.');
      return null;
    }
    return value.trim() === i.oldName.trim() ? null : value.trim();
  }

  /** Apply the wanted names, and refuse a new or renamed row whose name another element of the same scope has. */
  function nameItems(items: Item[], sheet: ModelSheetKey, scope: (i: Item) => unknown) {
    const column = NAME_CELL[sheet];
    for (const i of items) {
      if (isNew(i)) {
        if (i.name === '') {
          problem('NAME_MISSING', sheet, i.row!.row, column, 'This cell is empty. Write a name.');
          i.refused = true;
        }
      } else i.name = wantedName(i, sheet) ?? i.oldName;
    }
    const changed = (i: Item) => isNew(i) || i.name !== i.oldName;
    const scopes = new Map<unknown, Map<string, Item[]>>();
    for (const i of items.filter((x) => !x.removed && !x.refused)) {
      const names = scopes.get(scope(i)) ?? new Map<string, Item[]>();
      scopes.set(scope(i), names);
      const same = names.get(lc(i.name));
      if (same) same.push(i);
      else names.set(lc(i.name), [i]);
    }
    for (const names of scopes.values()) {
      for (const same of names.values()) {
        if (same.length < 2) continue;
        const kept = same.find((i) => !changed(i)) ?? same[0];
        for (const i of same.filter((x) => x !== kept && changed(x))) {
          problem('NAME_DUPLICATE', sheet, i.row!.row, column, `“${i.name}” is used twice.`);
          if (isNew(i)) i.refused = true;
          else i.name = i.oldName;
        }
      }
    }
    for (const i of items) {
      if (i.removed || i.refused || !changed(i)) continue;
      if ((i.parent ? `${i.parent.name}.${i.name}` : i.name).length > MAX_KEY) {
        problem('NAME_TOO_LONG', sheet, i.row!.row, column, `This name is too long: at most ${MAX_KEY} characters with the name of its dataset.`);
        if (isNew(i)) i.refused = true;
        else i.name = i.oldName;
      }
    }
  }

  nameItems(allDatasets, 'datasets', () => 'all');
  const liveDatasets = allDatasets.filter((d) => !d.removed && !d.refused);

  const added = liveDatasets.filter(isNew);
  const renamed = liveDatasets.filter((d) => !isNew(d) && d.name !== d.oldName);
  const addedByName = firstBy(added, (d) => d.name);
  const renamedByOldName = firstBy(renamed, (d) => d.oldName);
  const renamedByOldLc = firstBy(renamed, (d) => lc(d.oldName));
  const liveByName = firstBy(liveDatasets, (d) => d.name);
  const liveByLc = firstBy(liveDatasets, (d) => lc(d.name));
  /**
   * The dataset a cell names. The old name of a dataset renamed in this file
   * means its new name, unless a new row took that name.
   */
  function datasetNamed(value: string): Item | undefined {
    const name = value.trim();
    return (
      addedByName.get(name) ??
      renamedByOldName.get(name) ??
      liveByName.get(name) ??
      liveByLc.get(lc(name)) ??
      renamedByOldLc.get(lc(name))
    );
  }

  // Fields: matched inside the dataset their row names
  const fieldDataset = new Map<Row, Item | undefined>(
    rowsOf.fields.map((row) => {
      const value = cell(row, 'dataset');
      return [row, value ? datasetNamed(value) : undefined];
    }),
  );
  /** The row names the field's own dataset, by its old or its new name. */
  const inOwnDataset = (i: Item, row: Row) => {
    const value = cell(row, 'dataset')?.trim();
    // An emptied cell is a problem of the field, not a new field
    if (!value) return row.id !== null;
    return value === i.parent!.oldName.trim() || value === i.parent!.name || fieldDataset.get(row) === i.parent;
  };
  const newFieldRows = yield* match(fields, 'fields', rowsOf.fields, inOwnDataset, (i) => idOfElement('field', `${i.parent!.oldName}.${i.oldName}`));
  const addedFields = newFieldRows.map((row): Item => {
    const name = cell(row, 'field')?.trim() ?? '';
    return { kind: 'field', at: -1, oldName: name, name, row, parent: fieldDataset.get(row) };
  });
  const allFields = [...fields, ...addedFields];
  const suggest = nameSuggester();
  const unknownDataset = (sheet: ModelSheetKey, row: number, column: string, value: string) => {
    const close = suggest('datasets', value, () => liveDatasets.map((d) => d.name));
    problem('UNKNOWN_DATASET', sheet, row, column, `“${value}” is not on the Datasets sheet.${close ? ` Did you mean “${close}”?` : ''}`);
  };
  for (const f of allFields) {
    f.removed = f.parent?.removed || (replace && present.has('fields') && !f.row);
    if (!f.row) continue;
    const value = cell(f.row, 'dataset');
    if (value === null) {
      problem('CELL_REQUIRED', 'fields', f.row.row, 'dataset', 'This cell is empty. Write the name of a dataset.');
      f.refused = isNew(f);
    } else if (value !== undefined && (!f.parent || f.parent.removed || f.parent.refused)) {
      unknownDataset('fields', f.row.row, 'dataset', value);
      f.refused = true;
    }
  }
  nameItems(allFields.filter((f) => !(isNew(f) && f.refused)), 'fields', (f) => f.parent);

  const newRelationshipRows = yield* match(relationships, 'relationships', rowsOf.relationships, () => true, (i) => idOfElement('relationship', i.oldName));
  const newMetricRows = yield* match(metrics, 'metrics', rowsOf.metrics, () => true, (i) => idOfElement('metric', i.oldName));
  const newItems = (kind: ElementKind, rows: Row[]) =>
    rows.map((row): Item => {
      const name = cell(row, 'name')?.trim() ?? '';
      return { kind, at: -1, oldName: name, name, row };
    });
  const allRelationships = [...relationships, ...newItems('relationship', newRelationshipRows)];
  const allMetrics = [...metrics, ...newItems('metric', newMetricRows)];
  for (const r of allRelationships) r.removed = replace && present.has('relationships') && !r.row;
  for (const m of allMetrics) m.removed = replace && present.has('metrics') && !m.row;
  nameItems(allRelationships, 'relationships', () => 'all');
  nameItems(allMetrics, 'metrics', () => 'all');

  // ─── Changed cells ─────────────────────────────────────────────────────────

  /**
   * The new text of a cell, or undefined when it is no change: not in the
   * file, the same as exported, or the same as the renames already left it.
   */
  function changedCell(sheet: ModelSheetKey, row: Row, key: string, ...stored: CellText[]): CellText | undefined {
    const value = cell(row, key);
    if (value === undefined) return undefined;
    const same = (other: CellText) => value === asRead(other) || (LIST_KEYS.has(key) && sameList(value, asRead(other)));
    if (stored.some(same)) return undefined;
    if (value?.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', sheet, row.row, key, 'This text was too long for a cell. Edit it in Knecta.');
      return undefined;
    }
    return value;
  }

  const emptyRequired = (sheet: ModelSheetKey, row: Row, key: string) =>
    problem('CELL_REQUIRED', sheet, row.row, key, 'This cell is empty. Write a value.');

  /** A required cell: its new text, undefined when unchanged, or a problem when it was emptied. */
  function changedRequired(sheet: ModelSheetKey, row: Row, key: string, ...stored: CellText[]): string | undefined {
    const value = changedCell(sheet, row, key, ...stored);
    if (value === null) emptyRequired(sheet, row, key);
    return value ?? undefined;
  }

  /** A required cell of a new row; null with a problem when it is empty. */
  function newRequired(sheet: ModelSheetKey, row: Row, key: string): string | null {
    const value = cell(row, key) ?? null;
    if (value === null) emptyRequired(sheet, row, key);
    else if (value.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', sheet, row.row, key, 'This text was too long for a cell. Edit it in Knecta.');
      return null;
    }
    return value;
  }

  /** The format a cell states, null for an empty one; undefined with a problem when it states none that can be stored. */
  function numberFormatNamed(value: CellText | undefined, sheet: ModelSheetKey, row: Row): StoredNumberFormat | null | undefined {
    const found = cellToFormat(value);
    if ('format' in found) return found.format;
    const message = `Number format: ${found.reason}. Write for example “${NUMBER_FORMAT_EXAMPLE}”.`;
    problem('VALUE_NOT_ALLOWED', sheet, row.row, 'numberFormat', message);
    return undefined;
  }

  function setNumberFormat(element: Obj, format: StoredNumberFormat | null) {
    setKnectaValues(element, { [NUMBER_FORMAT_VALUE]: format ?? undefined });
  }

  /** The format of a stored field or metric, when its cell states another one. */
  function changeNumberFormat(i: Item, element: Obj, sheet: ModelSheetKey, old: CellText, now: CellText) {
    const value = changedCell(sheet, i.row!, 'numberFormat', old, now);
    if (value === undefined) return;
    const format = numberFormatNamed(value, sheet, i.row!);
    // The same format written another way is no change
    if (format === undefined || asRead(formatToCell(format)) === asRead(now)) return;
    setNumberFormat(element, format);
    mark(i, sheet, 'numberFormat');
  }

  // A changed formula and a new metric are written before the renames, so that they follow them too
  let document = clone(isObj(stored) ? stored : {}) as Obj;
  const changedColumns = new Map<Item, string[]>();
  const mark = (i: Item, sheet: ModelSheetKey, key: string) =>
    changedColumns.set(i, [...(changedColumns.get(i) ?? []), header(sheet, key)]);

  const definition = () => {
    if (!Array.isArray(document.semantic_model) || !isObj(document.semantic_model[0])) {
      document.version ??= '0.1.1';
      document.semantic_model = [{ name: 'model' }];
    }
    return document.semantic_model[0] as Obj;
  };

  const newObjects = new Map<Item, Obj>();
  for (const m of allMetrics) {
    if (!m.row || m.removed || m.refused) continue;
    if (!isNew(m)) {
      const formula = changedRequired('metrics', m.row, 'formula', before.metrics[m.at].cells.formula);
      if (formula === undefined) continue;
      setExpression(named(definition().metrics)[m.at], formula, 'metrics', m.row, 'formula');
      mark(m, 'metrics', 'formula');
      continue;
    }
    const formula = newRequired('metrics', m.row, 'formula');
    if (formula === null) {
      m.refused = true;
      continue;
    }
    const metric: Obj = { name: m.name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: formula }] } };
    applyTexts(metric, m.row, 'metrics', (key) => cell(m.row!, key) ?? undefined);
    const format = numberFormatNamed(cell(m.row, 'numberFormat'), 'metrics', m.row);
    if (format) setNumberFormat(metric, format);
    (definition().metrics ??= []).push(metric);
    newObjects.set(m, metric);
  }

  function setExpression(element: Obj, text: string, sheet: ModelSheetKey, row: Row, column: string) {
    const dialects: Obj[] = Array.isArray(element.expression?.dialects) ? element.expression.dialects.filter(isObj) : [];
    const shown = dialects.find((d) => d.dialect === 'ANSI_SQL') ?? dialects[0];
    if (dialects.length > 1) {
      const message = `The expressions in other SQL dialects (${dialects.length - 1}) are removed.`;
      problem('OTHER_DIALECTS_REMOVED', sheet, row.row, column, message, 'warning');
    }
    element.expression = { ...element.expression, dialects: [{ ...(shown ?? { dialect: 'ANSI_SQL' }), expression: text }] };
  }

  /** Label, description, synonyms, examples and instructions: the values every kind sets the same way. */
  function applyTexts(element: Obj, row: Row, sheet: ModelSheetKey, value: (key: string) => CellText | undefined) {
    for (const { key } of SPECS[sheet].columns) {
      if (!['label', 'description', 'synonyms', 'examples', 'instructions'].includes(key)) continue;
      const next = value(key);
      if (next === undefined) continue;
      if (key === 'description') setOrDelete(element, key, next ?? undefined);
      else if (key === 'label' && sheet === 'fields') setOrDelete(element, key, next ?? undefined);
      else if (key === 'label') setKnecta(element, key, next ?? undefined);
      else if (key === 'instructions') setContext(element, key, next ?? undefined);
      else {
        const list = splitList(next);
        setContext(element, key, list.length > 0 ? list : undefined);
      }
    }
  }

  // ─── 2. Renames ────────────────────────────────────────────────────────────

  const proposalRenames: ReferenceRename[] = [];

  /** Where the stored elements are. A rename keeps every place, so this holds for the whole step. */
  const places = () => {
    const raw = definition().datasets as unknown[];
    const rawPlaces = new Map(raw.map((d, index) => [d, index]));
    const datasetPlaces: number[] = [];
    const fieldPlaces: [number, number][] = [];
    for (const d of named(raw)) {
      const index = rawPlaces.get(d)!;
      datasetPlaces.push(index);
      const own = new Map((Array.isArray(d.fields) ? (d.fields as unknown[]) : []).map((f, i) => [f, i]));
      for (const f of named(d.fields)) fieldPlaces.push([index, own.get(f)!]);
    }
    return { datasetPlaces, fieldPlaces };
  };
  let where = { datasetPlaces: [] as number[], fieldPlaces: [] as [number, number][] };
  const datasetAt = (at: number): Obj => (definition().datasets as Obj[])[where.datasetPlaces[at]];
  const fieldAt = (at: number): { dataset: Obj; field: Obj } => {
    const [d, f] = where.fieldPlaces[at];
    const dataset = (definition().datasets as Obj[])[d];
    return { dataset, field: (dataset.fields as Obj[])[f] };
  };

  const renamedDatasets = datasets.filter((d) => !d.removed && d.name !== d.oldName);
  const renamedFields = fields.filter((f) => !f.removed && f.name !== f.oldName);
  const temporary = new Map<Item, string>();
  let temporaries = 0;
  const temporaryName = () => `${TEMPORARY}${++temporaries}`;

  // A removed element gives its name up first, when a rename takes it
  const takenBy = (renamedItems: Item[]) => {
    const names = new Map<Item | undefined, Set<string>>();
    for (const r of renamedItems) {
      const own = names.get(r.parent) ?? new Set<string>();
      names.set(r.parent, own.add(lc(r.name)));
    }
    return (i: Item) => names.get(i.parent)?.has(lc(i.oldName)) ?? false;
  };

  const followers = new Map<Item, { relationships: Set<string>; metrics: Set<string> }>();
  const needsEdit = new Set<string>();

  function rename(i: Item, to: string) {
    const held = i.kind === 'dataset' ? null : fieldAt(i.at);
    const current = held ? held.field : datasetAt(i.at);
    const dataset = held ? held.dataset : current;
    const key = held ? `${dataset.name}.${current.name}` : current.name;
    const engine = input.engineOf?.(dataset) ?? databaseType;
    const plan: ElementReplacePlan = planElementReplace(document, i.kind, key, { ...current, name: to }, engine, 'in_place');
    document = plan.document;
    if (plan.rename) proposalRenames.push(plan.rename);
    const found = followers.get(i) ?? { relationships: new Set<string>(), metrics: new Set<string>() };
    followers.set(i, found);
    for (const d of plan.dependents) {
      if (d.needsEdit) needsEdit.add(d.key);
      else if (d.change !== 'none' && d.kind === 'relationship') found.relationships.add(d.key);
      else if (d.change !== 'none' && d.kind === 'metric') found.metrics.add(d.key);
    }
  }

  function* applyRenames(): Steps<void> {
    // Only a rename needs them; a document without elements is left as it is
    if (renamedDatasets.length + renamedFields.length > 0) where = places();
    const datasetTaken = takenBy(renamedDatasets);
    const fieldTaken = takenBy(renamedFields);
    const aside: Obj[] = [
      ...datasets.filter((d) => d.removed && datasetTaken(d)).map((d) => datasetAt(d.at)),
      ...fields.filter((f) => f.removed && fieldTaken(f)).map((f) => fieldAt(f.at).field),
    ];
    for (const element of aside) element.name = temporaryName();
    temporary.clear();
    // Datasets first, then fields; names that are swapped or chained go through a temporary one
    for (const group of [renamedDatasets, renamedFields]) {
      const oldNames = new Map<Item | undefined, Map<string, Item[]>>();
      for (const o of group) {
        const own = oldNames.get(o.parent) ?? new Map<string, Item[]>();
        oldNames.set(o.parent, own);
        const holders = own.get(lc(o.oldName));
        if (holders) holders.push(o);
        else own.set(lc(o.oldName), [o]);
      }
      for (const i of group) {
        const holders = oldNames.get(i.parent)?.get(lc(i.name));
        if (holders && (holders.length > 1 || holders[0] !== i)) temporary.set(i, temporaryName());
      }
      for (const i of group) {
        rename(i, temporary.get(i) ?? i.name);
        yield;
      }
      for (const i of group) {
        if (!temporary.has(i)) continue;
        rename(i, i.name);
        yield;
      }
    }
  }

  // The renames alone, on the stored document: what an edit is compared with when rows are synced
  const edited = document;
  document = clone(isObj(stored) ? stored : {}) as Obj;
  yield* applyRenames();
  const previous = document;
  const root = definitionOf(previous);
  const kept = (list: unknown) => (Array.isArray(list) ? list.filter((e: Obj) => !String(e?.name).startsWith(TEMPORARY)) : list);
  if (root) {
    for (const d of named(root.datasets)) if (d.fields !== undefined) d.fields = kept(d.fields) as unknown[];
    if (root.datasets !== undefined) (root as Obj).datasets = kept(root.datasets);
  }
  document = edited;
  proposalRenames.length = 0;
  followers.clear();
  needsEdit.clear();
  yield* applyRenames();

  for (const m of allMetrics) {
    // Left naming the old name, and not written by this file
    if (isNew(m) || m.removed || changedColumns.has(m) || !needsEdit.has(m.oldName)) continue;
    const message = `The formula of “${m.name}” may still use an old name. Check it.`;
    problem('FORMULA_NEEDS_EDIT', 'metrics', m.row?.row ?? null, 'formula', message, 'warning');
  }

  // ─── 3 and 4. Compare and set ──────────────────────────────────────────────

  const after: ModelRows = modelRows(document, ids, sources);
  // Taken before anything is added or removed, while positions still hold
  const datasetObjects = named(definition().datasets);
  const fieldObjects = datasetObjects.flatMap((d) => named(d.fields));
  const relationshipObjects = named(definition().relationships);
  const metricObjects = named(definition().metrics);
  const objectOf = (i: Item): Obj =>
    newObjects.get(i) ??
    { dataset: datasetObjects, field: fieldObjects, relationship: relationshipObjects, metric: metricObjects }[i.kind][i.at];
  for (const d of addedDatasets) if (!d.refused) newObjects.set(d, { name: d.name });

  // Nothing in the document names a relationship or a metric: only the element changes
  for (const i of [...relationships, ...metrics]) if (!i.removed) objectOf(i).name = i.name;

  /** Old field names (lower case) to new ones, of one dataset. */
  const renamesOf = new Map<Item | undefined, Map<string, string>>();
  for (const f of renamedFields) {
    const own = renamesOf.get(f.parent) ?? new Map<string, string>();
    renamesOf.set(f.parent, own.set(lc(f.oldName), f.name));
  }
  const fieldRenames = (dataset: Item | undefined) => renamesOf.get(dataset) ?? new Map<string, string>();
  const columnsIn = (dataset: Item | undefined, value: CellText) => {
    const renames = fieldRenames(dataset);
    return splitList(value).map((c) => renames.get(lc(c)) ?? c);
  };

  // Domains: their old name is their id
  const state = readDomains(document);
  const domainsByName = firstBy(state.domains, (d) => lc(d.name));
  const domainByName = (name: string) => domainsByName.get(lc(name));
  const domainRows = new Map<DomainEntry, Row>();
  const newDomainRows: Row[] = [];
  for (const row of rowsOf.domains) {
    const found = row.id === null ? undefined : domainByName(row.id);
    if (found && (!domainRows.has(found) || cell(row, 'name') === asRead(found.name))) {
      const other = domainRows.get(found);
      if (other) newDomainRows.push(other);
      domainRows.set(found, row);
    } else newDomainRows.push(row);
  }
  const unmatched: Row[] = [];
  for (const row of newDomainRows) {
    const name = cell(row, 'name');
    const found = name ? domainByName(name) : undefined;
    if (found && !domainRows.has(found)) domainRows.set(found, row);
    else unmatched.push(row);
  }

  const domains: DomainEntry[] = [];
  /** Old domain name (lower case) to the new one; null when the domain is removed. */
  const domainNow = new Map<string, string | null>();
  const domainNames = new Set<string>();
  let domainsChanged = false;

  /** The name of a new or renamed domain; null with a problem when it cannot be used. */
  function domainName(row: Row): string | null {
    const value = cell(row, 'name')?.trim();
    if (!value) problem('NAME_MISSING', 'domains', row.row, 'name', 'This cell is empty. Write a name.');
    else if (value.length > MAX_DOMAIN_NAME) problem('NAME_TOO_LONG', 'domains', row.row, 'name', `A domain name has at most ${MAX_DOMAIN_NAME} characters.`);
    else if (domainNames.has(lc(value))) problem('NAME_DUPLICATE', 'domains', row.row, 'name', `“${value}” is used twice.`);
    else return value;
    return null;
  }
  function domainDescription(row: Row, description: string | null): string | null {
    if ((description?.length ?? 0) <= MAX_DOMAIN_DESCRIPTION) return description ?? '';
    problem('VALUE_NOT_ALLOWED', 'domains', row.row, 'description', `A domain description has at most ${MAX_DOMAIN_DESCRIPTION} characters.`);
    return null;
  }

  const domainRemoved = (d: DomainEntry) => replace && present.has('domains') && !domainRows.has(d);
  for (const d of state.domains) if (!domainRemoved(d)) domainNames.add(lc(d.name));

  for (const d of state.domains) {
    const row = domainRows.get(d);
    if (domainRemoved(d)) {
      domainNow.set(lc(d.name), null);
      domainsChanged = true;
      changes.push({ kind: 'domain', key: d.name, change: 'removed', fields: [], sheet: sheetName('domains'), row: null, title: d.name });
      continue;
    }
    const entry = { ...d };
    domains.push(entry);
    domainNow.set(lc(d.name), d.name);
    if (!row) continue;
    const fieldsChanged: string[] = [];
    const nameCell = cell(row, 'name');
    if (nameCell !== undefined && nameCell !== asRead(d.name) && nameCell?.trim() !== d.name) {
      domainNames.delete(lc(d.name));
      const name = domainName(row);
      domainNames.add(lc(name ?? d.name));
      if (name !== null) {
        entry.name = name;
        domainNow.set(lc(d.name), name);
        fieldsChanged.push(header('domains', 'name'));
      }
    }
    const description = changedCell('domains', row, 'description', d.description);
    const value = description === undefined ? null : domainDescription(row, description);
    if (value !== null) {
      entry.description = value;
      fieldsChanged.push(header('domains', 'description'));
    }
    origin.set(`domain:${entry.name}`, { sheet: sheetName('domains'), row: row.row });
    if (fieldsChanged.length === 0) continue;
    entry.status = 'edited';
    domainsChanged = true;
    const renamed = entry.name !== d.name;
    changes.push({
      kind: 'domain',
      key: entry.name,
      ...(renamed ? { previousKey: d.name, previousTitle: d.name } : {}),
      change: renamed ? 'renamed' : 'changed',
      fields: fieldsChanged,
      sheet: sheetName('domains'),
      row: row.row,
      title: entry.name,
    });
  }
  for (const row of unmatched) {
    const name = domainName(row);
    if (name === null) continue;
    domainNames.add(lc(name));
    const description = domainDescription(row, cell(row, 'description') ?? null);
    domains.push({ name, description: description ?? '', origin: 'user', status: 'edited' });
    domainsChanged = true;
    origin.set(`domain:${name}`, { sheet: sheetName('domains'), row: row.row });
    changes.push({ kind: 'domain', key: name, change: 'added', fields: [], sheet: sheetName('domains'), row: row.row, title: name });
  }

  let keptByName: Map<string, DomainEntry> | undefined;
  /** The domain a dataset cell names, old names meaning new ones; null with a problem when there is none. */
  function domainNamed(value: string, row: Row): string | null {
    const renamed = domainNow.get(lc(value));
    keptByName ??= firstBy(domains, (d) => lc(d.name));
    const found = renamed ?? keptByName.get(lc(value))?.name;
    if (found) return found;
    const close = suggest('domains', value, () => domains.map((d) => d.name));
    const message = `“${value}” is not on the Domains sheet.${close ? ` Did you mean “${close}”?` : ''}`;
    problem('UNKNOWN_DOMAIN', 'datasets', row.row, 'domain', message);
    return null;
  }

  const assignments: Record<string, { domain: string | null; reason?: string }> = {};

  /** The source key a cell names; null with a problem when the model has none of that name. */
  function sourceKeyNamed(value: string, row: Row): string | null {
    const found = sources.find((s) => s.key === value.trim()) ?? sources.find((s) => lc(s.key) === lc(value));
    if (found) return found.key;
    const close = suggest('sources', value, () => sources.map((s) => s.key));
    const message = `“${value}” is not a source of the model.${close ? ` Did you mean “${close}”?` : ''}`;
    problem('UNKNOWN_SOURCE_KEY', 'datasets', row.row, 'sourceKey', message);
    return null;
  }

  /** Which table or query a dataset reads, written the way its kind wants it. */
  function setSource(dataset: Obj, source: string | undefined, key: string | null | undefined) {
    if (source !== undefined) {
      const wasQuery = isQueryDataset(dataset, sources);
      dataset.source = source;
      if (wasQuery) setKnectaValues(dataset, { [SOURCE_KIND_VALUE]: undefined });
      const query = isQueryDataset(dataset, sources);
      if (query) setKnectaValues(dataset, { [SOURCE_KIND_VALUE]: 'query' });
      else if (wasQuery) setKnectaValues(dataset, { [SOURCE_KEYS_VALUE]: undefined });
    }
    if (key === undefined || sources.length < 2) return;
    if (isQueryDataset(dataset, sources)) {
      setKnectaValues(dataset, { [SOURCE_KEYS_VALUE]: key === null ? undefined : [key], [SOURCE_KEY_VALUE]: undefined });
    } else setKnectaValues(dataset, { [SOURCE_KEY_VALUE]: key ?? undefined });
  }

  for (const d of datasets) {
    if (d.removed) continue;
    const element = objectOf(d);
    const was = state.assignments[element.name];
    const domainNext = was?.domain ? (domainNow.get(lc(was.domain)) ?? null) : null;
    assignments[element.name] = { domain: domainNext, ...(was?.reason ? { reason: was.reason } : {}) };
    // Its domain is removed by this file
    if (was?.domain && domainNext === null) mark(d, 'datasets', 'domain');
    if (!d.row) continue;
    const row = d.row;
    const old = before.datasets[d.at].cells;
    const now = after.datasets[d.at].cells;
    const texts = new Map<string, CellText>();
    for (const key of ['label', 'description', 'synonyms', 'instructions']) {
      const value = changedCell('datasets', row, key, old[key], now[key]);
      if (value === undefined) continue;
      texts.set(key, value);
      mark(d, 'datasets', key);
    }
    applyTexts(element, row, 'datasets', (key) => texts.get(key));

    const primaryKey = changedCell('datasets', row, 'primaryKey', old.primaryKey, now.primaryKey);
    if (primaryKey !== undefined) {
      const columns = columnsIn(d, primaryKey);
      if (JSON.stringify(columns) !== JSON.stringify(splitList(now.primaryKey))) {
        setOrDelete(element, 'primary_key', columns.length > 0 ? columns : undefined);
        mark(d, 'datasets', 'primaryKey');
      }
    }

    const source = changedRequired('datasets', row, 'source', old.source, now.source);
    let sourceKey: string | null | undefined;
    const keyCell = changedCell('datasets', row, 'sourceKey', old.sourceKey ?? null, now.sourceKey ?? null);
    if (keyCell !== undefined) {
      if (keyCell === null) sourceKey = sources.length > 1 ? null : undefined;
      else {
        const found = sourceKeyNamed(keyCell, row);
        if (found !== null && sources.length > 1) sourceKey = found;
      }
    }
    setSource(element, source, sourceKey);
    if (sourceKey !== undefined) mark(d, 'datasets', 'sourceKey');
    if (source !== undefined) mark(d, 'datasets', 'source');

    const domain = changedCell('datasets', row, 'domain', old.domain, domainNext);
    if (domain === undefined) {
      // The cell still names a domain this file removes
      if (was?.domain && domainNext === null && cell(row, 'domain')) domainNamed(was.domain, row);
    } else {
      const found = domain === null ? null : domainNamed(domain, row);
      if (domain !== null && found === null) continue;
      if (found !== domainNext) {
        assignments[element.name] = { domain: found };
        mark(d, 'datasets', 'domain');
      }
    }
  }

  for (const d of addedDatasets) {
    if (d.refused) continue;
    const row = d.row!;
    const element = objectOf(d);
    const source = newRequired('datasets', row, 'source');
    if (source === null) {
      d.refused = true;
      continue;
    }
    applyTexts(element, row, 'datasets', (key) => cell(row, key) ?? undefined);
    const keyCell = cell(row, 'sourceKey');
    setSource(element, source, keyCell ? (sourceKeyNamed(keyCell, row) ?? undefined) : undefined);
    const primaryKey = splitList(cell(row, 'primaryKey'));
    if (primaryKey.length > 0) element.primary_key = columnsIn(d, cell(row, 'primaryKey') ?? null);
    const domain = cell(row, 'domain');
    const found = domain ? domainNamed(domain, row) : null;
    if (found) assignments[d.name] = { domain: found };
    (definition().datasets ??= []).push(element);
  }

  const timeValue = (value: string | null, row: Row): boolean | null => {
    if (value === null) return false;
    if (/^(yes|true|sí|si)$/i.test(value.trim())) return true;
    if (/^(no|false)$/i.test(value.trim())) return false;
    problem('VALUE_NOT_ALLOWED', 'fields', row.row, 'timeField', `“${value}” is not allowed here. Write Yes or No.`);
    return null;
  };

  for (const f of allFields) {
    if (!f.row || f.removed || f.refused) continue;
    const row = f.row;
    if (!isNew(f)) {
      const element = objectOf(f);
      const old = before.fields[f.at].cells;
      const now = after.fields[f.at].cells;
      const texts = new Map<string, CellText>();
      for (const key of ['label', 'description', 'synonyms']) {
        const value = changedCell('fields', row, key, old[key], now[key]);
        if (value === undefined) continue;
        texts.set(key, value);
        mark(f, 'fields', key);
      }
      applyTexts(element, row, 'fields', (key) => texts.get(key));
      const dataType = changedCell('fields', row, 'dataType', old.dataType);
      if (dataType !== undefined) {
        setKnecta(element, 'data_type', dataType ?? undefined);
        mark(f, 'fields', 'dataType');
      }
      changeNumberFormat(f, element, 'fields', old.numberFormat, now.numberFormat);
      const time = changedCell('fields', row, 'timeField', old.timeField);
      const isTime = time === undefined ? null : timeValue(time, row);
      if (isTime !== null && isTime !== (old.timeField === 'Yes')) {
        element.dimension = { ...element.dimension, is_time: isTime };
        mark(f, 'fields', 'timeField');
      }
      const expression = changedRequired('fields', row, 'expression', old.expression, now.expression);
      if (expression !== undefined) {
        setExpression(element, expression, 'fields', row, 'expression');
        mark(f, 'fields', 'expression');
      }
      continue;
    }
    const expression = newRequired('fields', row, 'expression');
    const time = timeValue(cell(row, 'timeField') ?? null, row);
    if (expression === null) {
      f.refused = true;
      continue;
    }
    const element: Obj = { name: f.name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } };
    applyTexts(element, row, 'fields', (key) => cell(row, key) ?? undefined);
    const dataType = cell(row, 'dataType');
    if (dataType) setKnecta(element, 'data_type', dataType);
    const format = numberFormatNamed(cell(row, 'numberFormat'), 'fields', row);
    if (format) setNumberFormat(element, format);
    if (time) element.dimension = { is_time: true };
    newObjects.set(f, element);
    // A new field goes last in its dataset
    (objectOf(f.parent!).fields ??= []).push(element);
  }

  /** One end of a relationship: the dataset a cell names, else a problem. */
  function end(value: string, row: Row, column: 'from' | 'to'): Item | null {
    const found = datasetNamed(value);
    if (found) return found;
    unknownDataset('relationships', row.row, column, value);
    return null;
  }
  const countsMatch = (row: Row, from: unknown[], to: unknown[]) => {
    if (from.length === to.length) return true;
    problem('COLUMN_COUNT_DIFFERS', 'relationships', row.row, 'toColumns', `From columns has ${from.length}, To columns has ${to.length}.`);
    return false;
  };
  const ENDS = [
    ['from', 'from', 'fromColumns', 'from_columns'],
    ['to', 'to', 'toColumns', 'to_columns'],
  ] as const;
  const removedDatasets = new Set(datasets.filter((d) => d.removed).map((d) => d.oldName));

  for (const r of allRelationships) {
    if (!r.row || r.removed || r.refused) continue;
    const row = r.row;
    if (!isNew(r)) {
      const element = objectOf(r);
      const old = before.relationships[r.at].cells;
      const now = after.relationships[r.at].cells;
      const note = changedCell('relationships', row, 'instructions', old.instructions);
      if (note !== undefined) {
        setNote(element, note ?? undefined);
        mark(r, 'relationships', 'instructions');
      }
      let joinChanged = false;
      const join = { from: element.from, to: element.to, from_columns: element.from_columns, to_columns: element.to_columns };
      const marked = changedColumns.get(r) ?? [];
      for (const [side, column, columnsCell, columnsKey] of ENDS) {
        const value = changedRequired('relationships', row, column, old[column], now[column]);
        const dataset = value === undefined ? undefined : end(value, row, column);
        if (dataset && dataset.name !== element[side]) {
          element[side] = dataset.name;
          mark(r, 'relationships', column);
          joinChanged = true;
        }
        if (value === undefined && removedDatasets.has(element[side]) && !datasetNamed(element[side])) {
          unknownDataset('relationships', row.row, column, element[side]);
        }
        const list = changedRequired('relationships', row, columnsCell, old[columnsCell], now[columnsCell]);
        if (list === undefined) continue;
        const columns = columnsIn(liveByName.get(element[side]), list);
        if (JSON.stringify(columns) === JSON.stringify(splitList(now[columnsCell]))) continue;
        element[columnsKey] = columns;
        mark(r, 'relationships', columnsCell);
        joinChanged = true;
      }
      // A join that cannot work is not applied at all
      if (joinChanged && !countsMatch(row, element.from_columns ?? [], element.to_columns ?? [])) {
        Object.assign(element, join);
        changedColumns.set(r, marked);
      }
      continue;
    }
    const element: Obj = { name: r.name };
    for (const [side, column, columnsCell, columnsKey] of ENDS) {
      const value = newRequired('relationships', row, column);
      const list = newRequired('relationships', row, columnsCell);
      const dataset = value === null ? null : end(value, row, column);
      if (!dataset || list === null) {
        r.refused = true;
        continue;
      }
      element[side] = dataset.name;
      element[columnsKey] = columnsIn(dataset, list);
    }
    if (r.refused) continue;
    if (!countsMatch(row, element.from_columns, element.to_columns)) {
      r.refused = true;
      continue;
    }
    const note = cell(row, 'instructions');
    if (note) setNote(element, note);
    newObjects.set(r, element);
    (definition().relationships ??= []).push(element);
  }

  for (const m of allMetrics) {
    if (!m.row || isNew(m) || m.removed || m.refused) continue;
    const row = m.row;
    const element = objectOf(m);
    const texts = new Map<string, CellText>();
    for (const key of ['label', 'description', 'synonyms', 'examples']) {
      const value = changedCell('metrics', row, key, before.metrics[m.at].cells[key], after.metrics[m.at].cells[key]);
      if (value === undefined) continue;
      texts.set(key, value);
      mark(m, 'metrics', key);
    }
    applyTexts(element, row, 'metrics', (key) => texts.get(key));
    changeNumberFormat(m, element, 'metrics', before.metrics[m.at].cells.numberFormat, after.metrics[m.at].cells.numberFormat);
  }

  // ─── Changes, renames and origin ───────────────────────────────────────────

  const ownTitle = (kind: ElementKind, element: Obj): string => {
    const label = kind === 'dataset' ? datasetLabel(element) : kind === 'metric' ? metricLabel(element) : kind === 'field' ? element.label : undefined;
    return typeof label === 'string' && label.trim() !== '' ? label : String(element.name);
  };
  const titleOf = (kind: ElementKind, element: Obj, parent?: Obj, own = ownTitle(kind, element)): string =>
    parent ? `${ownTitle('dataset', parent)} › ${own}` : own;
  const storedDatasets = named(def.datasets);
  const storedFields = storedDatasets.flatMap((d) => named(d.fields));
  const storedObjects = { dataset: storedDatasets, field: storedFields, relationship: named(def.relationships), metric: named(def.metrics) };
  const oldKey = (i: Item) => (i.kind === 'field' ? `${i.parent!.oldName}.${i.oldName}` : i.oldName);
  const newKey = (i: Item) => (i.kind === 'field' ? `${i.parent!.name}.${i.name}` : i.name);
  const oldTitle = (i: Item, own?: string) =>
    titleOf(i.kind, storedObjects[i.kind][i.at], i.kind === 'field' ? storedDatasets[i.parent!.at] : undefined, own);

  for (const i of [...allDatasets, ...allFields, ...allRelationships, ...allMetrics]) {
    const sheet = sheetName(SHEET_OF[i.kind]);
    if (i.removed) {
      changes.push({ kind: i.kind, key: oldKey(i), change: 'removed', fields: [], sheet, row: null, title: oldTitle(i) });
      continue;
    }
    if (i.refused) continue;
    const key = newKey(i);
    if (i.row) origin.set(elementId(i.kind, key), { sheet, row: i.row.row });
    const title = titleOf(i.kind, objectOf(i), i.parent && objectOf(i.parent));
    if (isNew(i)) {
      changes.push({ kind: i.kind, key, change: 'added', fields: [], sheet, row: i.row!.row, title });
      continue;
    }
    const renamed = i.name !== i.oldName;
    const marked = new Set(changedColumns.get(i));
    if (renamed) marked.add(header(SHEET_OF[i.kind], NAME_CELL[SHEET_OF[i.kind]]));
    // In the order of the columns
    const fieldsChanged = SPECS[SHEET_OF[i.kind]].columns.map((c) => c.header).filter((h) => marked.has(h));
    if (fieldsChanged.length === 0) continue;
    const found = followers.get(i);
    // A label that stays would read "Label, was Label": the technical names say what changed
    const technical = renamed && ownTitle(i.kind, objectOf(i)) === ownTitle(i.kind, storedObjects[i.kind][i.at]);
    changes.push({
      kind: i.kind,
      key,
      ...(key !== oldKey(i) ? { previousKey: oldKey(i) } : {}),
      change: renamed ? 'renamed' : 'changed',
      fields: fieldsChanged,
      sheet,
      row: i.row?.row ?? null,
      title: technical ? titleOf(i.kind, objectOf(i), i.parent && objectOf(i.parent), i.name) : title,
      ...(renamed ? { previousTitle: oldTitle(i, technical ? i.oldName : undefined) } : {}),
      ...(found ? { followed: { relationships: found.relationships.size, metrics: found.metrics.size } } : {}),
    });
  }

  // Metrics of a dataset are not shown; they go only with their dataset
  for (const d of datasets.filter((x) => x.removed)) {
    for (const m of named(storedDatasets[d.at].metrics)) {
      const key = metricKey(m.name, d.oldName);
      changes.push({ kind: 'metric', key, change: 'removed', fields: [], sheet: sheetName('metrics'), row: null, title: titleOf('metric', m) });
    }
  }

  const renames: ElementRename[] = [];
  const keys = new Map<string, string>();
  const note = (i: Item) => !i.removed && keys.set(elementId(i.kind, oldKey(i)), newKey(i));
  [...datasets, ...fields, ...relationships, ...metrics].forEach(note);
  for (const d of datasets.filter((x) => !x.removed && x.name !== x.oldName)) {
    for (const m of named(storedDatasets[d.at].metrics)) keys.set(elementId('metric', metricKey(m.name, d.oldName)), metricKey(m.name, d.name));
  }
  for (const element of extractElements(stored)) {
    const from = element.key;
    const at = elementId(element.kind, from);
    const id = ids.get(at);
    const to = keys.get(at);
    if (id !== undefined && to !== undefined && to !== from) renames.push({ kind: element.kind, elementId: id, from, to });
  }

  // ─── What an edit makes stale ──────────────────────────────────────────────

  // As the replace of one element (`PUT elements/:id`) says it, one edited dataset or field at a time
  const stale: ModelOverlayResult['stale'] = [];
  const edits = (i: Item, sheet: ModelSheetKey, keys: string[]) => keys.some((k) => changedColumns.get(i)?.includes(header(sheet, k)));
  const staleOf = (i: Item, key: string, engine: string | null, fragment: Obj) => {
    for (const d of planElementReplace(previous, i.kind, key, fragment, engine, 'dependents').dependents) {
      if (d.change === 'check_reset' && d.kind !== 'field') stale.push({ kind: d.kind, key: d.key, evidence: 'referenceChanged' });
    }
  };
  const previousByName = firstBy(named(definitionOf(previous)?.datasets), (d) => String(d.name));
  for (const d of datasets) {
    if (d.removed || !edits(d, 'datasets', ['source', 'sourceKey', 'primaryKey'])) continue;
    yield;
    const element = objectOf(d);
    const was = previousByName.get(d.name);
    if (!was) continue;
    staleOf(d, d.name, input.engineOf?.(element) ?? databaseType, element);
    const outdated = queryCheckOutdated(was, element);
    if (outdated) stale.push({ kind: 'dataset', key: d.name, evidence: outdated });
  }
  for (const f of fields) {
    if (f.removed || !edits(f, 'fields', ['expression', 'dataType'])) continue;
    yield;
    const dataset = objectOf(f.parent!);
    staleOf(f, `${f.parent!.name}.${f.name}`, input.engineOf?.(dataset) ?? databaseType, objectOf(f));
  }

  // ─── 6. Remove ─────────────────────────────────────────────────────────────

  const gone = new Set<Obj>([...allDatasets, ...allFields, ...allRelationships, ...allMetrics].filter((i) => i.removed).map(objectOf));
  if (gone.size > 0) {
    const root = definition();
    const keep = (list: unknown) => (Array.isArray(list) ? list.filter((e) => !gone.has(e)) : list);
    for (const d of named(root.datasets)) if (d.fields !== undefined) d.fields = keep(d.fields);
    for (const list of ['datasets', 'relationships', 'metrics']) if (root[list] !== undefined) root[list] = keep(root[list]);
  }

  // ─── 7. Domains ────────────────────────────────────────────────────────────

  const domainMoved = [...changedColumns.values()].some((columns) => columns.includes(header('datasets', 'domain')));
  const addedToDomain = addedDatasets.some((d) => !d.refused && assignments[d.name]?.domain);
  if (domainsChanged || domainMoved || addedToDomain) document = writeDomains(document, domains, assignments) as Obj;

  return { document, renames, changes, problems, origin, previous, proposalRenames, stale };
}

// ─── Values of one element ───────────────────────────────────────────────────

function setOrDelete(element: Obj, key: string, value: unknown) {
  if (value === undefined) delete element[key];
  else element[key] = value;
}

/** A Knecta value, gone from the places it was stored before SMQ.4 too. */
function setKnecta(element: Obj, key: string, value: unknown) {
  if (isObj(element.ai_context) && key in element.ai_context) {
    delete element.ai_context[key];
    if (Object.keys(element.ai_context).length === 0) delete element.ai_context;
  }
  if (key === 'label') delete element.label;
  setKnectaValues(element, { [key]: value });
}

/** One key of `ai_context`; an `ai_context` that is one text is the element's instructions. */
function setContext(element: Obj, key: string, value: unknown) {
  const context: Obj = isObj(element.ai_context)
    ? { ...element.ai_context }
    : typeof element.ai_context === 'string'
      ? { instructions: element.ai_context }
      : {};
  if (key === 'instructions' && typeof element.ai_context === 'string') {
    setOrDelete(element, 'ai_context', value);
    return;
  }
  setOrDelete(context, key, value);
  setOrDelete(element, 'ai_context', Object.keys(context).length > 0 ? context : undefined);
}

/** The note of a relationship: a text `ai_context`, or its `instructions` (or the older `notes`). */
function setNote(element: Obj, value: string | undefined) {
  if (typeof element.ai_context === 'string') return setOrDelete(element, 'ai_context', value);
  if (isObj(element.ai_context)) delete element.ai_context.notes;
  setContext(element, 'instructions', value);
}
