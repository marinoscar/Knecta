/**
 * `repair_model` edits (SMQ.9, #317): the structured answer of the repair
 * call and the code that applies it.
 *
 * A repair may change only a dataset's, field's or metric's description,
 * label, synonyms and instructions, and a field's `is_time`. Keys, names,
 * sources, expressions, relationships and metric expressions are never
 * changed. Each edit is applied in code on a copy, the copy must pass the
 * structural validator and the Ossie schema and keep the same structure;
 * otherwise the edit is not applied, its finding stays open and the element
 * stays `needs_review`.
 *
 * `is_time` is applied only when it agrees with the evidence (#511,
 * `utils/time-flag.ts`): `true` needs a date or time data type or a detected
 * date format, `false` is refused on a date-typed column. A refused `is_time`
 * is that one property not applied (`not_supported_by_evidence`); the other
 * properties of the same edit still apply. Pure functions: no database, no
 * logging.
 */
import { z } from 'zod';
import { definitionOf } from '../../elements/element-document';
import type { ElementKind } from '../../elements/element-document';
import { knectaValue, setKnectaValues } from '../osi/knecta-extensions';
import { checkOssieDocument } from '../osi/ossie-document';
import { validateAndFixModel } from '../validation/structural-validator';
import type { TableProfile } from '../profile/table-profile';
import { TimeFlagEvidence, timeFlagEvidence, timeFlagSupported } from '../utils/time-flag';
import { ElementIndex, VerifyFinding, isRepairable, schemaTable } from './verify-findings';

/** The properties a repair may set. */
export const REPAIR_PROPERTIES = ['description', 'label', 'synonyms', 'instructions', 'is_time'] as const;
export type RepairProperty = (typeof REPAIR_PROPERTIES)[number];

/** Which properties apply to which element kind (a metric has no label, only a field has `is_time`). */
const ALLOWED_BY_KIND: Record<ElementKind, readonly RepairProperty[]> = {
  dataset: ['description', 'label', 'synonyms', 'instructions'],
  field: ['description', 'label', 'synonyms', 'instructions', 'is_time'],
  metric: ['description', 'synonyms', 'instructions'],
  relationship: [],
};

export const MAX_REPAIR_SYNONYMS = 10;

export const RepairEditSchema = z.object({
  elementKey: z.string().min(1).max(300).describe('Exact key of the element the finding is about'),
  description: z.string().max(2000).nullable().describe('New description, or null to leave it unchanged'),
  label: z.string().max(200).nullable().describe('New label (datasets and fields only), or null'),
  synonyms: z.array(z.string()).max(MAX_REPAIR_SYNONYMS).nullable().describe('New synonyms list, or null'),
  instructions: z.string().max(2000).nullable().describe('New instructions, or null'),
  is_time: z.boolean().nullable().describe('New time-dimension flag (fields only), or null'),
});

export const RepairOutputSchema = z.object({
  edits: z.array(RepairEditSchema).describe('One edit per element to fix; an empty list when nothing should change'),
});

export type RepairNotAppliedReason =
  /** The edit sets something other than the five repairable properties. */
  | 'forbidden_property'
  /** The property does not apply to this kind of element (a label on a metric, `is_time` on a dataset). */
  | 'not_applicable'
  /** A relationship: never changed by repair. */
  | 'not_repairable'
  /** No open finding with a suggested fix for this element. */
  | 'no_finding'
  /** A value of the wrong type, empty or too long. */
  | 'invalid_value'
  /** `is_time` disagrees with the column: `true` without a date type or date format, or `false` on a date-typed column. */
  | 'not_supported_by_evidence'
  /** The edit changes nothing. */
  | 'no_change'
  /** After the edit the document has a structural or Ossie schema problem it did not have. */
  | 'schema_invalid'
  /** After the edit a key, relationship or metric expression differs. */
  | 'structure_changed'
  /** The repair call failed or gave no usable answer. */
  | 'repair_error'
  /** More findings than one repair call takes. */
  | 'repair_limit'
  /** The repair call proposed no edit for this finding. */
  | 'no_edit';

export interface RepairRecord {
  elementKey: string;
  elementKind: ElementKind;
  status: 'applied' | 'not_applied';
  /** Property names only, never values. */
  fields: string[];
  /**
   * Why the edit was not applied. On an `applied` record it is the reason of
   * `notAppliedFields`: the rest of the edit was applied.
   */
  reason?: RepairNotAppliedReason;
  /** Properties of an applied edit that were refused (only `is_time`, `not_supported_by_evidence`). */
  notAppliedFields?: string[];
}

export interface ApplyRepairResult {
  document: Record<string, unknown>;
  records: RepairRecord[];
  /** Edits for an element key that is not in the document. */
  dropped: number;
  /** Entries that are not an object with an element key. */
  invalid: number;
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Everything a repair must never change: dataset names, sources and keys;
 * field names and expressions; relationships whole; metric names and
 * expressions. Two documents with the same signature differ only in what a
 * repair may touch (and Knecta extension data).
 */
export function structureSignature(doc: unknown): string {
  const def = definitionOf(doc);
  if (!def) return 'null';
  const datasets = (Array.isArray(def.datasets) ? def.datasets : []).filter(isObj).map((ds: Obj) => ({
    name: ds.name,
    source: ds.source,
    primary_key: ds.primary_key ?? null,
    unique_keys: ds.unique_keys ?? null,
    fields: (Array.isArray(ds.fields) ? ds.fields : []).filter(isObj).map((f: Obj) => ({ name: f.name, expression: f.expression ?? null })),
    metrics: (Array.isArray(ds.metrics) ? ds.metrics : []).filter(isObj).map((m: Obj) => ({ name: m.name, expression: m.expression ?? null })),
  }));
  const relationships = Array.isArray(def.relationships)
    ? def.relationships.filter(isObj).map((r: Obj) => {
        // ai_context and Knecta extension data are not structure
        const { ai_context: _a, custom_extensions: _c, ...rest } = r;
        return rest;
      })
    : [];
  const metrics = (Array.isArray(def.metrics) ? def.metrics : []).filter(isObj).map((m: Obj) => ({ name: m.name, expression: m.expression ?? null }));
  return JSON.stringify({ datasets, relationships, metrics });
}

/** The element object of a key in a document (mutable), or undefined. */
function locate(doc: Obj, kind: ElementKind, key: string): Obj | undefined {
  const def = definitionOf(doc);
  if (!def) return undefined;
  const datasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(isObj);
  if (kind === 'dataset') return datasets.find((d) => d.name === key);
  if (kind === 'field') {
    for (const ds of datasets) {
      if (!key.startsWith(`${ds.name}.`)) continue;
      const name = key.slice(ds.name.length + 1);
      const f = (Array.isArray(ds.fields) ? ds.fields : []).find((x: unknown) => isObj(x) && x.name === name);
      if (f) return f;
    }
    return undefined;
  }
  if (kind === 'metric') {
    const sep = key.indexOf('::');
    if (sep >= 0) {
      const ds = datasets.find((d) => d.name === key.slice(0, sep));
      return (Array.isArray(ds?.metrics) ? ds!.metrics : []).find((m: unknown) => isObj(m) && m.name === key.slice(sep + 2));
    }
    return (Array.isArray(def.metrics) ? def.metrics : []).find((m: unknown) => isObj(m) && m.name === key);
  }
  return undefined;
}

interface CleanEdit {
  values: Partial<Record<RepairProperty, unknown>>;
  forbidden: string[];
  invalid: boolean;
}

/** Split an edit into the repairable values it sets and anything else it tries to set. */
function cleanEdit(raw: Obj): CleanEdit {
  const values: Partial<Record<RepairProperty, unknown>> = {};
  const forbidden: string[] = [];
  let invalid = false;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'elementKey' || v === null || v === undefined) continue;
    if (!(REPAIR_PROPERTIES as readonly string[]).includes(k)) {
      forbidden.push(k);
      continue;
    }
    const prop = k as RepairProperty;
    if (prop === 'is_time') {
      if (typeof v !== 'boolean') invalid = true;
      else values.is_time = v;
    } else if (prop === 'synonyms') {
      if (!Array.isArray(v) || v.some((s) => typeof s !== 'string')) invalid = true;
      else values.synonyms = [...new Set((v as string[]).map((s) => s.trim()).filter((s) => s && s.length <= 100))].slice(0, MAX_REPAIR_SYNONYMS);
    } else {
      const shape = RepairEditSchema.shape[prop];
      const parsed = shape.safeParse(v);
      if (!parsed.success || typeof v !== 'string' || !v.trim()) invalid = true;
      else values[prop] = v.trim();
    }
  }
  return { values, forbidden, invalid };
}

function setAiContext(el: Obj, key: 'synonyms' | 'instructions', value: unknown): void {
  const ctx = el.ai_context;
  if (typeof ctx === 'string') el.ai_context = ctx.trim() ? { instructions: ctx, [key]: value } : { [key]: value };
  else if (isObj(ctx)) el.ai_context = { ...ctx, [key]: value };
  else el.ai_context = { [key]: value };
}

/** Apply the values to one element of `doc` (mutates). Returns the properties that changed. */
function applyValues(doc: Obj, kind: ElementKind, key: string, values: CleanEdit['values']): string[] {
  const el = locate(doc, kind, key);
  if (!el) return [];
  const before = JSON.stringify(el);
  const changed: string[] = [];
  for (const [prop, value] of Object.entries(values) as [RepairProperty, unknown][]) {
    const snapshot = JSON.stringify(el);
    if (prop === 'description') el.description = value;
    else if (prop === 'label') {
      if (kind === 'dataset') setKnectaValues(el, { label: value });
      else el.label = value;
    } else if (prop === 'synonyms' || prop === 'instructions') setAiContext(el, prop, value);
    else if (prop === 'is_time') el.dimension = { ...(isObj(el.dimension) ? el.dimension : {}), is_time: value };
    if (JSON.stringify(el) !== snapshot) changed.push(prop);
  }
  return JSON.stringify(el) === before ? [] : changed;
}

/**
 * The time-flag evidence of a field: its profiled column (data type, detected
 * date format) and the data type the document records. Without a profile only
 * the recorded data type counts, so `true` on text is refused.
 */
function fieldTimeEvidence(doc: Obj, key: string, profiles: TableProfile[]): TimeFlagEvidence {
  const def = definitionOf(doc);
  const datasets: Obj[] = (Array.isArray(def?.datasets) ? def!.datasets : []).filter(isObj);
  for (const ds of datasets) {
    if (typeof ds.name !== 'string' || !key.startsWith(`${ds.name}.`)) continue;
    const name = key.slice(ds.name.length + 1);
    const field = (Array.isArray(ds.fields) ? ds.fields : []).find((x: unknown) => isObj(x) && x.name === name);
    if (!field) continue;
    const table = schemaTable(ds.source || ds.name);
    const profile = profiles.find((p) => String(p.table ?? '').trim().toLowerCase() === table);
    const column = profile?.columns.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase());
    return timeFlagEvidence(column, knectaValue(field, 'data_type'));
  }
  return timeFlagEvidence(undefined);
}

/** Fatal structural issues and Ossie schema problems of a document, as one list of strings. */
function documentProblems(doc: Obj): string[] {
  const structural = validateAndFixModel(clone(doc));
  const schema = checkOssieDocument(clone(doc)).schema;
  return [...structural.fatalIssues, ...schema.problems.map((p) => `${p.pointer} ${p.message}`)];
}

/**
 * Apply the repair answer to `document` (not mutated). Only open findings
 * with a suggested fix (`targets`) may be repaired. Every target without an
 * applied edit gets a `not_applied` record (`no_edit` when the answer did
 * not address it). `profiles` are the table profiles of the run, the
 * evidence an `is_time` edit is checked against. Pure.
 */
export function applyRepairEdits(
  document: Record<string, unknown>,
  candidate: unknown,
  index: ElementIndex,
  targets: VerifyFinding[],
  profiles: TableProfile[] = [],
): ApplyRepairResult {
  const records: RepairRecord[] = [];
  let dropped = 0;
  let invalid = 0;
  const root = z.object({ edits: z.array(z.unknown()) }).safeParse(candidate);
  const edits = root.success ? root.data.edits : [];
  const targetKeys = new Set(targets.filter(isRepairable).map((f) => `${f.elementKind}:${f.elementKey}`));
  const signature = structureSignature(document);
  // An edit may not add a structural or schema problem (verify_model ran on this document, so normally there is none)
  const baseline = new Set(documentProblems(document as Obj));
  let current = clone(document) as Obj;
  const handled = new Set<string>();

  for (const raw of edits) {
    if (!isObj(raw) || typeof raw.elementKey !== 'string') {
      invalid += 1;
      continue;
    }
    const element = index.resolve(raw.elementKey);
    if (!element) {
      dropped += 1;
      continue;
    }
    const id = `${element.kind}:${element.key}`;
    if (handled.has(id)) continue;
    handled.add(id);
    const { values, forbidden, invalid: badValue } = cleanEdit(raw);
    const fields = [...Object.keys(values), ...forbidden];
    const notApplied = (reason: RepairNotAppliedReason) =>
      records.push({ elementKey: element.key, elementKind: element.kind, status: 'not_applied', fields, reason });

    if (element.kind === 'relationship') {
      notApplied('not_repairable');
      continue;
    }
    if (!targetKeys.has(id)) {
      notApplied('no_finding');
      continue;
    }
    if (forbidden.length > 0) {
      notApplied('forbidden_property');
      continue;
    }
    if (badValue) {
      notApplied('invalid_value');
      continue;
    }
    const allowed = ALLOWED_BY_KIND[element.kind];
    if (Object.keys(values).some((p) => !allowed.includes(p as RepairProperty))) {
      notApplied('not_applicable');
      continue;
    }
    // `is_time` must agree with the column; refused, the rest of the edit still applies
    const refused: string[] = [];
    if (typeof values.is_time === 'boolean' && !timeFlagSupported(values.is_time, fieldTimeEvidence(current, element.key, profiles))) {
      delete values.is_time;
      refused.push('is_time');
    }
    const next = clone(current);
    const changed = applyValues(next, element.kind, element.key, values);
    if (changed.length === 0) {
      notApplied(refused.length > 0 ? 'not_supported_by_evidence' : 'no_change');
      continue;
    }
    if (documentProblems(next).some((p) => !baseline.has(p))) {
      notApplied('schema_invalid');
      continue;
    }
    if (structureSignature(next) !== signature) {
      notApplied('structure_changed');
      continue;
    }
    current = next;
    records.push({
      elementKey: element.key,
      elementKind: element.kind,
      status: 'applied',
      fields: changed,
      ...(refused.length > 0 ? { notAppliedFields: refused, reason: 'not_supported_by_evidence' as const } : {}),
    });
  }

  // A target the answer did not address stays open
  for (const f of targets) {
    const id = `${f.elementKind}:${f.elementKey}`;
    if (!isRepairable(f) || handled.has(id)) continue;
    handled.add(id);
    records.push({ elementKey: f.elementKey, elementKind: f.elementKind, status: 'not_applied', fields: [], reason: 'no_edit' });
  }
  return { document: current, records, dropped, invalid };
}

/** Findings after the repair: an open finding on a repaired element becomes `repaired`. Pure. */
export function markRepaired(findings: VerifyFinding[], records: RepairRecord[]): VerifyFinding[] {
  const applied = new Set(records.filter((r) => r.status === 'applied').map((r) => `${r.elementKind}:${r.elementKey}`));
  return findings.map((f) =>
    isRepairable(f) && applied.has(`${f.elementKind}:${f.elementKey}`) ? { ...f, status: 'repaired' as const } : f,
  );
}
