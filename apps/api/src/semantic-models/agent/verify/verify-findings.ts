/**
 * `verify_model` findings (SMQ.9, #317): deterministic consistency checks on
 * the assembled document, the structured answer of the reviewer call and the
 * code that sanitises it, the compact view the reviewer reads, and how the
 * findings of two verify passes combine.
 *
 * Every finding is tied to an element key (section 5.4 of
 * docs/research/semantic-model-quality.md). The model proposes, code decides:
 * a finding for a key that is not in the document is dropped and counted.
 * Pure functions: no database, no logging.
 */
import { z } from 'zod';
import { DocElement, ElementKind, definitionOf, extractElements } from '../../elements/element-document';
import { datasetLabel, knectaValue } from '../osi/knecta-extensions';
import type { TableProfile } from '../profile/table-profile';
import { byDataset } from '../../sources/dataset-source';
import { truncateMessage } from '../report/run-report';

// ─── Finding types ────────────────────────────────────────────────────────────

export const REVIEWER_FINDING_KINDS = [
  'wrong_description',
  'ambiguous_name',
  'wrong_time_dimension',
  'missing_instruction',
  'other',
] as const;
export type ReviewerFindingKind = (typeof REVIEWER_FINDING_KINDS)[number];

export const CONSISTENCY_FINDING_KINDS = [
  'missing_description',
  'description_repeats_name',
  'duplicate_description',
  'time_without_date',
  'no_key',
  'isolated_dataset',
] as const;
export type ConsistencyFindingKind = (typeof CONSISTENCY_FINDING_KINDS)[number];

export interface VerifyFinding {
  elementKey: string;
  elementKind: ElementKind;
  source: 'consistency' | 'reviewer';
  kind: ReviewerFindingKind | ConsistencyFindingKind;
  message: string;
  /**
   * The reviewer's hint for the repair call. Kept in graph state only: it can
   * quote a description, so it never reaches a log or the run report.
   */
  suggestedFix?: string;
  /** The source of the element's dataset, in a run with several (#644). */
  sourceKey?: string;
  /** Reported, not a failure (an isolated dataset): no review status change. */
  informational?: boolean;
  status: 'open' | 'repaired';
  /** The verify pass that raised it (1 or 2). */
  pass: number;
}

/** A finding as the run report and the element evidence hold it: no suggested text. */
export interface StoredFinding {
  elementKey: string;
  elementKind: ElementKind;
  source: VerifyFinding['source'];
  kind: string;
  message: string;
  status: VerifyFinding['status'];
  pass: number;
  sourceKey?: string;
  informational?: boolean;
  hasSuggestedFix?: boolean;
}

export function storedFinding(f: VerifyFinding): StoredFinding {
  return {
    elementKey: f.elementKey,
    elementKind: f.elementKind,
    source: f.source,
    kind: f.kind,
    message: f.message,
    status: f.status,
    pass: f.pass,
    ...(f.sourceKey ? { sourceKey: f.sourceKey } : {}),
    ...(f.informational ? { informational: true } : {}),
    ...(f.suggestedFix ? { hasSuggestedFix: true } : {}),
  };
}

/** Element kinds a repair may edit. A relationship is never changed by repair. */
export const REPAIRABLE_KINDS: readonly ElementKind[] = ['dataset', 'field', 'metric'];

/** An open finding the repair pass is asked to fix. */
export function isRepairable(f: VerifyFinding): boolean {
  return f.status === 'open' && !!f.suggestedFix && !f.informational && REPAIRABLE_KINDS.includes(f.elementKind);
}

const findingId = (f: Pick<VerifyFinding, 'elementKey' | 'elementKind' | 'source' | 'kind'>) =>
  `${f.elementKind}:${f.elementKey}|${f.source}|${f.kind}`;

// ─── Element index ────────────────────────────────────────────────────────────

/** Kind order when one key names more than one element (a dataset and a relationship of the same name). */
const KIND_ORDER: ElementKind[] = ['field', 'dataset', 'metric', 'relationship'];

export interface ElementIndex {
  /** Exact key → element. */
  resolve(key: string): DocElement | undefined;
  elements: DocElement[];
}

export function buildElementIndex(doc: unknown): ElementIndex {
  const elements = extractElements(doc);
  const exact = new Map<string, DocElement>();
  const folded = new Map<string, DocElement | null>();
  const sorted = [...elements].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  for (const e of sorted) {
    if (!exact.has(e.key)) exact.set(e.key, e);
    const lower = e.key.toLowerCase();
    // A case-insensitive match counts only when it is unique
    folded.set(lower, folded.has(lower) && folded.get(lower) !== e ? null : e);
  }
  return {
    elements,
    resolve(key: string) {
      const k = typeof key === 'string' ? key.trim() : '';
      if (!k) return undefined;
      return exact.get(k) ?? folded.get(k.toLowerCase()) ?? undefined;
    },
  };
}

// ─── Deterministic consistency checks ─────────────────────────────────────────

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/** Lower case, separators as spaces, no trailing punctuation: "Order_Date." → "order date". */
export function normaliseText(s: unknown): string {
  return lc(s)
    .replace(/[_\-\s]+/g, ' ')
    .replace(/[.!?;:,]+$/g, '')
    .trim();
}

const DATE_TYPE = /date|time/i;

export interface ConsistencyResult {
  findings: VerifyFinding[];
  /** Checks that could not run for want of evidence (no profile of the table). */
  inconclusive: number;
}

/**
 * The deterministic checks of `verify_model` step 2. A check that needs the
 * profile and has none is counted as inconclusive, never passed.
 */
export function consistencyFindings(doc: unknown, profiles: TableProfile[] = [], pass = 1): ConsistencyResult {
  const def = definitionOf(doc);
  const findings: VerifyFinding[] = [];
  let inconclusive = 0;
  if (!def) return { findings, inconclusive };
  const datasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(
    (d: unknown) => isObj(d) && typeof (d as Obj).name === 'string' && (d as Obj).name !== '',
  );
  const relationships: Obj[] = (Array.isArray(def.relationships) ? def.relationships : []).filter(isObj);
  const profileOf = byDataset(datasets, profiles);
  const add = (f: Omit<VerifyFinding, 'source' | 'status' | 'pass'>) =>
    findings.push({ ...f, source: 'consistency', status: 'open', pass });

  // Datasets with the same description
  const byDescription = new Map<string, string[]>();
  for (const ds of datasets) {
    const d = normaliseText(ds.description);
    if (!d) continue;
    byDescription.set(d, [...(byDescription.get(d) ?? []), ds.name]);
  }

  const connected = new Set<string>();
  for (const r of relationships) {
    if (typeof r.from === 'string') connected.add(r.from);
    if (typeof r.to === 'string') connected.add(r.to);
  }

  for (const ds of datasets) {
    const name: string = ds.name;
    const profile = profileOf(ds);
    const fields: Obj[] = (Array.isArray(ds.fields) ? ds.fields : []).filter(
      (f: unknown) => isObj(f) && typeof (f as Obj).name === 'string',
    );

    if (!normaliseText(ds.description)) {
      add({ elementKey: name, elementKind: 'dataset', kind: 'missing_description', message: 'The dataset has no description' });
    } else {
      const same = byDescription.get(normaliseText(ds.description)) ?? [];
      if (same.length > 1) {
        add({
          elementKey: name,
          elementKind: 'dataset',
          kind: 'duplicate_description',
          message: `The dataset has the same description as ${same.filter((n) => n !== name).join(', ')}`,
        });
      }
    }

    for (const f of fields) {
      const key = `${name}.${f.name}`;
      const desc = normaliseText(f.description);
      if (desc && desc === normaliseText(f.name)) {
        add({ elementKey: key, elementKind: 'field', kind: 'description_repeats_name', message: 'The field description only repeats its name' });
      }
      if (isObj(f.dimension) && f.dimension.is_time === true) {
        const col = profile?.columns.find((c) => lc(c.name) === lc(f.name));
        if (!col || col.status !== 'profiled') {
          inconclusive += 1;
        } else {
          const declared = knectaValue(f, 'data_type');
          const typed = DATE_TYPE.test(col.dataType ?? '') || (typeof declared === 'string' && DATE_TYPE.test(declared));
          if (!typed && !col.dateFormat) {
            add({
              elementKey: key,
              elementKind: 'field',
              kind: 'time_without_date',
              message: 'The field is a time dimension, but its profile shows no date',
            });
          }
        }
      }
    }

    // A dataset with no key and no unique column
    const pk = Array.isArray(ds.primary_key) ? ds.primary_key : [];
    const uniqueKeys = Array.isArray(ds.unique_keys) ? ds.unique_keys : [];
    if (pk.length === 0 && uniqueKeys.length === 0) {
      const flagged = fields.some((f) => knectaValue(f, 'is_primary_key') === true);
      if (!flagged) {
        if (!profile || profile.status === 'failed') {
          inconclusive += 1;
        } else {
          const unique =
            profile.columns.some((c) => c.isPrimaryKey || c.isUnique === true) ||
            (profile.declaredUniqueKeys ?? []).length > 0 ||
            (profile.uniqueKeyCandidates ?? []).length > 0;
          if (!unique) {
            add({ elementKey: name, elementKind: 'dataset', kind: 'no_key', message: 'The dataset has no key and no unique column' });
          }
        }
      }
    }

    if (datasets.length > 1 && !connected.has(name)) {
      add({
        elementKey: name,
        elementKind: 'dataset',
        kind: 'isolated_dataset',
        message: 'The dataset is not connected to any other dataset',
        informational: true,
      });
    }
  }
  return { findings, inconclusive };
}

// ─── Reviewer answer ──────────────────────────────────────────────────────────

/** Most reviewer findings kept from one call. */
export const MAX_REVIEWER_FINDINGS = 50;
const MAX_FINDING_MESSAGE = 300;
const MAX_SUGGESTED_FIX = 1000;

export const ReviewerFindingSchema = z.object({
  elementKey: z
    .string()
    .min(1)
    .max(300)
    .describe('Exact key of the element: dataset name, dataset.field, relationship name, or metric name (dataset::metric for a dataset metric)'),
  kind: z.enum(REVIEWER_FINDING_KINDS),
  message: z.string().min(1).max(1000).describe('One sentence: what is wrong'),
  suggestedFix: z
    .string()
    .max(MAX_SUGGESTED_FIX)
    .nullable()
    .describe('How to fix it by changing only the description, label, synonyms, instructions or is_time; null when no such fix applies'),
});

export const ReviewerOutputSchema = z.object({
  findings: z.array(ReviewerFindingSchema).describe('Problems found; an empty list when the model is fine'),
});

export interface SanitisedReview {
  ok: boolean;
  findings: VerifyFinding[];
  /** Findings for an element key that is not in the document. */
  dropped: number;
  /** Entries that do not match the finding schema, and entries over the limit. */
  invalid: number;
}

/**
 * Validate the reviewer's answer entry by entry, tie each finding to an
 * element of the document (unknown keys dropped and counted), and drop
 * duplicates. The reviewer cannot add or remove elements. Pure.
 */
export function sanitiseReviewerFindings(candidate: unknown, index: ElementIndex, pass = 1): SanitisedReview {
  const root = z.object({ findings: z.array(z.unknown()) }).safeParse(candidate);
  if (!root.success) return { ok: false, findings: [], dropped: 0, invalid: 0 };
  const lenient = ReviewerFindingSchema.extend({ suggestedFix: ReviewerFindingSchema.shape.suggestedFix.optional() });
  const findings: VerifyFinding[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  let invalid = 0;
  for (const raw of root.data.findings) {
    const parsed = lenient.safeParse(raw);
    if (!parsed.success || findings.length >= MAX_REVIEWER_FINDINGS) {
      invalid += 1;
      continue;
    }
    const element = index.resolve(parsed.data.elementKey);
    if (!element) {
      dropped += 1;
      continue;
    }
    const fix = (parsed.data.suggestedFix ?? '').trim();
    const finding: VerifyFinding = {
      elementKey: element.key,
      elementKind: element.kind,
      source: 'reviewer',
      kind: parsed.data.kind,
      message: truncateMessage(parsed.data.message, MAX_FINDING_MESSAGE),
      ...(fix ? { suggestedFix: fix.slice(0, MAX_SUGGESTED_FIX) } : {}),
      status: 'open',
      pass,
    };
    const id = findingId(finding);
    if (seen.has(id)) continue;
    seen.add(id);
    findings.push(finding);
  }
  return { ok: true, findings, dropped, invalid };
}

// ─── Two passes ───────────────────────────────────────────────────────────────

/**
 * The findings after a verify pass. On the first pass: this pass's findings.
 * On the second: this pass's findings are open (no further repair); a
 * first-pass finding that was repaired stays `repaired` unless this pass
 * raised it again; one left open stays open.
 */
export function combinePasses(previous: VerifyFinding[], current: VerifyFinding[]): VerifyFinding[] {
  const out = [...current];
  const raisedAgain = new Set(current.map(findingId));
  for (const f of previous) {
    if (!raisedAgain.has(findingId(f))) out.push(f);
  }
  return out;
}

// ─── Compact view for the reviewer ────────────────────────────────────────────

const MAX_VIEW_TEXT = 400;

const short = (s: unknown) => (typeof s === 'string' && s.trim() ? truncateMessage(s, MAX_VIEW_TEXT) : undefined);

function aiContextOf(element: Obj): { synonyms?: string[]; instructions?: string } {
  const ctx = element.ai_context;
  if (typeof ctx === 'string') return ctx.trim() ? { instructions: short(ctx) } : {};
  if (!isObj(ctx)) return {};
  const synonyms = Array.isArray(ctx.synonyms) ? ctx.synonyms.filter((s: unknown) => typeof s === 'string').slice(0, 10) : undefined;
  return {
    ...(synonyms && synonyms.length ? { synonyms } : {}),
    ...(short(ctx.instructions) ? { instructions: short(ctx.instructions) } : {}),
  };
}

function firstExpression(expr: unknown): string | undefined {
  if (!isObj(expr) || !Array.isArray(expr.dialects)) return undefined;
  const ansi = expr.dialects.find((d: Obj) => isObj(d) && d.dialect === 'ANSI_SQL') ?? expr.dialects[0];
  return isObj(ansi) && typeof ansi.expression === 'string' ? truncateMessage(ansi.expression, MAX_VIEW_TEXT) : undefined;
}

/**
 * What the reviewer reads: keys, labels, descriptions, synonyms,
 * instructions, data types, time flags, keys and joins, metric expressions.
 * Never a sample value, a min or a max.
 */
export function compactView(
  doc: unknown,
  datasetNames?: Set<string>,
  /** The connection of a dataset and its engine, in a run with several sources. */
  connectionOf: (dataset: unknown) => string | undefined = () => undefined,
): Record<string, unknown> {
  const def = definitionOf(doc);
  if (!def) return { datasets: [], relationships: [], metrics: [] };
  const datasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(
    (d: unknown) => isObj(d) && typeof (d as Obj).name === 'string' && (!datasetNames || datasetNames.has((d as Obj).name)),
  );
  const names = new Set(datasets.map((d) => d.name as string));
  const relationships: Obj[] = (Array.isArray(def.relationships) ? def.relationships : []).filter(
    (r: unknown) => isObj(r) && names.has((r as Obj).from) && names.has((r as Obj).to),
  );
  const metricView = (m: Obj, key: string) => ({
    key,
    ...(short(m.description) ? { description: short(m.description) } : {}),
    ...(firstExpression(m.expression) ? { expression: firstExpression(m.expression) } : {}),
    ...aiContextOf(m),
  });
  const modelMetrics: Obj[] = (Array.isArray(def.metrics) ? def.metrics : []).filter(
    (m: unknown) => isObj(m) && typeof (m as Obj).name === 'string',
  );
  const usesGroup = (m: Obj) => {
    if (!datasetNames) return true;
    const expr = firstExpression(m.expression) ?? '';
    return [...names].some((n) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`, 'i').test(expr));
  };
  return {
    datasets: datasets.map((ds) => ({
      key: ds.name,
      ...(connectionOf(ds) ? { connection: connectionOf(ds) } : {}),
      ...(datasetLabel(ds) ? { label: datasetLabel(ds) } : {}),
      ...(short(ds.description) ? { description: short(ds.description) } : {}),
      ...aiContextOf(ds),
      ...(Array.isArray(ds.primary_key) && ds.primary_key.length ? { primary_key: ds.primary_key } : {}),
      fields: (Array.isArray(ds.fields) ? ds.fields : [])
        .filter((f: unknown) => isObj(f) && typeof (f as Obj).name === 'string')
        .map((f: Obj) => {
          const t = knectaValue(f, 'data_type');
          return {
            key: `${ds.name}.${f.name}`,
            ...(short(f.label) ? { label: short(f.label) } : {}),
            ...(short(f.description) ? { description: short(f.description) } : {}),
            ...(typeof t === 'string' ? { data_type: t } : {}),
            ...(isObj(f.dimension) && typeof f.dimension.is_time === 'boolean' ? { is_time: f.dimension.is_time } : {}),
            ...aiContextOf(f),
          };
        }),
      ...(Array.isArray(ds.metrics) && ds.metrics.length
        ? { metrics: ds.metrics.filter((m: unknown) => isObj(m) && typeof (m as Obj).name === 'string').map((m: Obj) => metricView(m, `${ds.name}::${m.name}`)) }
        : {}),
    })),
    relationships: relationships.map((r) => ({
      key: r.name,
      from: r.from,
      to: r.to,
      from_columns: r.from_columns,
      to_columns: r.to_columns,
    })),
    metrics: modelMetrics.filter(usesGroup).map((m) => metricView(m, m.name)),
  };
}

/** Estimated tokens of a prompt (4 characters each), as `propose_metrics` estimates. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
