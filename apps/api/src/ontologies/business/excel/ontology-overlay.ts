/**
 * Lays an edited workbook over the stored business layer (XL.8, #1265;
 * `docs/specs/EXCEL-WORKBOOKS.md` sections 3 to 5). Pure: no database, no
 * logging, and the given documents are never changed.
 *
 * The workbook shows only part of a concept, so only the cells that differ
 * from what `ontologyRows` writes for the stored layer are changes. The edits
 * are made by `composeNew` and `composeEdit`, the functions of the concept
 * form, so that all the rest is kept and a rename reaches every reference.
 * Ossie is not written by hand here, but for `extends`, which the form does
 * not have. Data is connected by `buildMappings`, and only for a concept that
 * has none.
 */
import { CUT_MARK, readCellText, textForCell } from '../../../common/excel/cell-text';
import { splitList } from '../../../common/excel/cell-list';
import type { RowChange, RowProblem } from '../../../common/excel/row-types';
import type { CellText, ReadWorkbook, SheetRow } from '../../../common/excel/workbook.types';
import { nameSuggester } from '../../../common/utils/closest-name';
import { yieldToEventLoop } from '../../../common/utils/yield-to-event-loop';
import { MAX_NAMED_RENAMES, type RenamedDomains } from '../../../change-history/change-types';
import {
  ComposeInvalid,
  LayerDraft,
  composeEdit,
  composeNew,
  conceptDisplayName,
  composedConcept,
  VALUE_KINDS,
  type ComposeBody,
  type ComposedConcept,
  type Composition,
  type ValueKind,
} from '../business-compose';
import {
  MAX_DOMAIN_DESCRIPTION_LENGTH,
  MAX_DOMAIN_NAME_LENGTH,
  cleanDomainName,
  conceptDomain,
  documentDomains,
  keepDomains,
  listedDomains,
  shownDomains,
  withDomain,
  withListedDomains,
  type ListedDomain,
} from '../business-domains';
import { renameConcepts, withoutUnused, type BusinessProblem } from '../business-edit';
import { expressionFieldRefs, indexSemanticModel } from '../business-expressions';
import { chooseDataLinks, LINK_COLUMNS, type DataLinkChoice, type DataLinkReason, type JudgedLink } from '../data-links';
import { fieldExpression } from '../business-seed';
import { KNECTA_ANNOTATION, type ConceptDocument, type ConceptMapping, type OntologyDocument } from '../business.types';
import type { BusinessLayer } from '../business-ontology-read.service';
import { buildMappings, type MappingItem } from '../mapping-suggestions/mapping-builder';
import {
  ONTOLOGY_SHEET_KEYS,
  VALUE_KIND_LABELS,
  domainRowId,
  ontologyFormsOf,
  ontologyRows,
  ontologySheetSpecs,
  type OntologySheetKey,
} from './ontology-workbook';

export type OntologyChangeKind = 'domain' | 'concept' | 'attribute' | 'relationship';

export type OntologyRowProblemCode =
  | 'NAME_MISSING'
  | 'NAME_DUPLICATE'
  | 'NAME_TOO_LONG'
  | 'TEXT_TOO_LONG'
  | 'CELL_REQUIRED'
  | 'CELL_WAS_CUT'
  | 'VALUE_NOT_ALLOWED'
  | 'COLUMNS_MISSING'
  | 'SHEET_EMPTY'
  | 'UNKNOWN_CONCEPT'
  | 'UNKNOWN_FIELD'
  | 'UNKNOWN_RELATIONSHIP'
  | 'SEVERAL_DATASETS'
  | 'NO_SEMANTIC_MODEL'
  | 'ONTOLOGY_INVALID'
  | 'DOMAIN_NAME_INVALID'
  // Warnings
  | 'ALREADY_CONNECTED'
  | 'DOMAINS_MERGED';

/** The limits of the concept form (`composeConceptSchema`). */
export const MAX_NAME_CELL = 500;
export const MAX_DESCRIPTION_CELL = 20_000;
export const MAX_SYNONYMS = 1000;
/** Rows of a sheet between two turns of the event loop. */
const ROWS_PER_TURN = 500;

export type OntologyRowChange = RowChange<OntologyChangeKind> & {
  /** Display name of the concept of the row: the preview groups by concept. Empty for a domain. */
  concept: string;
  /** Of an added concept: the name its domain will have, or null. */
  domain?: string | null;
  /** Of an added domain: its description, or null. */
  description?: string | null;
  /** Of an attribute: its kind of value, as the workbook writes it. */
  valueKind?: string;
  /** Of a relationship. */
  verb?: string;
};

export type OntologyRowProblem<Code extends string = string> = RowProblem<Code> & {
  /** Of `ALREADY_CONNECTED`: the concept's display name, and its technical name as stored. */
  concept?: string;
  conceptKey?: string;
};

export type OverlayLayer = Pick<BusinessLayer, 'ontology' | 'document' | 'concepts' | 'mappings'>;

export interface OntologyOverlayInput {
  layer: OverlayLayer;
  workbook: ReadWorkbook;
  mode: 'merge' | 'replace';
  /** What to do with the links that fit. Absent: left out when the file is of another semantic model. */
  dataLinks?: DataLinkChoice;
  /** The person may not use the semantic model: nothing of it goes into a message. */
  hideModel?: boolean;
}

export interface ProblemPlace {
  sheet: string;
  row: number;
}

export interface OntologyOverlayResult {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** Old technical name -> new, of the renamed concepts. */
  renames: Record<string, string>;
  changes: OntologyRowChange[];
  problems: OntologyRowProblem<OntologyRowProblemCode>[];
  /** How many of each kind the stored layer has, for the unchanged counts. */
  stored: Record<OntologyChangeKind, number>;
  /** The row that a problem of the resulting documents comes from; null when it cannot be told. */
  locate: (problem: BusinessProblem) => ProblemPlace | null;
  /** The data links of concepts without data here, each with why it does not fit. */
  links: JudgedLink[];
  /** The file has data links at all. */
  hasDataLinks: boolean;
}

type Row = SheetRow & { row: number };

/** A concept of the layer or of the file. */
interface Item {
  /** The stored technical name; null for a new concept. */
  stored: string | null;
  /** The technical name as the documents have it now; set for a new one once composed. */
  name: string;
  /** What the sheets call it before and after. */
  label: string;
  oldLabel: string;
  id: string;
  view?: ComposedConcept;
  calculated: boolean;
  row?: Row;
  removed?: boolean;
  refused?: boolean;
  /** Headers of the changed cells of the concept row. */
  fields: string[];
  /** Cell values that changed, by column key. */
  cells: Partial<Record<'concept' | 'domain' | 'description' | 'synonyms' | 'kindOf', CellText>>;
  attributes: Part[];
  relationships: Part[];
}

/** An attribute or a relationship of a concept. */
interface Part {
  kind: 'attribute' | 'relationship';
  /** The technical name; undefined for a new one until composed. */
  name?: string;
  title: string;
  previousTitle?: string;
  row?: Row;
  removed?: boolean;
  fields: string[];
  /** A new one, or one with a changed cell of the form. */
  edited: boolean;
  /** The entry of the body of `composeEdit`. */
  body: ComposeBody['attributes'][number] & ComposeBody['relationships'][number];
  /** The concept the row relates to, when its cell changed or it is new. */
  related?: Item;
  dataCell?: CellText;
  /** The stored data cell differs from the file's. */
  dataChanged: boolean;
}

const lc = (s: string) => s.trim().toLowerCase();
/** Domains are one whatever their letter case and spaces (as `sameDomain`). */
const domainKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

/** The renames of the Domains sheet, by the key of the old name, and the keys of the names its rows end with. */
interface DomainNames {
  renames: Map<string, { from: string; to: string; row: number }>;
  taken: Set<string>;
}

/** What a Concepts cell means: the old name of a renamed domain is its new one, unless a row took it. */
const followDomain = (value: CellText, { renames, taken }: DomainNames): CellText =>
  value === null || taken.has(domainKey(value)) ? value : (renames.get(domainKey(value))?.to ?? value);
const asRead = (value: CellText | undefined): CellText => readCellText(textForCell(value ?? ''));
const sameList = (a: CellText, b: CellText) => JSON.stringify(splitList(a)) === JSON.stringify(splitList(b));
const LIST_KEYS = new Set(['synonyms', 'kindOf']);
const YES = new Set(['yes', 'true', 'sí', 'si']);
const NO = new Set(['no', 'false']);
const KIND_BY_LABEL = new Map<string, ValueKind>(VALUE_KINDS.map((k) => [VALUE_KIND_LABELS[k].toLowerCase(), k]));

const SPECS = ontologySheetSpecs();
const sheetName = (sheet: OntologySheetKey) => SPECS[sheet].name;
const header = (sheet: OntologySheetKey, key: string) => SPECS[sheet].columns.find((c) => c.key === key)!.header;

/** The domains the file renames, as change history names them; undefined when it renames none (#1319). */
export function renamedDomainsOf(changes: readonly OntologyRowChange[]): RenamedDomains | undefined {
  const domains = changes.flatMap((c) =>
    c.kind === 'domain' && c.change === 'renamed' && c.previousTitle !== undefined ? [{ from: c.previousTitle, to: c.title }] : [],
  );
  return domains.length > 0 ? { total: domains.length, domains: domains.slice(0, MAX_NAMED_RENAMES) } : undefined;
}

export async function overlayOntology(input: OntologyOverlayInput): Promise<OntologyOverlayResult> {
  const { layer, workbook, mode } = input;
  const replace = mode === 'replace';
  const problems: OntologyOverlayResult['problems'] = [];
  const changes: OntologyRowChange[] = [];
  const modelIndex = indexSemanticModel(layer.ontology.semanticModel);
  const choice = chooseDataLinks(input.dataLinks, workbook.meta.semantic_model_id ?? null, layer.ontology.semanticModelId ?? null);
  const links: JudgedLink[] = [];
  const nearest = nameSuggester();

  const problem = (
    code: OntologyRowProblemCode,
    sheet: OntologySheetKey,
    row: number | null,
    column: string | null,
    message: string,
    severity: 'error' | 'warning' = 'error',
    about?: Pick<OntologyRowProblem, 'concept' | 'conceptKey'>,
  ) => problems.push({ severity, code, sheet: sheetName(sheet), row, column: column && header(sheet, column), message, ...about });

  // ─── The sheets ────────────────────────────────────────────────────────────

  const present = new Set<OntologySheetKey>();
  const rowsOf = {} as Record<OntologySheetKey, Row[]>;
  for (const key of ONTOLOGY_SHEET_KEYS) {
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
  const emptied = replace && present.has('concepts') && rowsOf.concepts.length === 0;
  if (emptied) problem('SHEET_EMPTY', 'concepts', null, null, 'The Concepts sheet has no rows. An ontology cannot be emptied from a workbook.');

  /** The cell as the reader gives it; undefined when the column is not in the file. */
  const cell = (row: Row, key: string): CellText | undefined => (key in row.cells ? asRead(row.cells[key]) : undefined);

  // ─── The stored layer ──────────────────────────────────────────────────────

  const storedRows = ontologyRows(layer, { hideData: input.hideModel });
  const cellsOf = new Map<string, Record<string, CellText>>();
  for (const key of ONTOLOGY_SHEET_KEYS) for (const row of storedRows[key]) cellsOf.set(row.id as string, row.cells);
  const forms = ontologyFormsOf(layer.concepts);
  const items: Item[] = forms.map(({ stored, view }) => {
    const label = cellsOf.get(stored.id)!.concept as string;
    const part = (kind: Part['kind'], name: string, title: string, body: Part['body']): Part => ({
      kind,
      name,
      title,
      body,
      fields: [],
      edited: false,
      dataChanged: false,
    });
    return {
      stored: view.name,
      name: view.name,
      label,
      oldLabel: label,
      id: stored.id,
      view,
      calculated: (stored.document.derived_by ?? []).length > 0,
      fields: [],
      cells: {},
      attributes: view.attributes.map((a) =>
        part('attribute', a.name, a.displayName, {
          name: a.name,
          displayName: a.displayName,
          valueKind: a.valueKind,
          description: a.description,
          identifier: a.identifier,
        } as Part['body']),
      ),
      relationships: view.relationships.map((r) =>
        part('relationship', r.name, `${r.verb} ${forms.label(r.concept, r.conceptDisplayName)}`, {
          name: r.name,
          verb: r.verb,
          concept: r.concept,
          description: r.description,
        } as Part['body']),
      ),
    };
  });
  const totals = {
    concept: items.length,
    attribute: items.reduce((n, i) => n + i.attributes.length, 0),
    relationship: items.reduce((n, i) => n + i.relationships.length, 0),
  };

  // ─── Changed cells ─────────────────────────────────────────────────────────

  /**
   * The new text of a cell, or undefined when it is no change: not in the file
   * or the same as exported.
   */
  function changedCell(sheet: OntologySheetKey, row: Row, key: string, stored: CellText | undefined): CellText | undefined {
    const value = cell(row, key);
    if (value === undefined) return undefined;
    const before = asRead(stored);
    if (value === before || (LIST_KEYS.has(key) && sameList(value, before))) return undefined;
    if (value?.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', sheet, row.row, key, 'This text was too long for a cell. Edit it in Knecta.');
      return undefined;
    }
    return value;
  }

  const emptyRequired = (sheet: OntologySheetKey, row: Row, key: string) =>
    problem('CELL_REQUIRED', sheet, row.row, key, 'This cell is empty. Write a value.');

  /** False with a problem when the text is over the limit of the concept form. */
  function fits(sheet: OntologySheetKey, row: Row, key: string, value: CellText, max: number): boolean {
    if (value === null || value.length <= max) return true;
    const code = max === MAX_DESCRIPTION_CELL ? 'TEXT_TOO_LONG' : 'NAME_TOO_LONG';
    problem(code, sheet, row.row, key, `This text is too long: at most ${max.toLocaleString('en-US')} characters.`);
    return false;
  }

  function fitsSynonyms(row: Row, value: CellText): boolean {
    const all = splitList(value);
    if (all.length > MAX_SYNONYMS || all.some((s) => s.length > MAX_NAME_CELL)) {
      problem('TEXT_TOO_LONG', 'concepts', row.row, 'synonyms', `At most ${MAX_SYNONYMS} synonyms of at most ${MAX_NAME_CELL} characters each.`);
      return false;
    }
    return true;
  }

  // ─── Domains, laid before the concepts ─────────────────────────────────────

  const domainsBefore = documentDomains(layer.document);
  const laid = layDomains();

  /** The new name of a concept's stored domain, when the file renames it. */
  const renamedDomain = (domain: string | null): string | undefined =>
    domain === null ? undefined : laid.renames.get(domainKey(domain))?.to;

  for (const item of items) {
    const to = renamedDomain(item.view!.domain);
    if (to !== undefined) item.view = { ...item.view!, domain: to };
  }

  // ─── 1. Match the concepts ─────────────────────────────────────────────────

  /** Give each row its item: by Knecta ID, else by `keys` in order, letter case exact then ignored. */
  function match<T extends { row?: Row }>(
    list: T[],
    rows: Row[],
    idOf: (t: T) => string,
    keys: Array<{ stored: (t: T) => string; row: (row: Row) => string | undefined }>,
    fitsRow: (t: T, row: Row) => boolean = () => true,
  ): Row[] {
    const byId = new Map(list.map((t) => [idOf(t), t]));
    const claims = new Map<T, Row[]>();
    for (const row of rows) {
      const found = row.id === null ? undefined : byId.get(row.id);
      if (!found || !fitsRow(found, row)) continue;
      const claimed = claims.get(found);
      if (claimed) claimed.push(row);
      else claims.set(found, [row]);
    }
    const taken = new Set<Row>();
    // A copied row: the one with the stored name keeps the id
    for (const [found, claimed] of claims) {
      found.row = claimed.find((row) => keys[0].row(row) === keys[0].stored(found)) ?? claimed[0];
      taken.add(found.row);
    }
    for (const key of keys) {
      for (const fold of [(s: string) => s.trim(), lc]) {
        const free = new Map<string, T[]>();
        for (const t of list) {
          if (t.row) continue;
          const name = fold(key.stored(t));
          const same = free.get(name);
          if (same) same.push(t);
          else free.set(name, [t]);
        }
        for (const row of rows) {
          if (taken.has(row)) continue;
          const name = key.row(row);
          if (!name) continue;
          const found = free.get(fold(name))?.find((t) => !t.row && fitsRow(t, row));
          if (!found) continue;
          found.row = row;
          taken.add(row);
        }
      }
    }
    return rows.filter((row) => !taken.has(row));
  }

  const conceptCell = (row: Row) => cell(row, 'concept')?.trim() || undefined;
  const newConceptRows = match(items, rowsOf.concepts, (i) => i.id, [
    { stored: (i) => i.oldLabel, row: conceptCell },
    { stored: (i) => i.stored!, row: conceptCell },
  ]);
  for (const i of items) {
    // Calculated concepts are never removed for having no row
    i.removed = replace && present.has('concepts') && !emptied && !i.row && !i.calculated;
  }

  // Display names of the concepts that stay, to refuse a second one
  const takenLabels = new Map<string, Item>();
  for (const i of items) if (!i.removed) takenLabels.set(lc(i.oldLabel), i);

  for (const i of items) {
    if (!i.row) continue;
    const row = i.row;
    const before = cellsOf.get(i.id)!;
    let display = changedCell('concepts', row, 'concept', before.concept);
    if (display === null) {
      emptyRequired('concepts', row, 'concept');
      display = undefined;
    }
    if (display) {
      // The qualified form `Name (TechnicalName)` of this concept is its display name
      const suffix = ` (${i.stored})`;
      if (display.endsWith(suffix)) display = display.slice(0, -suffix.length);
      if (display.trim() !== i.view!.displayName && fits('concepts', row, 'concept', display, MAX_NAME_CELL)) {
        i.cells.concept = display.trim();
        i.label = display.trim();
      }
    }
    for (const key of ['domain', 'kindOf', 'description', 'synonyms'] as const) {
      const value = changedCell('concepts', row, key, before[key]);
      if (value === undefined) continue;
      if (key === 'domain' && value !== null && value.length > MAX_DOMAIN_NAME_LENGTH) {
        problem('NAME_TOO_LONG', 'concepts', row.row, key, `A domain name has at most ${MAX_DOMAIN_NAME_LENGTH} characters.`);
        continue;
      }
      if (key === 'description' && !fits('concepts', row, key, value, MAX_DESCRIPTION_CELL)) continue;
      if (key === 'synonyms' && !fitsSynonyms(row, value)) continue;
      if (key === 'domain') {
        const meant = followDomain(value, laid);
        const renamed = renamedDomain(before.domain);
        // The old or the new name of a renamed domain says nothing new
        if (renamed !== undefined && meant !== null && domainKey(meant) === domainKey(renamed)) continue;
        i.cells.domain = meant;
        continue;
      }
      i.cells[key] = value;
    }
  }

  for (const row of newConceptRows) {
    const display = cell(row, 'concept')?.trim();
    if (!display) {
      emptyRequired('concepts', row, 'concept');
      continue;
    }
    if (display.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', 'concepts', row.row, 'concept', 'This text was too long for a cell. Edit it in Knecta.');
      continue;
    }
    if (!fits('concepts', row, 'concept', display, MAX_NAME_CELL)) continue;
    if (takenLabels.has(lc(display))) {
      problem('NAME_DUPLICATE', 'concepts', row.row, 'concept', `“${display}” is used twice.`);
      continue;
    }
    const item: Item = {
      stored: null,
      name: '',
      label: display,
      oldLabel: display,
      id: '',
      calculated: false,
      row,
      fields: [],
      cells: {},
      attributes: [],
      relationships: [],
    };
    for (const key of ['domain', 'kindOf', 'description', 'synonyms'] as const) {
      const value = cell(row, key);
      if (value === undefined || value === null) continue;
      if (value.includes(CUT_MARK)) {
        problem('CELL_WAS_CUT', 'concepts', row.row, key, 'This text was too long for a cell. Edit it in Knecta.');
        continue;
      }
      if (key === 'domain' && value.length > MAX_DOMAIN_NAME_LENGTH) {
        problem('NAME_TOO_LONG', 'concepts', row.row, key, `A domain name has at most ${MAX_DOMAIN_NAME_LENGTH} characters.`);
        continue;
      }
      if (key === 'description' && !fits('concepts', row, key, value, MAX_DESCRIPTION_CELL)) continue;
      if (key === 'synonyms' && !fitsSynonyms(row, value)) continue;
      item.cells[key] = key === 'domain' ? followDomain(value, laid) : value;
    }
    takenLabels.set(lc(display), item);
    items.push(item);
  }

  // ─── The concept a cell names ──────────────────────────────────────────────

  const live = items.filter((i) => !i.removed);
  const byOldLabel = new Map<string, Item>();
  const byLabel = new Map<string, Item>();
  for (const i of live) {
    if (i.stored !== null) byOldLabel.set(lc(i.oldLabel), i);
    byLabel.set(lc(i.label), i);
  }
  const labelList = () => live.map((i) => i.label);
  const suggest = nameSuggester();
  /**
   * The concept a cell names. The old name of a concept renamed in this file
   * means its new name, unless a new row took that name.
   */
  const conceptNamed = (value: string): Item | undefined => byLabel.get(lc(value)) ?? byOldLabel.get(lc(value));

  const unknownConcept = (sheet: OntologySheetKey, row: number, column: string, value: string) => {
    const close = suggest('concepts', value, labelList);
    problem('UNKNOWN_CONCEPT', sheet, row, column, `“${value}” is not on the Concepts sheet.${close ? ` Did you mean “${close}”?` : ''}`);
  };

  // ─── Attributes and relationships ──────────────────────────────────────────

  // The first item of each id and of each stored name: no scan of every concept per row
  const orderOfId = new Map<string, number>();
  const byStored = new Map<string, Item>();
  items.forEach((i, at) => {
    if (i.id !== '' && !orderOfId.has(i.id)) orderOfId.set(i.id, at);
    if (i.stored !== null && !byStored.has(i.stored)) byStored.set(i.stored, i);
  });

  // No longer prefix of a row's id can be an id: a cell of slashes is not cut at each (#1282)
  const longestId = items.reduce((longest, i) => Math.max(longest, i.id.length), 0);

  /** The first concept whose id, with a `/`, starts the id of a row. */
  function ownerOfId(id: string): Item | undefined {
    let first = Infinity;
    const head = id.slice(0, longestId + 1);
    for (let cut = head.indexOf('/'); cut >= 0; cut = head.indexOf('/', cut + 1)) {
      const at = orderOfId.get(head.slice(0, cut));
      if (at !== undefined && at < first) first = at;
    }
    return items[first];
  }

  /** The rows of a sheet by the concept their Concept cell names; rows of an unknown one get a problem. */
  async function byConcept(sheet: 'attributes' | 'relationships'): Promise<Map<Item, Row[]>> {
    const out = new Map<Item, Row[]>();
    for (const [at, row] of rowsOf[sheet].entries()) {
      if (at % ROWS_PER_TURN === ROWS_PER_TURN - 1) await yieldToEventLoop();
      const value = cell(row, 'concept')?.trim();
      // A row whose Concept cell was emptied still belongs to the concept of its id
      const owner = value ? conceptNamed(value) : row.id === null ? undefined : ownerOfId(row.id);
      if (!value) emptyRequired(sheet, row, 'concept');
      else if (!owner) unknownConcept(sheet, row.row, 'concept', value);
      if (!owner) continue;
      const list = out.get(owner);
      if (list) list.push(row);
      else out.set(owner, [row]);
    }
    return out;
  }

  const attributeRows = await byConcept('attributes');
  const relationshipRows = await byConcept('relationships');

  /** A required cell of a stored entry: its new text, undefined when unchanged. */
  function changedRequired(sheet: OntologySheetKey, row: Row, key: string, stored: CellText | undefined): string | undefined {
    const value = changedCell(sheet, row, key, stored);
    if (value === null) emptyRequired(sheet, row, key);
    return value ?? undefined;
  }

  /** A required cell of a new row; null with a problem when it is empty or cut. */
  function newRequired(sheet: OntologySheetKey, row: Row, key: string): string | null {
    const value = cell(row, key) ?? null;
    if (value === null) emptyRequired(sheet, row, key);
    else if (value.includes(CUT_MARK)) {
      problem('CELL_WAS_CUT', sheet, row.row, key, 'This text was too long for a cell. Edit it in Knecta.');
      return null;
    }
    return value;
  }

  const valueKindOf = (sheet: OntologySheetKey, row: Row, value: string): ValueKind | undefined => {
    const kind = KIND_BY_LABEL.get(value.trim().toLowerCase());
    if (!kind) {
      problem('VALUE_NOT_ALLOWED', sheet, row.row, 'valueKind', `Write one of: ${VALUE_KINDS.map((k) => VALUE_KIND_LABELS[k]).join(', ')}.`);
    }
    return kind;
  };

  const identifierOf = (row: Row, value: CellText): boolean | undefined => {
    if (value === null) return false;
    const word = value.trim().toLowerCase();
    if (YES.has(word)) return true;
    if (NO.has(word)) return false;
    problem('VALUE_NOT_ALLOWED', 'attributes', row.row, 'identifier', 'Write Yes or No.');
    return undefined;
  };

  function relatedTo(row: Row, value: string): Item | undefined {
    const found = conceptNamed(value);
    if (!found) unknownConcept('relationships', row.row, 'related', value.trim());
    return found;
  }

  for (const item of items) {
    if (item.removed) continue;

    // Attributes: matched inside their concept, by id, name shown, technical name
    const aRows = attributeRows.get(item) ?? [];
    const aNames = (row: Row) => cell(row, 'attribute')?.trim() || undefined;
    const newA = match(item.attributes, aRows, (p) => `${item.id}/${p.name}`, [
      { stored: (p) => p.title, row: aNames },
      { stored: (p) => p.name!, row: aNames },
    ]);
    for (const part of item.attributes) {
      const row = part.row;
      if (!row) {
        part.removed = replace && !emptied && present.has('attributes');
        continue;
      }
      const before = cellsOf.get(`${item.id}/${part.name}`)!;
      const sheet = 'attributes';
      const name = changedRequired(sheet, row, 'attribute', before.attribute);
      if (name !== undefined && name.trim() !== part.title && fits(sheet, row, 'attribute', name, MAX_NAME_CELL)) {
        part.previousTitle = part.title;
        part.title = name.trim();
        part.body.displayName = part.title;
        part.fields.push(header(sheet, 'attribute'));
      }
      const kindText = changedRequired(sheet, row, 'valueKind', before.valueKind);
      const kind = kindText === undefined ? undefined : valueKindOf(sheet, row, kindText);
      if (kind && kind !== part.body.valueKind) {
        part.body.valueKind = kind;
        part.fields.push(header(sheet, 'valueKind'));
      }
      const identifierCell = changedCell(sheet, row, 'identifier', before.identifier);
      const identifier = identifierCell === undefined ? undefined : identifierOf(row, identifierCell);
      if (identifier !== undefined && identifier !== !!part.body.identifier) {
        part.body.identifier = identifier;
        part.fields.push(header(sheet, 'identifier'));
      }
      const description = changedCell(sheet, row, 'description', before.description);
      if (description !== undefined && fits(sheet, row, 'description', description, MAX_DESCRIPTION_CELL)) {
        part.body.description = description;
        part.fields.push(header(sheet, 'description'));
      }
      part.edited = part.fields.length > 0;
      const data = changedCell(sheet, row, 'dataField', before.dataField);
      if (data !== undefined) {
        part.dataChanged = true;
        part.dataCell = data;
      }
    }
    for (const row of newA) {
      const sheet = 'attributes';
      const displayName = newRequired(sheet, row, 'attribute');
      const kindText = newRequired(sheet, row, 'valueKind');
      const kind = kindText === null ? undefined : valueKindOf(sheet, row, kindText);
      const identifier = identifierOf(row, cell(row, 'identifier') ?? null);
      const description = cell(row, 'description') ?? null;
      if (description?.includes(CUT_MARK)) {
        problem('CELL_WAS_CUT', sheet, row.row, 'description', 'This text was too long for a cell. Edit it in Knecta.');
        continue;
      }
      if (displayName === null || !kind || identifier === undefined) continue;
      if (!fits(sheet, row, 'attribute', displayName, MAX_NAME_CELL) || !fits(sheet, row, 'description', description, MAX_DESCRIPTION_CELL)) continue;
      const data = cell(row, 'dataField') ?? null;
      item.attributes.push({
        kind: 'attribute',
        title: displayName.trim(),
        row,
        fields: [],
        edited: true,
        body: { displayName: displayName.trim(), valueKind: kind, identifier, description } as Part['body'],
        dataChanged: data !== null,
        dataCell: data,
      });
    }

    // Relationships: matched by id, else by their words and the related concept
    const rRows = relationshipRows.get(item) ?? [];
    const sentence = (row: Row) => {
      const verb = cell(row, 'verb')?.trim();
      const related = cell(row, 'related')?.trim();
      return verb && related ? `${verb} ${related}` : undefined;
    };
    const newR = match(item.relationships, rRows, (p) => `${item.id}/${p.name}`, [{ stored: (p) => p.title, row: sentence }]);
    for (const part of item.relationships) {
      const row = part.row;
      if (!row) {
        part.removed = replace && !emptied && present.has('relationships');
        continue;
      }
      const before = cellsOf.get(`${item.id}/${part.name}`)!;
      const sheet = 'relationships';
      const oldTitle = part.title;
      const verb = changedRequired(sheet, row, 'verb', before.verb);
      if (verb !== undefined && fits(sheet, row, 'verb', verb, MAX_NAME_CELL)) {
        part.body.verb = verb;
        part.fields.push(header(sheet, 'verb'));
      }
      const related = changedRequired(sheet, row, 'related', before.related);
      if (related !== undefined) {
        const found = relatedTo(row, related);
        const oldTarget = byStored.get(part.body.concept);
        if (found && found !== oldTarget) {
          part.related = found;
          part.fields.push(header(sheet, 'related'));
        }
      }
      const description = changedCell(sheet, row, 'description', before.description);
      if (description !== undefined && fits(sheet, row, 'description', description, MAX_DESCRIPTION_CELL)) {
        part.body.description = description;
        part.fields.push(header(sheet, 'description'));
      }
      part.edited = part.fields.length > 0;
      const target = part.related ?? byStored.get(part.body.concept);
      if (target?.removed) unknownConcept(sheet, row.row, 'related', target.oldLabel);
      part.title = `${part.body.verb} ${target?.label ?? before.related}`;
      if (part.title !== oldTitle) part.previousTitle = oldTitle;
      const data = changedCell(sheet, row, 'dataRelationship', before.dataRelationship);
      if (data !== undefined) {
        part.dataChanged = true;
        part.dataCell = data;
      }
    }
    for (const row of newR) {
      const sheet = 'relationships';
      const verb = newRequired(sheet, row, 'verb');
      const related = newRequired(sheet, row, 'related');
      const found = related === null ? undefined : relatedTo(row, related);
      const description = cell(row, 'description') ?? null;
      if (description?.includes(CUT_MARK)) {
        problem('CELL_WAS_CUT', sheet, row.row, 'description', 'This text was too long for a cell. Edit it in Knecta.');
        continue;
      }
      if (verb === null || !found) continue;
      if (!fits(sheet, row, 'verb', verb, MAX_NAME_CELL) || !fits(sheet, row, 'description', description, MAX_DESCRIPTION_CELL)) continue;
      const data = cell(row, 'dataRelationship') ?? null;
      item.relationships.push({
        kind: 'relationship',
        title: `${verb.trim()} ${found.label}`,
        row,
        fields: [],
        edited: true,
        body: { verb, concept: '', description } as Part['body'],
        related: found,
        dataChanged: data !== null,
        dataCell: data,
      });
    }
  }

  // ─── 3 and 4. The edits, by composeNew and composeEdit ─────────────────────

  let current: { ontology: OntologyDocument; mappings: ConceptMapping[] } = { ontology: laid.ontology, mappings: layer.mappings };
  const renamed = new Map<string, Item>();
  const newNames = new Set<string>();
  const unused = new Set<string>();
  const places = new Map<string, ProblemPlace>();
  /** The layer the edits are made on, built for the first one: without an edit the documents stay the stored ones. */
  let draft: LayerDraft | undefined;
  const drafted = () => (draft ??= new LayerDraft(current));
  const storedConcepts = new Map(layer.document.concepts.map((c) => [c.name, c]));
  let finalIndex: Map<string, ConceptDocument> | undefined;
  const place = (sheet: OntologySheetKey, row: Row): ProblemPlace => ({ sheet: sheetName(sheet), row: row.row });

  /** A problem of the composer, at the cell of the body path it names. */
  function composeProblem(item: Item, error: unknown, parts: { attributes: Part[]; relationships: Part[] }): void {
    if (!(error instanceof ComposeInvalid)) throw error;
    for (const found of error.problems) {
      const at = /^(attributes|relationships)(?:\[(\d+)\])?(?:\.(\w+))?/.exec(found.path);
      let sheet: OntologySheetKey = 'concepts';
      let row = item.row ?? null;
      let column: string | null = found.path === 'domain' ? 'domain' : found.path === 'displayName' ? 'concept' : null;
      if (at) {
        sheet = at[1] as 'attributes' | 'relationships';
        const part = at[2] === undefined ? undefined : parts[sheet as 'attributes' | 'relationships'][Number(at[2])];
        row = part?.row ?? null;
        const field = at[3];
        column =
          field === 'displayName' ? 'attribute' : field === 'verb' ? 'verb' : field === 'concept' ? 'related' : null;
        // A removed entry has no row: the problem belongs to its concept
        if (!row) {
          sheet = 'concepts';
          row = item.row ?? null;
          column = null;
        }
      }
      const code: OntologyRowProblemCode =
        found.code === 'duplicate_name'
          ? 'NAME_DUPLICATE'
          : found.code === 'unknown_reference'
            ? 'UNKNOWN_CONCEPT'
            : found.code === 'shape' || found.code === 'bad_verbalization'
              ? 'VALUE_NOT_ALLOWED'
              : 'ONTOLOGY_INVALID';
      problem(code, sheet, row?.row ?? null, column, found.message);
    }
  }

  const bodyOf = (item: Item, view: Pick<ComposedConcept, 'domain' | 'description' | 'synonyms' | 'displayName'>): ComposeBody => ({
    displayName: item.cells.concept ?? view.displayName,
    domain: 'domain' in item.cells ? item.cells.domain : view.domain,
    description: 'description' in item.cells ? item.cells.description : view.description,
    synonyms: 'synonyms' in item.cells ? splitList(item.cells.synonyms) : view.synonyms,
    attributes: [],
    relationships: [],
  });

  const newItems = items.filter((i) => i.stored === null);
  for (const item of newItems) {
    const body = bodyOf(item, { displayName: item.label, domain: null, description: null, synonyms: [] });
    try {
      const composed = composeNew(drafted(), body);
      current = { ontology: composed.ontology, mappings: composed.mappings };
      item.name = composed.name;
      item.view = { name: composed.name, displayName: item.label, domain: body.domain ?? null, description: body.description ?? null, synonyms: body.synonyms, attributes: [], relationships: [], notShown: [] };
    } catch (error) {
      composeProblem(item, error, { attributes: [], relationships: [] });
      item.refused = true;
    }
    await yieldToEventLoop();
  }

  const formEdited = (item: Item) =>
    ['concept', 'domain', 'description', 'synonyms'].some((k) => k in item.cells) && item.stored !== null;
  const touched = (item: Item) =>
    !item.removed &&
    !item.refused &&
    (formEdited(item) ||
      [...item.attributes, ...item.relationships].some((p) => p.edited || p.removed));

  for (const item of items) {
    if (!touched(item)) continue;
    const view = item.view!;
    const attributes = item.attributes.filter((p) => !p.removed);
    const relationships = item.relationships.filter((p) => !p.removed && !(p.related && (p.related.refused || p.related.removed)));
    const base = bodyOf(item, item.stored === null ? { ...view, displayName: item.label } : view);
    const body: ComposeBody = {
      ...base,
      attributes: attributes.map((p) => p.body),
      relationships: relationships.map((p) => ({
        ...(p.body.name === undefined ? {} : { name: p.body.name }),
        verb: p.body.verb,
        concept: p.related ? p.related.name : p.body.concept,
        description: p.body.description,
      })),
    };
    let composed: Composition;
    try {
      composed = composeEdit(drafted(), item.name, body);
    } catch (error) {
      composeProblem(item, error, { attributes, relationships });
      item.refused = true;
      continue;
    } finally {
      await yieldToEventLoop();
    }
    if (composed.name !== item.name && newNames.has(composed.name)) {
      problem('NAME_DUPLICATE', 'concepts', item.row?.row ?? null, 'concept', `“${item.label}” is used twice.`);
      item.refused = true;
      continue;
    }
    current = { ontology: composed.ontology, mappings: composed.mappings };
    for (const name of composed.removedValueTypes ?? []) unused.add(name);
    nameNewParts(item, drafted(), attributes, relationships);
    if (composed.name !== item.name) {
      newNames.add(composed.name);
      renamed.set(composed.name, item);
    }
  }

  current = withoutUnused(current.ontology, current.mappings, unused);
  const renames: Record<string, string> = {};
  if (renamed.size > 0) {
    for (const [name, item] of renamed) {
      renames[item.name] = name;
      item.name = name;
    }
    current = renameConcepts(current.ontology, current.mappings, new Map(Object.entries(renames)));
    for (const [from, to] of Object.entries(renames)) {
      const at = places.get(from);
      if (at) places.set(to, at);
    }
  }

  /** The technical names the composer gave the new entries, in the order it added them. */
  function nameNewParts(item: Item, layerNow: LayerDraft, attributes: Part[], relationships: Part[]): void {
    const newA = attributes.filter((p) => p.name === undefined);
    const newR = relationships.filter((p) => p.name === undefined);
    if (newA.length + newR.length === 0) return;
    const concept = layerNow.conceptOf(item.name)!;
    const before = item.stored === null ? undefined : storedConcepts.get(item.stored);
    const known = new Set((before?.relationships ?? []).map((r) => r.name));
    // A relationship names an entity concept; an attribute a value type of its own
    const targets = new Set(newR.map((p) => p.related!.name));
    const added = (concept.relationships ?? []).filter((r) => !known.has(r.name));
    const attributeRels = added.filter((r) => !targets.has(r.roles?.[0]?.concept ?? ''));
    const links = added.filter((r) => targets.has(r.roles?.[0]?.concept ?? ''));
    newA.forEach((p, i) => {
      p.name = attributeRels[i]?.name;
      const valueType = attributeRels[i]?.roles?.[0]?.concept;
      if (valueType && p.row) places.set(valueType, place('attributes', p.row));
    });
    newR.forEach((p, i) => (p.name = links[i]?.name));
  }

  // ─── 5. Kind of ────────────────────────────────────────────────────────────

  const replaced = new Map<string, ConceptDocument>();
  const byName = new Map(current.ontology.concepts.map((c) => [c.name, c]));
  for (const item of items) {
    if (item.removed || item.refused || !item.row || !('kindOf' in item.cells)) continue;
    const concept = byName.get(item.name);
    if (!concept) continue;
    const parents: string[] = [];
    let unknown = false;
    for (const value of splitList(item.cells.kindOf)) {
      const parent = conceptNamed(value);
      if (parent && !parent.refused && parent.name) parents.push(parent.name);
      else {
        unknown = true;
        if (!parent) unknownConcept('concepts', item.row.row, 'kindOf', value);
      }
    }
    if (unknown) continue;
    const was = concept.extends ?? [];
    const isEntity = (name: string) => byName.get(name)?.type === 'EntityType';
    const shown = was.filter(isEntity);
    const same = shown.length === parents.length && shown.every((n) => parents.includes(n));
    if (same) continue;
    const next = [...was.filter((n) => !isEntity(n)), ...new Set(parents)];
    const { extends: _old, ...rest } = concept;
    replaced.set(concept.name, next.length > 0 ? { ...concept, extends: next } : (rest as ConceptDocument));
    if (item.stored !== null) item.fields.push(header('concepts', 'kindOf'));
  }
  if (replaced.size > 0) {
    current = {
      ...current,
      ontology: { ...current.ontology, concepts: current.ontology.concepts.map((c) => replaced.get(c.name) ?? c) },
    };
  }

  // ─── 6. Removed concepts ───────────────────────────────────────────────────

  const removed = items.filter((i) => i.removed);
  if (removed.length > 0) current = withoutConcepts(current, new Set(removed.map((i) => i.name)));

  // ─── 7. Data ───────────────────────────────────────────────────────────────

  current = connectData(current);
  current = { ...current, ontology: keptDomains(current.ontology) };

  // ─── The changes ───────────────────────────────────────────────────────────

  const relating = new Map<string, number>();
  if (Object.keys(renames).length > 0) {
    const targets = new Set(Object.values(renames));
    for (const concept of current.ontology.concepts) {
      for (const relationship of concept.relationships ?? []) {
        for (const role of relationship.roles ?? []) {
          if (targets.has(role.concept)) relating.set(role.concept, (relating.get(role.concept) ?? 0) + 1);
        }
      }
    }
  }

  const shownName = shownDomains(documentDomains(current.ontology).map((d) => d.name));
  changes.push(...domainChangeList(current.ontology));

  for (const item of items) {
    const label = item.label;
    const sheet = sheetName('concepts');
    const base = { concept: label, sheet };
    const fields = [
      ...(['concept', 'domain', 'description', 'synonyms'] as const)
        .filter((k) => item.stored !== null && k in item.cells)
        .map((k) => header('concepts', k)),
      ...item.fields,
    ];
    if (item.removed) {
      changes.push({ ...base, kind: 'concept', key: item.stored!, change: 'removed', fields: [], row: null, title: item.oldLabel });
    } else if (item.refused || !item.row) {
      // a refused concept has problems; a concept without a row is not touched
    } else if (item.stored === null) {
      const written = conceptDomain(finalByName().get(item.name) ?? {});
      const domain = written === null ? null : shownName(written);
      changes.push({ ...base, kind: 'concept', key: item.name, change: 'added', fields: [], row: item.row.row, title: label, domain });
    } else if (fields.length > 0) {
      const renamed = 'concept' in item.cells;
      changes.push({
        ...base,
        kind: 'concept',
        key: item.name,
        ...(item.name !== item.stored ? { previousKey: item.stored } : {}),
        change: renamed ? 'renamed' : 'changed',
        fields,
        row: item.row.row,
        title: label,
        ...(renamed
          ? { previousTitle: item.oldLabel, followed: { relationships: relating.get(item.name) ?? 0, metrics: 0 } }
          : {}),
      });
    }
    if (item.refused) continue;
    for (const part of [...item.attributes, ...item.relationships]) {
      const owner = item.removed ? item.stored! : item.name;
      const partSheet = sheetName(part.kind === 'attribute' ? 'attributes' : 'relationships');
      const key = `${owner}/${part.name}`;
      const entry = {
        kind: part.kind,
        key,
        ...(item.stored !== null && item.stored !== owner ? { previousKey: `${item.stored}/${part.name}` } : {}),
        sheet: partSheet,
        row: part.row?.row ?? null,
        concept: label,
        title: `${label} › ${part.title}`,
        ...(part.kind === 'attribute'
          ? { valueKind: VALUE_KIND_LABELS[part.body.valueKind as ValueKind] }
          : { verb: part.body.verb.trim() }),
      };
      if (item.removed || part.removed) changes.push({ ...entry, change: 'removed', fields: [], row: null });
      else if (!part.row) continue;
      else if (part.body.name === undefined) changes.push({ ...entry, change: 'added', fields: [] });
      else if (part.fields.length > 0) {
        const renamed = part.kind === 'attribute' && part.fields.includes(header('attributes', 'attribute'));
        changes.push({
          ...entry,
          change: renamed ? 'renamed' : 'changed',
          fields: part.fields,
          ...(renamed ? { previousTitle: `${item.oldLabel} › ${part.previousTitle}` } : {}),
        });
      }
    }
  }

  // Declared before the return: nothing after it runs, so `locate` could never read it there
  let itemByName: Map<string, Item> | undefined;

  const stored = { domain: domainsBefore.length, ...totals };
  const hasDataLinks =
    rowsOf.attributes.some((r) => !!cell(r, 'dataField')) || rowsOf.relationships.some((r) => !!cell(r, 'dataRelationship'));
  return { ontology: current.ontology, mappings: current.mappings, renames, changes, problems, stored, locate, links, hasDataLinks };

  // ─── Helpers of the steps above ────────────────────────────────────────────

  /**
   * The Domains sheet laid over the stored list: the document the concept edits
   * start from (the stored one when the sheet changes nothing), the renames by
   * the key of the old name, and what was removed.
   */
  function layDomains() {
    const renames: DomainNames['renames'] = new Map();
    const taken = new Set<string>();
    const removed = new Set<string>();
    const rowByKey = new Map<string, number>();
    /** By new name: the row of a rename whose own Description cell gave the resulting description. */
    const redescribed = new Map<string, number>();
    const unchanged = { ontology: layer.document, renames, taken, removed, rowByKey, redescribed };
    if (!present.has('domains')) return unchanged;

    const stored = domainsBefore.map((d) => ({ ...d, id: domainRowId(d.name), row: undefined as Row | undefined }));
    const nameCell = (row: Row) => cell(row, 'domain')?.trim() || undefined;
    const newRows = match(stored, rowsOf.domains, (d) => d.id, [{ stored: (d) => d.name, row: nameCell }]);

    interface Entry {
      row: Row;
      name: string;
      /** The stored domain this row renames. */
      from?: (typeof stored)[number];
      /** Undefined when the cell does not change it. */
      description?: string | null;
      known: boolean;
    }
    const entries: Entry[] = [];
    const usableName = (row: Row, value: CellText): string | null => {
      const name = cleanDomainName(value);
      if (name !== null) return name;
      const long = (value ?? '').replace(/\s+/g, ' ').trim().length > MAX_DOMAIN_NAME_LENGTH;
      const message = long
        ? `A domain name has at most ${MAX_DOMAIN_NAME_LENGTH} characters.`
        : value === null
          ? 'Domain is missing'
          : 'A domain cannot be called “Unassigned”.';
      problem(long ? 'NAME_TOO_LONG' : 'DOMAIN_NAME_INVALID', 'domains', row.row, 'domain', message);
      return null;
    };
    const usableDescription = (row: Row, value: CellText | undefined): CellText | undefined => {
      if (value === undefined || value === null || value.length <= MAX_DOMAIN_DESCRIPTION_LENGTH) return value;
      const most = MAX_DOMAIN_DESCRIPTION_LENGTH.toLocaleString('en-US');
      problem('NAME_TOO_LONG', 'domains', row.row, 'description', `A domain description has at most ${most} characters.`);
      return undefined;
    };

    for (const domain of stored) {
      const row = domain.row;
      if (!row) continue;
      const description = usableDescription(row, changedCell('domains', row, 'description', domain.description));
      const written = changedCell('domains', row, 'domain', domain.name);
      let name = domain.name;
      // Only the Knecta ID tells a rename: a row matched by its name is that domain, however it is written
      if (written !== undefined && row.id === domain.id) {
        const usable = usableName(row, written);
        if (usable !== null) name = usable;
      }
      entries.push({ row, name, description, known: true, ...(name !== domain.name ? { from: domain } : {}) });
    }
    for (const row of newRows) {
      const written = cell(row, 'domain') ?? null;
      const description = cell(row, 'description') ?? null;
      if (written?.includes(CUT_MARK) || description?.includes(CUT_MARK)) {
        const column = written?.includes(CUT_MARK) ? 'domain' : 'description';
        problem('CELL_WAS_CUT', 'domains', row.row, column, 'This text was too long for a cell. Edit it in Knecta.');
        continue;
      }
      const name = usableName(row, written);
      if (name === null) continue;
      entries.push({ row, name, description: usableDescription(row, description) ?? undefined, known: false });
    }

    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
      const key = domainKey(entry.name);
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }
    const renamedAway = new Set(entries.flatMap((e) => (e.from ? [domainKey(e.from.name)] : [])));

    const list = new Map(listedDomains(layer.document).map((d) => [domainKey(d.name), d]));
    const was = new Map(list);
    for (const key of renamedAway) list.delete(key);
    let edited = false;
    const describe = (entry: ListedDomain, description: CellText | undefined): ListedDomain => {
      if (description === undefined) return entry;
      const { description: _old, ...rest } = entry;
      return (description === null ? rest : { ...rest, description }) as ListedDomain;
    };

    for (const [key, group] of groups) {
      const native = group.filter((e) => !e.from);
      const sources = group.filter((e) => e.from);
      for (const extra of native.slice(1)) {
        problem('NAME_DUPLICATE', 'domains', extra.row.row, 'domain', 'Domain is there twice');
      }
      taken.add(key);
      // The domain that has this name already, unless the file renames it away
      const target = renamedAway.has(key) ? undefined : domainsBefore.find((d) => domainKey(d.name) === key);
      const name = target?.name ?? native[0]?.name ?? sources[0].name;
      rowByKey.set(key, (native[0] ?? sources[0]).row.row);
      if (sources.length === 0) {
        const entry = native[0];
        const current = list.get(key);
        if (entry.known && entry.description === undefined) continue;
        if (!entry.known && target && entry.description === undefined) continue;
        list.set(key, describe(current ?? { name }, entry.description ?? (entry.known ? null : undefined)));
        edited = true;
        continue;
      }
      edited = true;
      const others = [...(target ? [target.name] : []), ...sources.map((e) => e.from!.name)];
      for (const { from, row } of sources) renames.set(domainKey(from!.name), { from: from!.name, to: name, row: row.row });
      const olds = sources.map((e) => was.get(domainKey(e.from!.name)));
      const own = target ? was.get(key) : undefined;

      // One description is left: one the person typed, else the first one there is (the kept domain's first)
      const rows = [...native.slice(0, 1), ...sources];
      const typed = rows.filter((e) => e.description !== undefined);
      const winner = typed.find((e) => e.description);
      const kept: { name: string; description: unknown }[] = [];
      if (target && !native[0]?.known) kept.push({ name: target.name, description: own?.description });
      for (const e of rows) {
        if (e.description !== undefined || (!e.from && !e.known)) continue;
        const stored = e.from ? was.get(domainKey(e.from.name)) : own;
        kept.push({ name: e.from?.name ?? name, description: stored?.description });
      }
      const description = winner?.description ?? (kept.find((k) => k.description)?.description as string | undefined) ?? null;
      const dropped = [...typed.map((e) => ({ name: e.from?.name ?? name, description: e.description })), ...kept]
        .filter((c) => c.description && c.description !== description)
        .map((c) => c.name);
      const changer = winner ?? (description === null ? typed[0] : undefined);
      if (changer?.from) redescribed.set(key, changer.row.row);

      const merges = others.length > 1;
      if (merges || dropped.length > 0) {
        const names = others.map((n) => `“${n}”`).join(' and ');
        const lost = [...new Set(dropped)].map((n) => ` A description of “${n}” is not kept.`).join('');
        const told = merges ? `${names} become one domain, “${name}”.${lost}` : `Only one description is kept for “${name}”.${lost}`;
        problem('DOMAINS_MERGED', 'domains', sources[0].row.row, 'domain', told, 'warning');
      }
      // What the entries hold besides name and description: the kept domain's first
      const merged = Object.assign({}, ...olds.slice().reverse(), own, { name }) as ListedDomain;
      const entry = describe(merged, description);
      if (own || olds.some(Boolean) || entry.description) list.set(key, entry);
    }

    if (replace) {
      const named = new Set(
        rowsOf.concepts.flatMap((row) => {
          const value = followDomain(cell(row, 'domain') ?? null, { renames, taken });
          return value === null ? [] : [domainKey(value)];
        }),
      );
      for (const domain of stored) {
        const key = domainKey(domain.name);
        if (domain.row || taken.has(key) || named.has(key)) continue;
        removed.add(key);
        edited = list.delete(key) || edited;
      }
    }

    if (!edited) return unchanged;
    const concepts = layer.document.concepts.map((c) => {
      const domain = conceptDomain(c);
      const to = domain === null ? undefined : renames.get(domainKey(domain))?.to;
      return to === undefined || to === domain ? c : withDomain(c, to);
    });
    const ontology = withListedDomains<OntologyDocument>({ ...layer.document, concepts }, [...list.values()]);
    return { ...unchanged, ontology };
  }

  /**
   * The documents with every domain they should still have: one whose last
   * concept leaves through the file stays (#1291). A domain the file removes
   * stays listed, as it was, while a concept that stays still names it.
   */
  function keptDomains(ontology: OntologyDocument): OntologyDocument {
    if (ontology === layer.document) return ontology;
    const listed = new Map(listedDomains(laid.ontology).map((d) => [domainKey(d.name), d]));
    const wanted = documentDomains(laid.ontology)
      .filter((d) => !laid.removed.has(domainKey(d.name)))
      .map((d) => listed.get(domainKey(d.name)) ?? { name: d.name });
    const kept = keepDomains({ annotations: { [KNECTA_ANNOTATION.domains]: wanted }, concepts: [] }, ontology);
    const named = new Set(documentDomains(kept).map((d) => domainKey(d.name)));
    const has = new Set(listedDomains(kept).map((d) => domainKey(d.name)));
    const back = listedDomains(layer.document).filter(
      (d) => laid.removed.has(domainKey(d.name)) && named.has(domainKey(d.name)) && !has.has(domainKey(d.name)),
    );
    return back.length === 0 ? kept : withListedDomains(kept, [...listedDomains(kept), ...back]);
  }

  /** What the import changes of the domains, from the stored document to the resulting one. */
  function domainChangeList(after: OntologyDocument): OntologyRowChange[] {
    if (after === layer.document) return [];
    const before = new Map(domainsBefore.map((d) => [domainKey(d.name), d]));
    const now = new Map(documentDomains(after).map((d) => [domainKey(d.name), d]));
    const sheet = sheetName('domains');
    const out: OntologyRowChange[] = [];
    const entry = (name: string, row: number | null) => ({ kind: 'domain' as const, key: name, concept: '', sheet, row, title: name });
    const renamedTo = new Set<string>();
    for (const { from, to, row } of laid.renames.values()) {
      const is = now.get(domainKey(to));
      if (!is) continue;
      renamedTo.add(domainKey(to));
      out.push({
        ...entry(is.name, row),
        previousKey: from,
        previousTitle: from,
        change: 'renamed',
        fields: [header('domains', 'domain'), ...(laid.redescribed.get(domainKey(to)) === row ? [header('domains', 'description')] : [])],
      });
    }
    for (const [key, is] of now) {
      // A name the file renamed away, taken by a new row, is a new domain
      const old = laid.renames.has(key) ? undefined : before.get(key);
      const row = laid.rowByKey.get(key) ?? null;
      if (!old) {
        if (renamedTo.has(key)) continue;
        // A domain that only a Concepts row names is told at that row
        const concept = row === null ? rowsOf.concepts.find((r) => domainKey(cell(r, 'domain') ?? '') === key) : undefined;
        const at = concept ? { ...entry(is.name, concept.row), sheet: sheetName('concepts') } : entry(is.name, row);
        out.push({ ...at, change: 'added', fields: [], description: is.description });
      } else if (old.description !== is.description && !laid.redescribed.has(key)) {
        out.push({ ...entry(is.name, row), change: 'changed', fields: [header('domains', 'description')] });
      }
    }
    for (const [key, old] of before) {
      if (!now.has(key) && !laid.renames.has(key)) out.push({ ...entry(old.name, null), change: 'removed', fields: [] });
    }
    return out;
  }

  /** Without the given entity concepts, their mappings and the value types only they used. */
  function withoutConcepts(
    before: { ontology: OntologyDocument; mappings: ConceptMapping[] },
    names: Set<string>,
  ): { ontology: OntologyDocument; mappings: ConceptMapping[] } {
    const own = new Set<string>();
    for (const c of before.ontology.concepts) {
      if (!names.has(c.name)) continue;
      for (const r of c.relationships ?? []) for (const role of r.roles ?? []) own.add(role.concept);
    }
    const concepts = before.ontology.concepts.filter((c) => !names.has(c.name));
    const orphans = new Set(concepts.filter((c) => c.type === 'ValueType' && own.has(c.name)).map((c) => c.name));
    return withoutUnused(
      { ...before.ontology, concepts },
      before.mappings.filter((m) => !names.has(m.concept)),
      orphans,
    );
  }

  /**
   * Connects the concepts that have no data, from the data cells of the file. A
   * cell that does not fit the semantic model is a warning, and its link is
   * left out: the concept is imported without it.
   */
  function connectData(before: { ontology: OntologyDocument; mappings: ConceptMapping[] }) {
    const mapped = new Set(before.mappings.map((m) => m.concept));
    const documents = new Map(before.ontology.concepts.map((c) => [c.name, c]));
    interface Wanted {
      item: MappingItem;
      /** By `attribute` or `relationship` name. */
      parts: Map<string, { part: Part; link: JudgedLink; row: Row; sheet: OntologySheetKey; column: string }>;
      table: JudgedLink;
    }
    const wanted: Wanted[] = [];
    for (const item of items) {
      if (item.removed || item.refused || (!item.row && item.stored === null)) continue;
      const parts = [...item.attributes, ...item.relationships].filter((p) => p.dataChanged && !p.removed && p.row);
      if (parts.length === 0) continue;
      const column = (p: Part) => (p.kind === 'attribute' ? 'dataField' : 'dataRelationship');
      const sheetOf = (p: Part): OntologySheetKey => (p.kind === 'attribute' ? 'attributes' : 'relationships');
      if (mapped.has(item.name)) {
        for (const p of parts) {
          // The stored name: the link is followed before the import, a rename included
          const about = { concept: item.label, conceptKey: item.stored ?? item.name };
          problem('ALREADY_CONNECTED', sheetOf(p), p.row!.row, column(p), 'Change its data in Knecta.', 'warning', about);
        }
        continue;
      }
      const filled = parts.filter((p) => p.dataCell !== null && p.dataCell !== undefined);
      if (filled.length === 0) continue;

      const entry: Wanted = {
        item: { concept: item.name, dataset: '', fields: [], relationships: [] },
        parts: new Map(),
        table: { concept: item.label, kind: 'table', column: LINK_COLUMNS.table, value: '', reason: null },
      };
      const tables = new Map<string, string>();
      const identifiers = new Set(documents.get(item.name)?.identify_by ?? []);
      /** A reason for which every link of the concept is left out. */
      let whole: DataLinkReason | null = modelIndex ? null : 'no_model';
      const warn = (code: OntologyRowProblemCode, p: Part, message: string) =>
        problem(code, sheetOf(p), p.row!.row, column(p), message, 'warning');

      for (const p of filled) {
        const written = p.dataCell!.trim();
        const kind = p.kind === 'attribute' ? 'field' : 'relationship';
        const link: JudgedLink = { concept: item.label, kind, column: LINK_COLUMNS[kind], value: written, reason: null };
        entry.parts.set(p.name!, { part: p, link, row: p.row!, sheet: sheetOf(p), column: column(p) });
        if (!modelIndex) {
          warn('NO_SEMANTIC_MODEL', p, 'The ontology has no semantic model. This data link is left out.');
          continue;
        }
        if (p.kind === 'relationship') {
          entry.item.relationships.push({ name: p.name!, semanticRelationship: written });
          continue;
        }
        const [ref, ...more] = expressionFieldRefs(written);
        if (!ref || more.length > 0 || lc(fieldExpression(ref.dataset, ref.field)) !== lc(written)) {
          link.reason = 'unknown_field';
          warn('UNKNOWN_FIELD', p, 'Write one field as dataset.field. This data link is left out.');
          continue;
        }
        const found = modelIndex.get(ref.dataset.toLowerCase());
        tables.set(ref.dataset.toLowerCase(), found?.name ?? ref.dataset);
        if (tables.size > 1) {
          whole = 'several_tables';
          warn('SEVERAL_DATASETS', p, 'A concept reads one dataset. The data links of this concept are left out.');
          continue;
        }
        if (!found?.fields.has(ref.field.toLowerCase())) {
          link.reason = found ? 'unknown_field' : 'unknown_table';
          if (!found || identifiers.has(p.name!)) whole ??= link.reason;
          const near = input.hideModel
            ? undefined
            : found
              ? nearest(`fields of ${found.name}`, ref.field, () => found.fields.values())
              : nearest('datasets', ref.dataset, () => [...modelIndex.values()].map((d) => d.name));
          const hint = near ? ` Did you mean ${found ? fieldExpression(found.name, near) : near}?` : '';
          warn('UNKNOWN_FIELD', p, `The semantic model has no ${found ? 'field' : 'dataset'} for this cell.${hint} This data link is left out.`);
          continue;
        }
        entry.item.dataset = found.name;
        entry.item.fields.push({ attribute: p.name!, field: ref.field });
      }
      if (modelIndex && tables.size === 0 && !whole && entry.item.relationships.length > 0) {
        whole = 'unknown_table';
        for (const p of filled.filter((x) => x.kind === 'relationship')) {
          warn('UNKNOWN_FIELD', p, 'Fill in the Data field of an attribute of this concept, so that Knecta knows its dataset.');
        }
      }
      entry.table.value = [...tables.values()].join(', ');
      entry.table.reason = whole;
      if (tables.size > 0) links.push(entry.table);
      for (const { link } of entry.parts.values()) {
        link.reason ??= whole;
        links.push(link);
      }
      if (!whole) wanted.push(entry);
    }
    if (wanted.length === 0) return before;

    const built = buildMappings({
      semanticModel: layer.ontology.semanticModel,
      concepts: before.ontology.concepts,
      mappings: before.mappings,
      items: wanted.map((w) => w.item),
    });
    const byConcept = new Map(wanted.map((w) => [w.item.concept, w]));
    const made = new Map(built.mappings.map((m) => [m.concept, m]));
    for (const found of built.problems) {
      const entry = byConcept.get(found.concept);
      if (!entry) continue;
      const relationship = found.code.startsWith('RELATIONSHIP') || found.code === 'TARGET_NOT_CONNECTED';
      const own = entry.parts.get(found.attribute ?? found.relationship ?? '') ?? entry.parts.values().next().value!;
      own.link.reason ??= relationship ? 'unknown_relationship' : 'unknown_field';
      const code = relationship ? 'UNKNOWN_RELATIONSHIP' : 'UNKNOWN_FIELD';
      problem(code, own.sheet, own.row.row, own.column, `${found.message}. This data link is left out.`, 'warning');
    }
    // A concept the builder could not place takes none of its links
    for (const [concept, entry] of byConcept) {
      if (made.has(concept)) continue;
      entry.table.reason ??= 'unknown_field';
      for (const { link } of entry.parts.values()) link.reason ??= 'unknown_field';
    }
    if (choice === 'leave_out') return before;

    for (const [concept, entry] of byConcept) {
      if (!made.has(concept)) continue;
      for (const { part, link, sheet, column } of entry.parts.values()) {
        if (link.reason === null) part.fields.push(header(sheet, column));
      }
    }
    const order = new Map(before.ontology.concepts.map((c, i) => [c.name, i]));
    const concepts = before.ontology.concepts.map((c) => {
      const key = built.identifyBy.get(c.name);
      return key && (c.identify_by ?? []).length === 0 ? { ...c, identify_by: [...key] } : c;
    });
    const mappings = [...before.mappings, ...built.mappings.filter((m) => !mapped.has(m.concept))].sort(
      (a, b) => (order.get(a.concept) ?? 0) - (order.get(b.concept) ?? 0),
    );
    return { ontology: { ...before.ontology, concepts }, mappings };
  }

  /** Where a problem of the validator comes from. */
  function locate(found: BusinessProblem): ProblemPlace | null {
    if (found.concept === undefined) return null;
    const value = places.get(found.concept);
    if (value) return value;
    if (!itemByName) {
      itemByName = new Map();
      for (const i of items) if (!i.removed && !itemByName.has(i.name)) itemByName.set(i.name, i);
    }
    const item = itemByName.get(found.concept);
    if (!item) return null;
    const own = item.row ? place('concepts', item.row) : null;
    const at = /^\/relationships\/(\d+)/.exec(found.conceptPath ?? '');
    if (!at || found.document !== 'ontology') return own;
    const name = finalByName().get(item.name)?.relationships?.[Number(at[1])]?.name;
    for (const p of [...item.attributes, ...item.relationships]) {
      if (p.name === name && p.row) return place(p.kind === 'attribute' ? 'attributes' : 'relationships', p.row);
    }
    return own;
  }

  function finalByName(): Map<string, ConceptDocument> {
    finalIndex ??= new Map(current.ontology.concepts.map((c) => [c.name, c]));
    return finalIndex;
  }
}
