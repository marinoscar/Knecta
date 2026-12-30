/**
 * Where the meaning of an element comes from (#1348,
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md section 5.7). Written by code
 * from two things only: what the model call behind the element was given, and
 * which claims from SQL match it. Never from what a model says it used.
 *
 * Display data of the element row, as its `evidence`: it is never in the
 * document, its hash, an export, the ontology graph or the change history.
 * Ids, codes, names of views and counts; never a text of a source. Pure.
 */
import type { AgentStateType } from '../agent/state';
import type { OSIDataset } from '../agent/osi/types';
import { callTableOf, isSameTable, type CallTable, type GivenCall, type GivenSection } from '../context/given-context';
import { tableId, type ClaimTable } from '../evidence/claims';
import { metricMatcher } from '../evidence/metric-usage';
import { usageByTable, type ObservedUsage } from '../evidence/observed-usage';
import { evidenceTableOf } from '../evidence/run-tables';
import { byDataset, TableKeys } from '../sources/dataset-source';
import { definitionOf, extractElements } from './element-document';
import type { GenerationElementRow } from './generation-elements';
import { sourceColumnOf, sourceColumnsOf } from './source-columns';

export const PROVENANCE_KINDS = ['note', 'document', 'view', 'sql_file', 'query_history', 'catalog', 'profile'] as const;

export interface ProvenanceEntry {
  kind: (typeof PROVENANCE_KINDS)[number];
  /** The context part of a note, a document or a SQL file; absent when the text was given to one run only. */
  partId?: string;
  /** Absent when the whole part was given. */
  sectionId?: string;
  pageFrom?: number;
  pageTo?: number;
  /** `schema.view`. */
  viewName?: string;
  /** Of SQL files and query history: statements that show it, and distinct ones. */
  statements?: number;
  fingerprints?: number;
  /** ISO 8601, when the statements say when they ran. */
  lastSeen?: string;
}

export const MAX_PROVENANCE_ENTRIES = 10;

export type ProvenanceState = Pick<AgentStateType, 'usage' | 'calls' | 'sources' | 'tableProfiles'>;

const sectionEntry = ({ targets: _targets, ...entry }: GivenSection): ProvenanceEntry => entry;

/**
 * The sources of claims, each once. Of a source with several claims about the
 * element the highest counts: one statement can hold all of them.
 */
function usageEntries(usage: readonly ObservedUsage[]): ProvenanceEntry[] {
  const entries = new Map<string, ProvenanceEntry>();
  for (const { sourceKind, sourceRef, statements, fingerprints, lastSeen } of usage.flatMap((u) => u.sources)) {
    const key = JSON.stringify([sourceKind, sourceRef]);
    if (sourceKind === 'view') {
      entries.set(key, { kind: 'view', viewName: sourceRef });
      continue;
    }
    const known = entries.get(key);
    const seen = [known?.lastSeen, lastSeen?.toISOString()].filter((d): d is string => !!d).sort().pop();
    entries.set(key, {
      kind: sourceKind,
      ...(sourceKind === 'sql_file' ? { partId: sourceRef } : {}),
      statements: Math.max(known?.statements ?? 0, statements),
      fingerprints: Math.max(known?.fingerprints ?? 0, fingerprints),
      ...(seen ? { lastSeen: seen } : {}),
    });
  }
  return [...entries.values()];
}

/** The entries, each once, at most ten. A SQL file with counts says more than the same file without. */
function limited(entries: readonly ProvenanceEntry[]): ProvenanceEntry[] {
  const counted = new Set(entries.filter((e) => e.kind === 'sql_file' && e.statements !== undefined).map((e) => e.partId));
  const kept = entries.filter((e) => e.kind !== 'sql_file' || e.statements !== undefined || !counted.has(e.partId));
  const once = [...new Map(kept.map((e) => [JSON.stringify(e), e])).values()];
  // Many sections of a large file can name one table: they do not push out what SQL and the data say
  const others = once.filter((e) => !e.sectionId).length;
  const room = Math.max(MAX_PROVENANCE_ENTRIES - others, MAX_PROVENANCE_ENTRIES / 2);
  const sections = new Set(once.filter((e) => e.sectionId).slice(0, room));
  return once.filter((e) => !e.sectionId || sections.has(e)).slice(0, MAX_PROVENANCE_ENTRIES);
}

const names = (section: GivenSection, table: CallTable, column?: string): boolean =>
  section.targets.some((t) => isSameTable(t, table) && (column === undefined || t.column?.toLowerCase() === column.toLowerCase()));

/** The pairs of columns a join compares, the same for both directions and any order. */
const joinKey = (a: string, aColumns: readonly string[], b: string, bColumns: readonly string[]): string =>
  JSON.stringify(aColumns.map((c, i) => [JSON.stringify([a, c]), JSON.stringify([b, bColumns[i]])].sort()).sort());

/**
 * The rows of a generation run with their provenance. `document` is the one
 * the rows are about; a rejected relationship or metric has its own fragment.
 */
export function withProvenance(rows: GenerationElementRow[], document: unknown, state: ProvenanceState): GenerationElementRow[] {
  const datasets = (definitionOf(document)?.datasets ?? []) as OSIDataset[];
  const usage = state.usage ?? [];
  const calls: readonly GivenCall[] = state.calls ?? [];
  const byName = new Map(datasets.map((dataset) => [dataset.name, { dataset, at: callTableOf(dataset, state.sources), table: evidenceTableOf(dataset, state.sources) }]));
  const fragments = new Map(extractElements(document).map((e) => [`${e.kind}:${e.key}`, e]));
  const profileOf = byDataset(datasets, state.tableProfiles ?? [], new TableKeys(datasets));
  const tables = usageByTable(usage);
  const usageOf = (name: string) => {
    const table = byName.get(name)?.table;
    return table ? tables.get(tableId({ ...table, table: table.name })) : undefined;
  };
  const joins = new Map<string, ObservedUsage[]>();
  for (const u of usage) {
    if (u.kind !== 'join') continue;
    const [a, b]: ClaimTable[] = u.subject.tables;
    const key = joinKey(tableId(a), a.columns, tableId(b), b.columns);
    joins.set(key, [...(joins.get(key) ?? []), u]);
  }
  const claimsOfMetric = metricMatcher(datasets, state.sources, usage);

  /** What the calls of a step about all of these tables were given. */
  const given = (steps: readonly GivenCall['step'][], about: readonly CallTable[]): GivenSection[] =>
    calls.filter((c) => steps.includes(c.step) && about.every((t) => c.tables.some((own) => isSameTable(own, t)))).flatMap((c) => c.sections);

  /** The sections given to the describe call of a dataset; once for all of its fields. */
  const describedFrom = new Map<string, GivenSection[]>();
  const givenToDescribe = (name: string, at: CallTable): GivenSection[] => {
    const known = describedFrom.get(name) ?? given(['describe_datasets'], [at]).filter((s) => names(s, at));
    describedFrom.set(name, known);
    return known;
  };

  const described = (datasetName: string, field?: Record<string, any>): ProvenanceEntry[] => {
    const known = byName.get(datasetName);
    if (!known?.at) return [];
    const { at, dataset } = known;
    // A computed field has no column, and nothing is known of it by itself
    const column = field ? sourceColumnOf(field) : undefined;
    if (column === null) return [];
    const profile = profileOf(dataset);
    const of = usageOf(datasetName);
    const own = column === undefined ? undefined : profile?.columns.find((c) => c.name.toLowerCase() === column.toLowerCase());
    const used = column === undefined ? (of?.read ? [of.read] : []) : [...(of?.filters.get(column) ?? []), ...(of?.groupings.has(column) ? [of.groupings.get(column)!] : [])];
    return [
      ...givenToDescribe(datasetName, at).filter((s) => names(s, at, column)).map(sectionEntry),
      ...((column === undefined ? profile?.comment : own?.comment) ? [{ kind: 'catalog' as const }] : []),
      ...usageEntries(used),
      ...((column === undefined ? profile && profile.sampledRows !== null : own?.status === 'profiled') ? [{ kind: 'profile' as const }] : []),
    ];
  };

  const joined = (row: GenerationElementRow, r: Record<string, any>): ProvenanceEntry[] => {
    const [from, to] = [byName.get(r.from), byName.get(r.to)];
    if (!from?.at || !to?.at || !Array.isArray(r.from_columns) || !Array.isArray(r.to_columns)) return [];
    const sides = [from.at, to.at];
    const key =
      from.table && to.table
        ? joinKey(
            tableId({ ...from.table, table: from.table.name }),
            sourceColumnsOf(from.dataset, r.from_columns),
            tableId({ ...to.table, table: to.table.name }),
            sourceColumnsOf(to.dataset, r.to_columns),
          )
        : null;
    return [
      ...(row.origin === 'declared' ? [{ kind: 'catalog' as const }] : []),
      ...usageEntries((key && joins.get(key)) || []),
      ...given(['generate_relationships', 'cross_source_relationships'], sides).filter((s) => sides.every((t) => names(s, t))).map(sectionEntry),
      ...(row.evidence.candidateSource === 'proven_unique_column' ? [{ kind: 'profile' as const }] : []),
    ];
  };

  const measured = (row: GenerationElementRow, metric: Record<string, any>): ProvenanceEntry[] => {
    const uses: unknown[] = Array.isArray(row.evidence.datasetsUsed) ? row.evidence.datasetsUsed : [];
    const about = uses.flatMap((name) => byName.get(String(name))?.at ?? []);
    const expression = metric.expression?.dialects?.[0]?.expression;
    return [
      ...usageEntries(typeof expression === 'string' ? claimsOfMetric(expression) : []),
      ...(about.length > 0 ? given(['propose_metrics'], about).filter((s) => about.some((t) => names(s, t))).map(sectionEntry) : []),
    ];
  };

  return rows.map((row) => {
    const element = fragments.get(`${row.kind}:${row.key}`);
    const fragment: Record<string, any> | undefined = row.inModel === false ? row.proposal?.fragment : element?.fragment;
    if (!fragment) return row;
    const entries =
      row.kind === 'dataset'
        ? described(row.key)
        : row.kind === 'field'
          ? described(element?.dataset ?? '', fragment)
          : row.kind === 'relationship'
            ? joined(row, fragment)
            : measured(row, fragment);
    return { ...row, provenance: limited(entries) };
  });
}
