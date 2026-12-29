import { sourceNames } from '../../../semantic-models/sources/dataset-source';
import { Logger } from '@nestjs/common';
import type { BreakingSubject, OpenBreakingSubjects } from '../../../ontologies/doctor/doctor-read.service';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { metricUsage } from '../evidence/build-evidence';
import type { SourceChangesOutcome } from '../evidence/types';
import { analyzeSql, datasetOfTable, sqlDialectOf, tableKey } from '../../../common/sql/sql-analysis';
import type { DataAgentStateType } from '../state';
import type { CannotAnswerArtifact, GroundedStep, JoinPlanArtifact, QuerySpec, RequiredConcept } from '../types';
import { checkConceptCoverage } from './concept-coverage';
import { extractUnknownName, lastPart, yamlFieldNames } from './name-suggestions';

/**
 * Source changes guard (OD.17, #585; `dataAgent.guards.sourceChanges`).
 *
 * A question that needs an element an open breaking finding of the Ontology
 * Doctor names (a removed column, a metric that cannot be computed) is refused
 * with the reason `source_changed`. It is checked once the plan names its
 * datasets, fields and metrics, on every generated statement before it is
 * sent, and again when a query fails.
 *
 * Decided and worded in code: no model call, and nothing of a finding reaches
 * a prompt. The broken element is never replaced by another one. A diagnosis
 * that is missing, too old or unreadable gives `checked: false` with a reason:
 * never a pass and never a refusal.
 *
 * The guard object exists only while the guard is on, one per answer (the
 * sub-runs of a research run share it), and reads the diagnosis once, at the
 * first check. Logs hold ids, codes and counts.
 */

/** Reason code of the refusal. */
export const SOURCE_CHANGED = 'source_changed';

const HOUR_MS = 3_600_000;
/** Broken elements the refusal describes; the rest are counted. */
const MAX_DESCRIBED = 3;

const logger = new Logger('DataAgentSourceChanges');

const lower = (s: string) => s.trim().toLowerCase();

// ─── What a question needs ───

/** A dataset as SQL and names map to it. */
export interface NeededSchema {
  name: string;
  source?: string | null;
  yaml?: string | null;
}

export interface NeededElements {
  /** Dataset names (or their source tables). */
  datasets?: readonly string[];
  relationships?: readonly string[];
  metrics?: readonly string[];
  /** Objects a plan maps the question's concepts to: a dataset, `dataset.field` or a metric. */
  objects?: readonly string[];
  /** The generated statements. */
  statements?: readonly string[];
  /** The error the statement failed with. */
  error?: string | null;
  databaseType?: string | null;
  schemas?: readonly NeededSchema[];
  packMetrics?: ReadonlyArray<{ name: string; expression: string }>;
}

/** The datasets of the state as names, tables and fields. */
function schemasOf(state: Partial<DataAgentStateType>, joinPlan?: JoinPlanArtifact | null): NeededSchema[] {
  const out = new Map<string, NeededSchema>();
  for (const d of [...(state.contextPack?.datasets ?? []), ...(joinPlan ?? state.joinPlan)?.relevantDatasets ?? [], ...(state.relevantDatasetDetails ?? [])]) {
    if (!out.has(d.name)) out.set(d.name, d);
  }
  return [...out.values()];
}

/** What generated statements need: the tables, columns, joins and metrics in the SQL, and what the model declared. */
export function neededByStatements(
  state: Partial<DataAgentStateType>,
  queries: ReadonlyArray<Pick<QuerySpec, 'datasetsUsed' | 'relationshipsUsed'> & { sql: string; reconcileSql?: string | null }>,
  joinPlan?: JoinPlanArtifact | null,
): NeededElements {
  const at = state.sources && queries.length > 0 ? state.sources.forSql(queries[0].sql) : null;
  const source = at?.status === 'source' ? at.source : null;
  return {
    datasets: queries.flatMap((q) => q.datasetsUsed ?? []),
    relationships: queries.flatMap((q) => q.relationshipsUsed ?? []),
    statements: queries.flatMap((q) => [q.sql, q.reconcileSql ?? '']).filter((s) => s.trim() !== ''),
    // Before the answer is routed to one of several connections (#649), the statement's own
    databaseType: state.databaseType || (state.sources ? (source?.databaseType ?? '') : state.databaseType),
    // Two connections may hold a table of the same name
    schemas: schemasOf(state, joinPlan).filter((d) => !source || (state.sources!.sourceKeyOf(d.name) ?? source.sourceKey) === source.sourceKey),
    packMetrics: state.contextPack?.metrics ?? [],
  };
}

/** The pack objects the plan maps the question's concepts to. A concept matched by words only is not taken as named. */
export function mappedObjects(
  concepts: RequiredConcept[] | null | undefined,
  pack: ContextPack | null | undefined,
  question: string,
): string[] {
  if (!pack || !Array.isArray(concepts)) return [];
  return checkConceptCoverage(concepts, pack, question)
    .covered.filter((c) => c.coveredBy === 'mapped')
    .map((c) => c.object!);
}

// ─── Matching ───

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What ends the list of a GROUP BY or ORDER BY. */
const LIST_END = /^(?:having|order|limit|offset|fetch|union|intersect|except|window|qualify|for)\b/i;

/** True when the position belongs to a SELECT, not to a window or an aggregate call: there a name is always an input column. */
function inSelect(sql: string, at: number): boolean {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (sql[i] === ')') depth++;
    else if (sql[i] === '(' && depth-- === 0) return /^\(\s*(?:select|with)\b/i.test(sql.slice(i));
  }
  return true;
}

/** The statement without the bare names equal to `name` in the GROUP BY and ORDER BY lists of its SELECTs. */
function withoutAliasReferences(sql: string, name: RegExp): string {
  let out = '';
  let from = 0;
  for (const m of sql.matchAll(/\b(?:group|order)\s+by\b/gi)) {
    const start = m.index! + m[0].length;
    if (start < from || !inSelect(sql, m.index!)) continue;
    out += sql.slice(from, start);
    let depth = 0;
    let item = start;
    let i = start;
    const close = () => {
      const text = sql.slice(item, i);
      out += name.test(text) ? ' ' : text;
    };
    for (; i < sql.length; i++) {
      const c = sql[i];
      if (c === '(') depth++;
      else if (c === ')' && depth-- === 0) break;
      if (depth > 0) continue;
      if (c === ';' || (/\s/.test(sql[i - 1] ?? '') && LIST_END.test(sql.slice(i, i + 10)))) break;
      if (c === ',') {
        close();
        out += c;
        item = i + 1;
      }
    }
    close();
    from = i;
  }
  return out + sql.slice(from);
}

/**
 * True when the name is only an output alias: nothing is left of it without
 * `AS <name>` and the bare references to the alias in GROUP BY and ORDER BY.
 * Every other use counts as a read of the column, so a doubt refuses.
 */
function isOnlyAlias(sql: string, column: string): boolean {
  const name = `(?:"${escaped(column)}"|\`${escaped(column)}\`|\\[${escaped(column)}\\]|(?<![\\w$])${escaped(column)}(?![\\w$]))`;
  const alias = new RegExp(`\\bas\\s*${name}`, 'gi');
  const rest = sql.replace(alias, ' ');
  if (rest === sql) return false;
  const reference = new RegExp(`^\\s*${name}(?:\\s+(?:asc|desc))?(?:\\s+nulls\\s+(?:first|last))?\\s*$`, 'i');
  return !new RegExp(name, 'i').test(withoutAliasReferences(rest, reference));
}

/** The statement without comments and string literals. */
const withoutLiterals = (sql: string) =>
  sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''");

/** The broken elements among the needed ones, in the order of `subjects` (the change before what it causes). */
export function matchBreakingSubjects(subjects: readonly BreakingSubject[], need: NeededElements): BreakingSubject[] {
  if (subjects.length === 0) return [];
  const matched = new Set<BreakingSubject>();
  const schemas = need.schemas ?? [];
  const nameOf = new Map<string, string>();
  for (const s of schemas) if (s.source) nameOf.set(lower(s.source), lower(s.name));
  for (const s of schemas) nameOf.set(lower(s.name), lower(s.name));
  const datasetName = (n: string) => nameOf.get(lower(n)) ?? lower(n);
  const datasets = new Set((need.datasets ?? []).map(datasetName));

  // ── The statements: tables, columns and metrics ──
  const columns = new Set<string>();
  const statements = (need.statements ?? []).map(withoutLiterals);
  const dialect = sqlDialectOf(need.databaseType);
  const refs = schemas.map((s) => ({ name: s.name, source: s.source ?? '' }));
  /** Columns whose table is not known, and the text of statements the parser cannot read. */
  const loose: Array<(column: string) => boolean> = [];
  for (const sql of statements) {
    const parsed = dialect ? analyzeSql(sql, dialect) : null;
    if (!parsed?.parsed) {
      loose.push((column) => new RegExp(`(?<![\\w$])${escaped(column)}(?![\\w$])`, 'i').test(sql) && !isOnlyAlias(sql, column));
      continue;
    }
    const ofTable = new Map<string, string>();
    for (const t of parsed.tables) {
      const dataset = datasetOfTable(t, refs);
      if (!dataset) continue;
      ofTable.set(lower(tableKey(t)), lower(dataset));
      datasets.add(lower(dataset));
    }
    const unknownTable = new Set<string>();
    for (const c of parsed.columns) {
      if (isOnlyAlias(sql, c.column)) continue;
      const dataset = c.table ? ofTable.get(lower(c.table)) : undefined;
      if (dataset) columns.add(`${dataset}\u0000${lower(c.column)}`);
      else unknownTable.add(lower(c.column));
    }
    loose.push((column) => unknownTable.has(column));
  }
  /** A name without its table counts only when no other dataset of the query has it. */
  const onlyIn = (dataset: string, column: string) =>
    !schemas.some((s) => lower(s.name) !== dataset && datasets.has(lower(s.name)) && yamlFieldNames(s.yaml).some((f) => lower(f) === column));
  const readsColumn = (dataset: string, column: string) =>
    columns.has(`${dataset}\u0000${column}`) || (datasets.has(dataset) && loose.some((has) => has(column)) && onlyIn(dataset, column));

  // ── The error: the table or column it does not know ──
  const unknown = need.error ? extractUnknownName(need.error, need.databaseType) : null;
  const unknownName = unknown ? lower(lastPart(unknown.name)) : null;
  const unknownDatasets = new Set(
    unknown?.kind === 'table'
      ? schemas.filter((s) => lower(s.name) === unknownName || lower(sourceNames(s.source)?.at(-1) ?? '') === unknownName).map((s) => lower(s.name))
      : [],
  );

  const objects = new Set((need.objects ?? []).map(lower));
  const isDataset = (name: string) => nameOf.get(name) === name;
  const relationships = new Set((need.relationships ?? []).map(lower));
  const metricNames = new Set((need.metrics ?? []).map(lower));
  const usedMetrics = new Set(
    metricUsage(
      need.statements ?? [],
      (need.packMetrics ?? []).filter((m) => subjects.some((s) => s.kind === 'metric' && lower(s.name) === lower(m.name))),
    ).map((m) => lower(m.name)),
  );

  for (const s of subjects) {
    const name = lower(s.name);
    const dataset = s.dataset ? lower(s.dataset) : null;
    const field = s.field ? lower(s.field) : null;
    let hit = false;
    if (s.kind === 'dataset') {
      hit = datasets.has(name) || objects.has(name) || unknownDatasets.has(name);
    } else if (s.kind === 'relationship') {
      hit = relationships.has(name);
    } else if (s.kind === 'metric') {
      hit = (metricNames.has(name) || (objects.has(name) && !isDataset(name)) || usedMetrics.has(name)) && (!dataset || datasets.size === 0 || datasets.has(dataset));
    } else if (dataset && field) {
      // SQL names columns: a field that a change in the source breaks is seen through its column or table
      const inSql = s.kind === 'column' || (s.cause.kind !== 'column' && s.cause.kind !== 'table');
      hit =
        objects.has(name) ||
        (inSql && readsColumn(dataset, field)) ||
        (unknown?.kind === 'column' && unknownName === field && datasets.has(dataset));
    }
    if (hit) matched.add(s);
  }
  return [...matched];
}

/** The broken elements a grounded step needs. Between alternative join trees, only when each has one. */
function matchStep(subjects: readonly BreakingSubject[], step: GroundedStep, schemas: NeededSchema[]): BreakingSubject[] {
  const ofTree = (tree: { datasets: string[]; edges: Array<{ relationshipName: string }> }) =>
    matchBreakingSubjects(subjects, { datasets: tree.datasets, relationships: tree.edges.map((e) => e.relationshipName), schemas });
  const own = matchBreakingSubjects(subjects, { datasets: [...step.datasets, ...step.bridgeDatasets], schemas });
  if (step.tree) return [...own, ...ofTree(step.tree)];
  const alternatives = (step.alternatives ?? []).map(ofTree);
  return alternatives.length > 0 && alternatives.every((m) => m.length > 0) ? [...own, ...alternatives.flat()] : own;
}

// ─── Words ───

function nameOfElement(e: Pick<BreakingSubject, 'kind' | 'name' | 'dataset' | 'field'>): string {
  if ((e.kind === 'field' || e.kind === 'column') && e.field && e.dataset) return `${e.field} on ${e.dataset}`;
  if (e.kind === 'relationship') return `the relationship ${e.name}`;
  if (e.kind === 'metric') return `the metric ${e.name}`;
  return e.name;
}

/** What happened to the subject of a finding. Only the warehouse codes say that the source changed. */
const WHAT_CHANGED: Partial<Record<string, string>> = {
  table_removed: 'changed in the source (the table was removed)',
  column_removed: 'changed in the source (the column was removed)',
  column_type_changed: 'changed in the source (the type of the column changed)',
  metric_unresolved: 'cannot be used (its formula names something the semantic model does not have)',
  computed_field_unresolved: 'cannot be used (its formula names something that does not exist)',
  model_rule_broken: 'cannot be used (its definition in the semantic model is not valid)',
  // Full examination: nothing says that the source changed, the element may never have worked
  relationship_proof_failed: 'cannot be used (its last check found no matching rows)',
  metric_dry_run_failed: 'cannot be used (its formula did not run in its last check)',
};
const CANNOT_BE_USED = 'cannot be used (its last check failed)';

/** The element is the subject of its finding, or a field of the removed table or on the changed column. */
function isDirect(e: BreakingSubject): boolean {
  const { cause } = e;
  if (cause.kind === 'table') return e.kind === 'dataset' || (e.kind === 'field' && e.dataset === cause.dataset);
  if (cause.kind === 'column') return e.dataset === cause.dataset && !!e.field && lower(e.field) === lower(cause.field ?? '');
  if (cause.kind === 'metric') return e.kind === 'metric';
  return e.kind === cause.kind && e.name === cause.name;
}

function describe(e: BreakingSubject): string {
  const what = WHAT_CHANGED[e.findingCode] ?? CANNOT_BE_USED;
  if (isDirect(e)) return `${nameOfElement(e)} ${what}`;
  const { cause } = e;
  const causeName =
    cause.kind === 'table'
      ? cause.dataset ?? cause.name
      : nameOfElement({ kind: cause.kind as BreakingSubject['kind'], name: cause.name, dataset: cause.dataset, field: cause.field });
  return `${nameOfElement(e)} depends on ${causeName}, which ${what}`;
}

/** "I cannot answer this now: amount on orders changed in the source (the column was removed). ..." One clause per cause. */
export function sourceChangedText(matched: readonly BreakingSubject[]): string {
  if (matched.length === 0) return 'I cannot answer this now: data it needs changed in the source or no longer works. An administrator can see it in the Ontology Doctor.';
  const byCause = new Map<string, BreakingSubject>();
  for (const e of matched) {
    const key = `${e.cause.kind}\u0000${e.cause.name}`;
    const at = byCause.get(key);
    if (!at || (!isDirect(at) && isDirect(e))) byCause.set(key, e);
  }
  const clauses = [...byCause.values()].map(describe);
  const more = clauses.length - MAX_DESCRIBED;
  return `I cannot answer this now: ${clauses.slice(0, MAX_DESCRIBED).join('; ')}${more > 0 ? `; and ${more} more` : ''}. An administrator can see it in the Ontology Doctor.`;
}

// ─── The guard ───

export interface SourceChangeGuardOptions {
  ontologyId: string;
  maxAgeHours: number;
  /** `DoctorReadService.openBreakingSubjects`. */
  read: (ontologyId: string) => Promise<OpenBreakingSubjects | null>;
  now?: () => number;
}

type Diagnosis =
  | { checked: true; runId: string; ageHours: number; subjects: BreakingSubject[] }
  | { checked: false; reason: NonNullable<SourceChangesOutcome['reason']>; runId: string | null; ageHours: number | null };

export class SourceChangeGuard {
  private reading: Promise<Diagnosis> | null = null;
  private diagnosis: Diagnosis | null = null;
  private readonly matched = new Map<string, BreakingSubject>();

  constructor(private readonly options: SourceChangeGuardOptions) {}

  /** The refusal when one of the needed elements is broken, else null. `record: false` for a statement that is only an alternative: the outcome does not list it. */
  check(need: NeededElements, { record = true }: { record?: boolean } = {}): Promise<CannotAnswerArtifact | null> {
    return this.decide((subjects) => matchBreakingSubjects(subjects, need), record);
  }

  /** The same for a grounded plan: its datasets, joins, metrics and the fields its concepts map to. */
  checkPlan(state: DataAgentStateType, joinPlan: JoinPlanArtifact): Promise<CannotAnswerArtifact | null> {
    return this.decide((subjects) => {
      const schemas = schemasOf(state, joinPlan);
      return [
        ...(joinPlan.steps ?? []).flatMap((step) => matchStep(subjects, step, schemas)),
        ...matchBreakingSubjects(subjects, {
          metrics: state.plan?.metrics ?? [],
          objects: mappedObjects(state.plan?.requiredConcepts, state.contextPack, state.userQuestion),
          schemas,
        }),
      ];
    });
  }

  /** `metadata.guards.sourceChanges`; null when the answer needed no check (no data was asked for). */
  outcome(): SourceChangesOutcome | null {
    if (!this.diagnosis) return null;
    const { checked, runId, ageHours } = this.diagnosis;
    const matched = [...this.matched.values()];
    return {
      checked,
      matched: [...new Set(matched.map((m) => m.name))],
      findingCodes: [...new Set(matched.map((m) => m.findingCode))],
      runId,
      ageHours,
      ...(this.diagnosis.checked ? {} : { reason: this.diagnosis.reason }),
    };
  }

  /** Every broken element that caused a refusal in this run, for `cannotAnswer.changedElements`. */
  changedElements(): NonNullable<CannotAnswerArtifact['changedElements']> {
    return changedElementsOf([...this.matched.values()]);
  }

  private async decide(match: (subjects: BreakingSubject[]) => BreakingSubject[], record = true): Promise<CannotAnswerArtifact | null> {
    const diagnosis = await (this.reading ??= this.readDiagnosis());
    if (!diagnosis.checked) return null;
    const matched = [...new Set(match(diagnosis.subjects))];
    if (matched.length === 0) return null;
    if (record) for (const m of matched) this.matched.set(`${m.kind}\u0000${m.name}\u0000${m.dataset ?? ''}`, m);
    logger.log(
      `source_changes refused ontologyId=${this.options.ontologyId} runId=${diagnosis.runId} matched=${matched.length} ` +
        `codes=${[...new Set(matched.map((m) => m.findingCode))].join(',')}`,
    );
    return { reason: SOURCE_CHANGED, detail: sourceChangedText(matched), changedElements: changedElementsOf(matched) };
  }

  /** Never throws: a failed read is a check that did not run. */
  private async readDiagnosis(): Promise<Diagnosis> {
    const { ontologyId, maxAgeHours } = this.options;
    let result: Diagnosis;
    try {
      const open = await this.options.read(ontologyId);
      if (!open) {
        result = { checked: false, reason: 'no_diagnosis', runId: null, ageHours: null };
      } else {
        const age = ((this.options.now ?? Date.now)() - Date.parse(open.checkedAt)) / HOUR_MS;
        const ageHours = Math.max(0, Math.round(age * 10) / 10);
        result =
          age > maxAgeHours
            ? { checked: false, reason: 'diagnosis_too_old', runId: open.runId, ageHours }
            : { checked: true, runId: open.runId, ageHours, subjects: open.subjects };
      }
    } catch (error) {
      logger.warn(`source_changes diagnosis not read ontologyId=${ontologyId}: ${error instanceof Error ? error.name : 'error'}`);
      result = { checked: false, reason: 'diagnosis_unavailable', runId: null, ageHours: null };
    }
    this.diagnosis = result;
    return result;
  }
}

const changedElementsOf = (matched: BreakingSubject[]): NonNullable<CannotAnswerArtifact['changedElements']> =>
  matched.map(({ kind, name, findingCode }) => ({ kind, name, findingCode }));
