/**
 * Ambiguous date and join guard (#147, epic #166 finding G2).
 *
 * A time question ("orders per month", "which weekday has the highest
 * sales?") over a dataset with more than one date field (order date and ship
 * date) has more than one answer. The router used to pick one silently. This
 * guard runs in code, with no LLM call, on the router's simple-tier query and,
 * for the analytical tier, on the Planner's plan before any SQL is written
 * (`utils/plan-date.ts`, #853):
 *
 * 1. Date fields. When the question has a time intent (a time grouping or a
 *    time filter) and the datasets the query measures hold more than one
 *    candidate date field, and neither the question, a saved preference nor
 *    the previous turn's SQL names one of them, the question is ambiguous.
 * 2. Join alternatives. When two or more declared relationships connect the
 *    same pair of datasets the query uses (grounding resolves such a pair as
 *    `ambiguous`), the query uses only some of them, and nothing names one,
 *    the question is ambiguous.
 *
 * An ambiguous question is routed to `clarify` with one clarification
 * question listing the candidates (in the existing `{question, assumption}`
 * shape). The outcome is recorded in `metadata.routing.ambiguousDate`.
 *
 * Which date fields are candidates:
 * - Fields marked `dimension.is_time: true`, or whose `ai_context.data_type`
 *   is a date or timestamp type, in the dataset YAML of the context pack.
 * - Only the datasets nearest to what the query measures: the measure
 *   datasets first; when they hold no date field, the datasets one many → one
 *   step further, and so on. A date on a dimension reached from the fact
 *   (the store's opening date when counting stock) describes the dimension,
 *   not the events being counted, and is not a candidate while the fact has
 *   its own date.
 * - A date that is the referenced key of a declared relationship (the key of
 *   a calendar dimension) is not a candidate: its meaning comes from the
 *   column that references it.
 * - Technical audit columns (`created_at`, `updated_at`, `loaded_at`, ...)
 *   are dropped when a business date is also a candidate. When the only
 *   candidates are technical, they stay: then they are what the data has.
 *
 * "Names a field" is deliberately loose (a phrase such as "order date", the
 * column name, a synonym, or a word that only that field's name, label,
 * synonyms or description use, such as "placed" or "shipped"): a false
 * clarification costs a user round trip on a question that was clear, so the
 * guard asks only when nothing in the question points to a field.
 */
import * as yaml from 'js-yaml';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';
import type { RouterQuery } from '../types';

/** Outcome of the guard, stored as `metadata.routing.ambiguousDate`. */
export interface AmbiguousDateOutcome {
  /** True when the guard looked at the query or the plan. */
  checked: boolean;
  /**
   * Why it did not look, when `checked` is false: there is no query to look
   * at. Messages from before #853 can hold `not_simple_tier`.
   */
  skippedReason?: 'conversational' | 'information' | 'clarify';
  /** The question groups or filters by time. */
  timeIntent: boolean;
  /** Candidate date fields of the measured datasets (`dataset.field`); empty when not a time question. */
  candidates: string[];
  /** Relationship names of parallel join alternatives the query chose between; empty when none. */
  joinAlternatives: string[];
  /** What named the field or join, when there was more than one. */
  resolvedBy: 'question' | 'preference' | 'previous_turn' | null;
  /** The candidates (fields or relationships) that were named. */
  resolvedTo: string[];
  /** True when the answer was replaced by a clarification question. */
  clarified: boolean;
  /** Ambiguous but the clarification round limit was reached: the query ran on its own choice (stated as a caveat). */
  roundLimitReached?: boolean;
  /** The field or relationship the query used when it ran anyway (round limit). */
  assumed?: string | null;
}

export interface AmbiguousDateInput {
  question: string;
  query: Pick<RouterQuery, 'sql' | 'datasetsUsed' | 'relationshipsUsed' | 'measureDatasets'>;
  /** Context pack datasets with their YAML. */
  datasets: Array<{ name: string; yaml: string }>;
  /** Declared relationships among the pack datasets. */
  relationships: TopologyEdge[];
  preferences: Array<{ key: string; value: string }>;
  /** SQL of the previous data turn, when there is one. */
  previousSql?: string[] | null;
}

export interface AmbiguousDateResult {
  outcome: AmbiguousDateOutcome;
  /** Set when the question must be clarified. */
  clarification: { question: string; assumption: string } | null;
}

// ─── Text helpers ───

const GENERIC = new Set(
  [
    'date', 'dates', 'time', 'times', 'timestamp', 'datetime', 'day', 'days', 'dt', 'ts', 'at', 'on', 'of', 'the',
    'a', 'an', 'was', 'were', 'is', 'are', 'be', 'been', 'when', 'which', 'that', 'this', 'for', 'by', 'to', 'in',
    'from', 'with', 'and', 'or', 'key', 'id', 'ids', 'field', 'column', 'value', 'record', 'row', 'null', 'calendar',
    'its', 'it', 'who', 'where', 'what', 'as', 'per', 'each', 'all', 'not', 'no', 'if', 'has', 'have', 'had', 'one',
    'join', 'joins', 'link', 'links', 'via', 'e', 'g', 'for', 'example', 'yyyy', 'mm', 'dd',
  ].map(stem),
);

/** A light English stemmer: enough to match "placed"/"place", "shipped"/"ship", "manages"/"manager". */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('es') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) w = w.slice(0, -1);
  if (w.endsWith('er') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('e') && w.length > 3) w = w.slice(0, -1);
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** Stemmed word tokens (letters and digits; underscores split words). */
export function tokens(text: string | null | undefined): string[] {
  return (String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);
}

/** Lowercase text with every run of non-alphanumerics replaced by one space, padded. */
function normalize(text: string): string {
  return ` ${String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/** The first clause of a description: the part before the first period, semicolon, colon or parenthesis. */
function firstClause(text: string | null | undefined): string {
  return String(text ?? '').split(/[.;:(]/)[0] ?? '';
}

// ─── Time intent ───

/** Grouping: "per month", "by quarter", "each year", "every week". Exported for the period detector (#962), which strips a grain from a quote. */
export const TIME_GROUPING = [
  /\b(?:per|by|each|every|a|an)\s+(?:calendar\s+|fiscal\s+)?(?:day|week|weekday|month|quarter|year|hour)s?\b/i,
  /\b(?:daily|weekly|monthly|quarterly|yearly|annual(?:ly)?|hourly|weekdays?|weekends?|day of (?:the )?(?:week|month)|over time|trends?|trending|seasonal(?:ity)?|time series|year[- ]over[- ]year|month[- ]over[- ]month|yoy|ytd|mtd|qtd|year to date|month to date|quarter to date)\b/i,
  /\b(?:months?|quarters?|years?|weeks?)\b/i,
];

/** Filters: a year, an ISO date, a month name, a quarter, a relative window. */
const TIME_WINDOW = [
  /\b(?:19|20)\d{2}\b/,
  /\b(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|apr|jun|jul|aug|sept?|oct|nov|dec)\b/i,
  /\bq[1-4]\b/i,
  /\b(?:last|past|previous|this|next|current|recent|coming)\s+(?:\d+\s+)?(?:days?|weeks?|months?|quarters?|years?|hours?)\b/i,
  /\b(?:yesterday|today|tonight|recently)\b/i,
];

const TIME_INTENT = [...TIME_GROUPING, ...TIME_WINDOW];

/** True when the text names a window of time (a year, a month, a quarter, a relative period), not only a grain (#962). */
export function namesTimeWindow(text: string): boolean {
  return TIME_WINDOW.some((re) => re.test(text ?? ''));
}

/** True when the question groups or filters by time. */
export function hasTimeIntent(question: string): boolean {
  return TIME_INTENT.some((re) => re.test(question ?? ''));
}

/** The outcome of a route with no query to look at. */
export function skippedDateOutcome(question: string, skippedReason: NonNullable<AmbiguousDateOutcome['skippedReason']>): AmbiguousDateOutcome {
  return {
    checked: false,
    skippedReason,
    timeIntent: hasTimeIntent(question),
    candidates: [],
    joinAlternatives: [],
    resolvedBy: null,
    resolvedTo: [],
    clarified: false,
  };
}

// ─── Dataset YAML ───

interface FieldInfo {
  dataset: string;
  name: string;
  label: string | null;
  synonyms: string[];
  description: string;
  isDate: boolean;
}

interface DatasetInfo {
  name: string;
  /** Name, label and synonym tokens of the dataset: they name the entity, not one of its dates. */
  entityTokens: Set<string>;
  fields: Map<string, FieldInfo>;
}

const DATE_TYPE = /\b(?:date|datetime|datetime2|smalldatetime|timestamp|timestamptz|timestamp_ntz|timestamp_ltz|timestamp_tz)\b/i;

function aiContextOf(value: unknown): { synonyms: string[]; dataType: string | null } {
  if (!value || typeof value !== 'object') return { synonyms: [], dataType: null };
  const ctx = value as Record<string, unknown>;
  const synonyms = Array.isArray(ctx.synonyms) ? ctx.synonyms.map(String) : [];
  const dataType = typeof ctx.data_type === 'string' ? ctx.data_type : null;
  return { synonyms, dataType };
}

function parseDataset(name: string, text: string): DatasetInfo {
  const info: DatasetInfo = { name, entityTokens: new Set(tokens(name)), fields: new Map() };
  let doc: any = null;
  try {
    doc = yaml.load(text ?? '');
  } catch {
    doc = null;
  }
  if (!doc || typeof doc !== 'object') return info;
  const dsCtx = aiContextOf(doc.ai_context);
  for (const t of [...tokens(doc.label), ...dsCtx.synonyms.flatMap((s) => tokens(s))]) info.entityTokens.add(t);
  for (const f of Array.isArray(doc.fields) ? doc.fields : []) {
    if (!f || typeof f.name !== 'string') continue;
    const ctx = aiContextOf(f.ai_context);
    const isDate = f.dimension?.is_time === true || (ctx.dataType !== null && DATE_TYPE.test(ctx.dataType));
    info.fields.set(f.name.toLowerCase(), {
      dataset: name,
      name: f.name,
      label: typeof f.label === 'string' ? f.label : null,
      synonyms: ctx.synonyms,
      description: typeof f.description === 'string' ? f.description : '',
      isDate,
    });
  }
  return info;
}

/** A technical audit column (`created_at`, `loaded_at`, ...): not a business date. */
export const TECHNICAL = /^_|(?:^|_)(?:created|updated|modified|inserted|loaded|ingested|deleted|synced|refreshed|etl|dw|audit|load|last_modified|last_updated)(?:_|$)/i;

// ─── Candidates and cues ───

/** One thing the question could mean: a date field or a relationship. */
interface Candidate {
  /** `dataset.field` or the relationship name. */
  id: string;
  /** How the clarification question names it. */
  display: string;
  /** Whole phrases that name it (column name, label, synonyms). */
  phrases: string[];
  /** Stemmed words from its name, label, synonyms and description. */
  words: Set<string>;
  /** Column names that show it in SQL. */
  columns: string[];
  /** A relationship whose own columns are dates (a role-playing calendar join). */
  dateLike?: boolean;
}

function fieldCandidate(f: FieldInfo, entity: Set<string>): Candidate {
  const words = new Set<string>();
  for (const t of [
    ...tokens(f.name),
    ...tokens(f.label),
    ...f.synonyms.flatMap((s) => tokens(s)),
    ...tokens(firstClause(f.description)),
  ]) {
    if (!GENERIC.has(t) && !entity.has(t) && !/^\d+$/.test(t)) words.add(t);
  }
  const label = f.label && f.label.trim() ? f.label.trim() : f.name.replace(/_/g, ' ');
  return {
    id: `${f.dataset}.${f.name}`,
    display: `${label} (${f.dataset}.${f.name})`,
    phrases: [f.name, f.name.replace(/_/g, ' '), label, ...f.synonyms].map((p) => p.toLowerCase()).filter((p) => p.length > 2),
    words,
    columns: [f.name],
  };
}

/** Keep, for each candidate, only the words no other candidate has. */
function distinguish(candidates: Candidate[]): void {
  const counts = new Map<string, number>();
  for (const c of candidates) for (const w of c.words) counts.set(w, (counts.get(w) ?? 0) + 1);
  for (const c of candidates) c.words = new Set([...c.words].filter((w) => counts.get(w) === 1));
}

/** Candidates a text names: by phrase or by a distinguishing word. */
function namedIn(text: string, candidates: Candidate[]): Candidate[] {
  const norm = normalize(text);
  const words = new Set(tokens(text));
  return candidates.filter(
    (c) => c.phrases.some((p) => norm.includes(normalize(p))) || [...c.words].some((w) => words.has(w)),
  );
}

/** Candidates a SQL statement uses, by column name. */
function usedInSql(sql: string, candidates: Candidate[]): Candidate[] {
  const text = String(sql ?? '').toLowerCase();
  return candidates.filter((c) =>
    c.columns.some((col) => new RegExp(`(^|[^a-z0-9_])${col.toLowerCase().replace(/[^a-z0-9_]/g, '')}([^a-z0-9_]|$)`).test(text)),
  );
}

type Resolution = { by: AmbiguousDateOutcome['resolvedBy']; to: Candidate[] };

/** What names one of the candidates: the question, then a saved preference, then the previous turn's SQL. */
function resolve(input: AmbiguousDateInput, candidates: Candidate[]): Resolution {
  const inQuestion = namedIn(input.question, candidates);
  if (inQuestion.length > 0) return { by: 'question', to: inQuestion };

  for (const p of input.preferences ?? []) {
    // The value is the choice; a key that names some but not all candidates is a choice too
    // (a key that lists every candidate is the question that was asked).
    const byValue = namedIn(p.value ?? '', candidates);
    if (byValue.length > 0) return { by: 'preference', to: byValue };
    const byKey = namedIn(p.key ?? '', candidates);
    if (byKey.length > 0 && byKey.length < candidates.length) return { by: 'preference', to: byKey };
  }

  for (const sql of input.previousSql ?? []) {
    const used = usedInSql(sql, candidates);
    if (used.length > 0) return { by: 'previous_turn', to: used };
  }
  return { by: null, to: [] };
}

const lower = (s: string) => s.toLowerCase();

/** Datasets of the query, nearest to what it measures first, that hold date candidates. */
function dateCandidates(input: AmbiguousDateInput, byName: Map<string, DatasetInfo>, edges: TopologyEdge[]): FieldInfo[] {
  const used = [...new Set(input.query.datasetsUsed.map(lower))].filter((n) => byName.has(n));
  if (used.length === 0) return [];
  const usedSet = new Set(used);
  const usedEdges = edges.filter((e) => usedSet.has(lower(e.fromDataset)) && usedSet.has(lower(e.toDataset)));

  // A date that is the referenced key of a relationship (a calendar key) takes its meaning from the referencing column
  const referencedKeys = new Set(usedEdges.flatMap((e) => e.toColumns.map((c) => `${lower(e.toDataset)}.${lower(c)}`)));
  const datesOf = (ds: string): FieldInfo[] =>
    [...(byName.get(ds)?.fields.values() ?? [])].filter((f) => f.isDate && !referencedKeys.has(`${ds}.${lower(f.name)}`));

  // Roots: the measure datasets; else the datasets no used relationship points to (the facts); else all
  let level = [...new Set((input.query.measureDatasets ?? []).map(lower))].filter((n) => usedSet.has(n));
  if (level.length === 0) {
    const pointedTo = new Set(usedEdges.filter((e) => lower(e.fromDataset) !== lower(e.toDataset)).map((e) => lower(e.toDataset)));
    level = used.filter((n) => !pointedTo.has(n));
  }
  if (level.length === 0) level = used;

  // Breadth-first along many → one steps; stop at the first level that has a date
  const seen = new Set(level);
  while (level.length > 0) {
    const dates = level.flatMap(datesOf);
    if (dates.length > 0) {
      const business = dates.filter((f) => !TECHNICAL.test(f.name));
      return business.length > 0 ? business : dates;
    }
    const next: string[] = [];
    for (const e of usedEdges) {
      const from = lower(e.fromDataset);
      const to = lower(e.toDataset);
      if (seen.has(from) && level.includes(from) && !seen.has(to)) {
        seen.add(to);
        next.push(to);
      }
    }
    level = next;
  }
  return [];
}

/** Parallel relationships among the query's datasets that the query chose between. */
function joinCandidates(input: AmbiguousDateInput, byName: Map<string, DatasetInfo>, edges: TopologyEdge[]): Candidate[][] {
  const usedSet = new Set(input.query.datasetsUsed.map(lower));
  const chosen = new Set((input.query.relationshipsUsed ?? []).map(lower));
  const pairs = new Map<string, TopologyEdge[]>();
  for (const e of edges) {
    const a = lower(e.fromDataset);
    const b = lower(e.toDataset);
    if (a === b || !usedSet.has(a) || !usedSet.has(b)) continue;
    const key = [a, b].sort().join('|');
    pairs.set(key, [...(pairs.get(key) ?? []), e]);
  }
  const groups: Candidate[][] = [];
  for (const group of pairs.values()) {
    if (group.length < 2) continue;
    const usedCount = group.filter((e) => chosen.has(lower(e.relationshipName))).length;
    // Not joined through this pair, or joined through every alternative: nothing was chosen
    if (usedCount === 0 || usedCount === group.length) continue;
    const entity = new Set<string>([
      ...(byName.get(lower(group[0].fromDataset))?.entityTokens ?? []),
      ...(byName.get(lower(group[0].toDataset))?.entityTokens ?? []),
    ]);
    const candidates = group.map((e): Candidate => {
      const fields = e.fromColumns.map((c) => byName.get(lower(e.fromDataset))?.fields.get(lower(c))).filter(Boolean) as FieldInfo[];
      const words = new Set<string>();
      for (const t of [
        ...tokens(e.relationshipName),
        ...tokens(firstClause(e.aiContext)),
        ...e.fromColumns.flatMap((c) => tokens(c)),
        ...fields.flatMap((f) => [...tokens(f.label), ...f.synonyms.flatMap((s) => tokens(s)), ...tokens(firstClause(f.description))]),
      ]) {
        if (!GENERIC.has(t) && !entity.has(t) && !/^\d+$/.test(t)) words.add(t);
      }
      const on = e.fromColumns.map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? '?'}`).join(' and ');
      return {
        id: e.relationshipName,
        display: e.aiContext && firstClause(e.aiContext).trim() ? `${firstClause(e.aiContext).trim()} (${on})` : on,
        phrases: [e.relationshipName, ...e.fromColumns, ...e.fromColumns.map((c) => c.replace(/_/g, ' ')), ...fields.flatMap((f) => f.synonyms)]
          .map((p) => p.toLowerCase())
          .filter((p) => p.length > 2),
        words,
        columns: e.fromColumns,
        dateLike: fields.length > 0 && fields.every((f) => f.isDate),
      };
    });
    distinguish(candidates);
    groups.push(candidates);
  }
  return groups;
}

const orList = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;

/** The candidate the query itself used (by name in its SQL or relationships), else the first one. */
function assumedOf(candidates: Candidate[], sql: string, relationshipsUsed: string[]): Candidate {
  const byRel = candidates.find((c) => relationshipsUsed.map(lower).includes(lower(c.id)));
  return byRel ?? usedInSql(sql, candidates)[0] ?? candidates[0];
}

/**
 * Run the guard on a simple-tier router query. Pure: no I/O, no LLM. Never
 * logs anything (the question text and preference values stay in memory).
 */
export function checkAmbiguousDate(input: AmbiguousDateInput): AmbiguousDateResult {
  const byName = new Map<string, DatasetInfo>();
  for (const d of input.datasets ?? []) byName.set(lower(d.name), parseDataset(d.name, d.yaml));
  const edges = input.relationships ?? [];
  const timeIntent = hasTimeIntent(input.question);

  const outcome: AmbiguousDateOutcome = {
    checked: true,
    timeIntent,
    candidates: [],
    joinAlternatives: [],
    resolvedBy: null,
    resolvedTo: [],
    clarified: false,
  };

  // 1. Date fields of the measured datasets
  let dateAmbiguous: Candidate[] | null = null;
  if (timeIntent) {
    const fields = dateCandidates(input, byName, edges);
    outcome.candidates = fields.map((f) => `${f.dataset}.${f.name}`);
    if (fields.length > 1) {
      const candidates = fields.map((f) => fieldCandidate(f, byName.get(lower(f.dataset))?.entityTokens ?? new Set()));
      distinguish(candidates);
      const r = resolve(input, candidates);
      if (r.by) {
        outcome.resolvedBy = r.by;
        outcome.resolvedTo = r.to.map((c) => c.id);
      } else {
        dateAmbiguous = candidates;
      }
    }
  }

  // 2. Parallel join alternatives the query chose between
  let joinAmbiguous: Candidate[] | null = null;
  for (const group of joinCandidates(input, byName, edges)) {
    outcome.joinAlternatives.push(...group.map((c) => c.id));
    const r = resolve(input, group);
    if (r.by) {
      outcome.resolvedBy = outcome.resolvedBy ?? r.by;
      outcome.resolvedTo.push(...r.to.map((c) => c.id));
    } else if (!joinAmbiguous) {
      joinAmbiguous = group;
    }
  }

  // A role-playing date dimension (orders → calendar by order date or by ship
  // date) is both a date and a join ambiguity: one question about the dates.
  if (dateAmbiguous) {
    outcome.resolvedBy = null;
    outcome.resolvedTo = [];
    const assumed = assumedOf(dateAmbiguous, input.query.sql, []);
    return {
      outcome: { ...outcome, assumed: assumed.id },
      clarification: {
        question: `Which date should the time grouping or filter use: ${orList(dateAmbiguous.map((c) => c.display))}?`,
        assumption: `Use ${assumed.display}.`,
      },
    };
  }
  if (joinAmbiguous) {
    const dateLike = joinAmbiguous.every((c) => c.dateLike);
    outcome.resolvedBy = null;
    outcome.resolvedTo = [];
    const assumed = assumedOf(joinAmbiguous, input.query.sql, input.query.relationshipsUsed ?? []);
    return {
      outcome: { ...outcome, assumed: assumed.id },
      clarification: {
        question: dateLike
          ? `Which date should the time grouping or filter use: ${orList(joinAmbiguous.map((c) => c.display))}?`
          : `The datasets can be joined in more than one way. Which one do you mean: ${orList(joinAmbiguous.map((c) => c.display))}?`,
        assumption: `Use ${assumed.display}.`,
      },
    };
  }
  return { outcome, clarification: null };
}

/**
 * Caveat when the question was ambiguous but the clarification round limit
 * made the agent answer anyway. Empty otherwise.
 */
export function ambiguousDateCaveats(outcome: AmbiguousDateOutcome | null | undefined): string[] {
  if (!outcome?.roundLimitReached) return [];
  const options = outcome.candidates.length > 1 ? outcome.candidates : outcome.joinAlternatives;
  return [
    `The question did not say which ${outcome.candidates.length > 1 ? 'date field' : 'join'} to use (${options.join(', ')}); the answer uses ${outcome.assumed ?? 'the query\'s own choice'}.`,
  ];
}
