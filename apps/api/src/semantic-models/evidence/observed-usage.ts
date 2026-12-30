/**
 * The claims of a run as generation uses them (#1348, SCE.14): the same claim
 * of several sources is one, with each source beside it, and a table of a
 * claim finds its dataset. Pure.
 *
 * Evidence proposes; the proofs and the dry runs decide. Nothing here changes
 * how a relationship or a metric is checked.
 */
import type { OSIDataset } from '../agent/osi/types';
import { sourceColumnOf } from '../elements/source-columns';
import type { RunSource } from '../sources/run-sources';
import { mergeClaim } from './aggregate';
import { byText, tableId, type ClaimKind, type ClaimSubject, type ClaimTable, type EvidenceClaim, type EvidenceSourceKind, type ExpressionFilter } from './claims';
import { evidenceTableId, evidenceTableOf } from './run-tables';

/** What one source says of a claim. */
export interface UsageSource {
  sourceKind: EvidenceSourceKind;
  /** Context part id or view name; empty for query history. */
  sourceRef: string;
  statements: number;
  fingerprints: number;
  lastSeen: Date | null;
}

/** One claim over all sources of a run. The counts are those that are stored, added up. */
export interface ObservedUsage {
  kind: ClaimKind;
  subject: ClaimSubject;
  subjectHash: string;
  expression: string | null;
  alias: string | null;
  filters: ExpressionFilter[];
  statements: number;
  /** Distinct statements; at least this many, over several sources. */
  fingerprints: number;
  /** Most statements first. */
  sources: UsageSource[];
}

/** How often SQL joins the two sides of a relationship candidate. */
export type JoinUsage = Pick<ObservedUsage, 'statements' | 'fingerprints'>;

/** Most distinct statements first, then most statements. */
export const byUsage = (a: JoinUsage | undefined, b: JoinUsage | undefined): number =>
  (b?.fingerprints ?? 0) - (a?.fingerprints ?? 0) || (b?.statements ?? 0) - (a?.statements ?? 0);

/** The claims, each once, the most used first. */
export function observedUsage(claims: readonly EvidenceClaim[]): ObservedUsage[] {
  const merged = new Map<string, { claim: EvidenceClaim; sources: UsageSource[] }>();
  for (const claim of claims) {
    const key = [claim.kind, claim.subjectHash, claim.expressionHash].join('|');
    const source: UsageSource = {
      sourceKind: claim.sourceKind,
      sourceRef: claim.sourceRef,
      statements: claim.statements,
      fingerprints: claim.fingerprints,
      lastSeen: claim.lastSeen,
    };
    const known = merged.get(key);
    if (!known) merged.set(key, { claim, sources: [source] });
    else {
      known.claim = mergeClaim(known.claim, claim);
      known.sources.push(source);
    }
  }
  return [...merged]
    .sort(([ka, a], [kb, b]) => byUsage(a.claim, b.claim) || byText(ka, kb))
    .map(([, { claim, sources }]) => ({
      kind: claim.kind,
      subject: claim.subject,
      subjectHash: claim.subjectHash,
      expression: claim.expression,
      alias: claim.alias,
      filters: claim.filters,
      statements: claim.statements,
      fingerprints: claim.fingerprints,
      sources: sources.sort((a, b) => b.statements - a.statements || byText(a.sourceKind + a.sourceRef, b.sourceKind + b.sourceRef)),
    }));
}

/**
 * The joins that become relationship candidates: somebody kept them in a view
 * or a SQL file, or at least `minFingerprints` distinct statements ran them.
 */
export const joinsToTry = (usage: readonly ObservedUsage[], minFingerprints: number): ObservedUsage[] =>
  usage.filter((u) => u.kind === 'join' && (u.fingerprints >= minFingerprints || u.sources.some((s) => s.sourceKind !== 'query_history')));

/** A dataset and the names of its fields by the column they read. */
export interface TableDataset<T extends OSIDataset = OSIDataset> {
  dataset: T;
  /** The field names of columns, or null when one of them has no field. */
  fieldsOf(columns: readonly string[]): string[] | null;
}

/** Finds the dataset of a table of a claim. A dataset without a table of its own has none. */
export function datasetsByTable<T extends OSIDataset>(datasets: readonly T[], sources: readonly RunSource[]): (table: Omit<ClaimTable, 'columns'>) => TableDataset<T> | undefined {
  const found = new Map<string, TableDataset<T>>();
  for (const dataset of datasets) {
    const table = evidenceTableOf(dataset, sources);
    if (!table || found.has(evidenceTableId(table))) continue;
    const fields = new Map<string, string>();
    for (const field of dataset.fields ?? []) {
      const column = sourceColumnOf(field);
      if (column !== null && !fields.has(column)) fields.set(column, field.name);
    }
    found.set(evidenceTableId(table), {
      dataset,
      fieldsOf: (columns) => {
        const names = columns.map((c) => fields.get(c));
        return names.every((n) => n !== undefined) ? (names as string[]) : null;
      },
    });
  }
  return (table) => found.get(tableId(table));
}

/** Comparisons of one column that a prompt shows, the most used first. */
const MAX_FILTERS_PER_COLUMN = 5;

/** What SQL does with one table. */
export interface TableUsage {
  /** Statements that read it. */
  read: ObservedUsage | null;
  /** By column. */
  filters: Map<string, ObservedUsage[]>;
  groupings: Map<string, ObservedUsage>;
}

/** The use of each table, by `tableId`. `usage` is in the order of `observedUsage`. */
export function usageByTable(usage: readonly ObservedUsage[]): Map<string, TableUsage> {
  const tables = new Map<string, TableUsage>();
  for (const u of usage) {
    if (u.kind !== 'table_use' && u.kind !== 'filter' && u.kind !== 'grouping') continue;
    const [table] = u.subject.tables;
    const id = tableId(table);
    const of = tables.get(id) ?? { read: null, filters: new Map(), groupings: new Map() };
    tables.set(id, of);
    const [column] = table.columns;
    if (u.kind === 'table_use') of.read = u;
    else if (u.kind === 'grouping') of.groupings.set(column, u);
    else {
      const filters = of.filters.get(column) ?? [];
      if (filters.length < MAX_FILTERS_PER_COLUMN) of.filters.set(column, [...filters, u]);
    }
  }
  return tables;
}
