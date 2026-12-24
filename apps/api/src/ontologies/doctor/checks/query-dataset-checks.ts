/**
 * QDS.9 (#675; docs/research/datasets-from-a-query.md, section 15): the
 * findings about datasets whose source is a query, from what
 * `query-dataset-reader.ts` read. Pure.
 *
 * Two layers: what the query reads and whether it runs is the warehouse; the
 * stored query against the rules, and its result against the fields, is the
 * semantic model. Names, types, codes and counts only: never the query.
 *
 * Identity. A finding about the dataset as a whole carries its cause in the
 * subject (`DoctorSubject.cause`), which is part of the fingerprint: the set of
 * tables that are gone, the reason and the engine's code of a failure, the
 * rules that refuse the query. Another table gone, or another failure, under
 * the same dataset is then another finding: it is new to the alert, and an
 * acknowledgement of the first does not cover it. A finding about one column
 * of the result names that column in its subject, as a table's does.
 */
import type { ColumnInfo, QueryColumn } from '../../../connections/drivers/driver.interface';
import { knectaValue } from '../../../semantic-models/agent/osi/knecta-extensions';
import { classifyTypeChange, isSameType, type TypeChange } from '../../../semantic-models/catalog/type-compatibility';
import { sourceColumnsOf } from '../../../semantic-models/elements/source-columns';
import { fieldColumn } from '../../../semantic-models/regeneration/merge-regeneration';
import type { RelationSource } from '../../../semantic-models/sources/dataset-relation-session';
import type { DependencyIndex } from '../dependency-index';
import {
  doctorSubject,
  emptyAffects,
  type Affects,
  type DoctorCheckResult,
  type DoctorEvidence,
  type DoctorFindingCode,
  type DoctorLayer,
  type DoctorSeverity,
  type DoctorSubject,
  type RawFinding,
} from '../doctor.types';
import { findingCause } from '../fingerprint';
import { queryDatasetsOf, type QueryDatasetReads } from '../query-dataset-reader';
import { renameCandidates } from '../rename-candidates';
import { checkResult, firstNames, sortedNames } from './check-helpers';
import { examinationIncomplete } from './full/examination';

export interface QueryDatasetCheckInput {
  /** The stored document; never changed. */
  model: unknown;
  sources: readonly RelationSource[];
  reads: QueryDatasetReads;
  index: DependencyIndex;
  /** The setting `ontologyDoctor.renameSuggestion.enabled`. */
  renameSuggestion: boolean;
}

export interface QueryDatasetCheckResult {
  warehouse: DoctorCheckResult;
  semanticModel: DoctorCheckResult;
}

/** The read-only session refused a write that the rules did not see (a function that writes). */
export const WRITE_REFUSED = 'write_refused';
/** A reader that cannot open the connections of a dataset query over several (#676) did not run it. */
export const NOT_SUPPORTED_YET = 'query_dataset_not_supported_yet';

const SEVERITY_OF_CHANGE: Record<TypeChange, DoctorSeverity> = { breaking: 'breaking', unknown: 'degraded', compatible: 'info' };
const CHANGES: readonly TypeChange[] = ['breaking', 'unknown', 'compatible'];

/** Reason of a `query_dry_run_inconclusive` finding for a query no check can read. */
const NOT_RUN_REASON: Record<string, string> = {
  several_sources: NOT_SUPPORTED_YET,
  source_unresolved: 'source_unresolved',
  unsupported_engine: 'unsupported_engine',
};

type Obj = Record<string, any>;
const lc = (s: string) => s.trim().toLowerCase();

/** A result column as the type comparison reads a live column. */
const asColumn = (c: QueryColumn): ColumnInfo => ({ name: c.name, dataType: c.dataType, nativeType: c.dataType, isNullable: true, isPrimaryKey: false });
const hasType = (c: QueryColumn) => lc(c.dataType) !== '' && lc(c.dataType) !== 'unknown';

export function runQueryDatasetChecks({ model, sources, reads, index, renameSuggestion }: QueryDatasetCheckInput): QueryDatasetCheckResult {
  const findings: RawFinding[] = [];
  const fragments = new Map(queryDatasetsOf(model, sources).map((d) => [d.name, d as Obj]));
  let ran = 0;
  let compared = 0;
  let untyped = 0;

  for (const read of reads.datasets) {
    const { dataset } = read;
    // A query over several sources (#676) is on none of them: the finding names them all, and the
    // one a table is on where it is about a table
    const where: DoctorEvidence = read.sourceKeys ? { sourceKeys: read.sourceKeys } : sources.length > 1 && read.sourceKey ? { sourceKey: read.sourceKey } : {};
    /** The sources of these tables, in their order; `sourceKey` too when they are all on one. */
    const sourcesOf = (tableSources: readonly string[] | undefined): DoctorEvidence => {
      if (!tableSources || tableSources.length === 0) return {};
      const first = firstNames([...tableSources]);
      const out: DoctorEvidence = { tableSources: first };
      if (new Set(tableSources).size === 1) out.sourceKey = tableSources[0];
      return out;
    };
    const add = (
      code: DoctorFindingCode,
      severity: DoctorSeverity,
      layer: DoctorLayer,
      evidence: DoctorEvidence,
      subject: DoctorSubject = doctorSubject.dataset(dataset),
      affects: Affects = index.impactOfDataset(dataset),
    ) => findings.push({ code, severity, layer, subject, concepts: index.conceptsOf(subject), affects, evidence: { ...evidence, ...where } });

    if (read.refusal) {
      const { kind, rules } = read.refusal;
      if (kind === 'not_read_only') {
        // The first rule is the reason; a table the model's sources do not have is the only one that is no write
        const reason = rules.length > 0 && rules.every((r) => r === 'unknown_table') ? 'query_table_not_in_model' : (rules.find((r) => r !== 'unknown_table') ?? 'query_not_read_only');
        add('query_not_read_only', 'breaking', 'semantic_model', { reason, rules: sortedNames(rules) }, doctorSubject.queryDataset(dataset, findingCause([reason, ...rules])));
      } else if (kind === 'unreadable') {
        add('query_unreadable', 'inconclusive', 'semantic_model', { reason: 'not_parsed' });
      } else {
        add('query_dry_run_inconclusive', 'inconclusive', 'warehouse', { reason: NOT_RUN_REASON[kind] });
      }
      continue;
    }

    if (read.missingTables.length > 0) {
      // One finding for the dataset, whose identity is the set of tables that are gone
      add(
        'query_table_removed',
        'breaking',
        'warehouse',
        { tables: firstNames(read.missingTables), count: read.missingTables.length, existenceConfirmed: read.existenceConfirmed, ...sourcesOf(read.missingSources) },
        // Two sources can hold a table of one name: the source is part of what is gone
        doctorSubject.queryDataset(dataset, findingCause([], read.missingSources ? read.missingTables.map((t, i) => `${read.missingSources![i]}:${t}`) : read.missingTables)),
      );
    }

    const { dryRun } = read;
    if (dryRun.status === 'not_run') continue;
    if (dryRun.status !== 'ok') {
      const engineCode: DoctorEvidence = dryRun.engineCode ? { engineCode: dryRun.engineCode } : {};
      // #676: the table of a query over several sources the outcome is about, with its source, and its column when the outcome names one
      const about: DoctorEvidence = dryRun.input
        ? { tables: [dryRun.input.table], ...sourcesOf([dryRun.input.sourceKey]), ...(dryRun.input.column ? { columns: [dryRun.input.column] } : {}) }
        : {};
      if (dryRun.status === 'inconclusive') {
        // With a missing grant the treatment names the tables the query reads
        add('query_dry_run_inconclusive', 'inconclusive', 'warehouse', {
          reason: dryRun.reason,
          ...engineCode,
          ...(dryRun.reason === 'permission_denied' ? { tables: firstNames(read.reads), ...sourcesOf(read.readSources) } : {}),
          ...about,
        });
      }
      else if (dryRun.reason === 'query_not_read_only') add('query_not_read_only', 'breaking', 'semantic_model', { reason: WRITE_REFUSED }, doctorSubject.queryDataset(dataset, findingCause([WRITE_REFUSED])));
      else {
        add(
          'query_dry_run_failed',
          'breaking',
          'warehouse',
          { reason: dryRun.reason, ...engineCode, tables: firstNames(read.reads), ...sourcesOf(read.readSources), ...about },
          doctorSubject.queryDataset(dataset, findingCause([dryRun.reason, dryRun.engineCode])),
        );
      }
      continue;
    }
    ran += 1;

    // The result against the fields, as the columns of a table are compared
    const fragment = fragments.get(dataset);
    if (!fragment) continue;
    const live = new Map(dryRun.columns.map((c) => [lc(c.name), c]));
    const fields: Obj[] = Array.isArray(fragment.fields) ? fragment.fields.filter((f: unknown) => typeof f === 'object' && f !== null) : [];
    const used = new Set<string>();
    const missing = new Map<string, { fields: string[]; type: string | null }>();
    const changed = new Map<string, { fields: string[]; change: TypeChange; from: string; to: string }>();
    for (const field of fields) {
      const column = fieldColumn(field);
      if (!column || typeof field.name !== 'string') continue;
      used.add(column);
      const stored = knectaValue(field, 'data_type');
      const type = typeof stored === 'string' && stored.trim() !== '' ? stored.trim() : null;
      const at = live.get(column);
      if (!at) {
        const entry = missing.get(column) ?? { fields: [], type };
        entry.fields.push(`${dataset}.${field.name}`);
        entry.type ??= type;
        missing.set(column, entry);
        continue;
      }
      compared += 1;
      if (!type || !hasType(at)) {
        untyped += 1;
        continue;
      }
      if (isSameType(type, asColumn(at))) continue;
      const change = classifyTypeChange(type, asColumn(at));
      const entry = changed.get(column);
      if (!entry) changed.set(column, { fields: [`${dataset}.${field.name}`], change, from: type.toLowerCase(), to: at.dataType });
      else {
        entry.fields.push(`${dataset}.${field.name}`);
        if (CHANGES.indexOf(change) < CHANGES.indexOf(entry.change)) Object.assign(entry, { change, from: type.toLowerCase() });
      }
    }
    // A key that names a column no field reads
    const keyFields = Array.isArray(fragment.primary_key) ? fragment.primary_key.filter((k: unknown): k is string => typeof k === 'string' && k.trim() !== '') : [];
    for (const column of sourceColumnsOf(fragment as never, keyFields).map(lc)) {
      if (!live.has(column) && !missing.has(column)) missing.set(column, { fields: [], type: null });
    }

    const suggested = new Set<string>();
    for (const [column, entry] of missing) {
      const evidence: DoctorEvidence = { fields: sortedNames(entry.fields) };
      if (entry.type) evidence.storedType = entry.type.toLowerCase();
      if (renameSuggestion) {
        const candidates = renameCandidates({ column, dataType: entry.type }, dryRun.columns.map(asColumn), used);
        evidence.renameCandidates = candidates;
        candidates.forEach((c) => suggested.add(c));
      }
      add('query_column_missing', 'breaking', 'semantic_model', evidence, doctorSubject.column(dataset, column), index.impactOfColumn(dataset, column));
    }
    for (const [column, entry] of changed) {
      add(
        'query_column_type_changed',
        SEVERITY_OF_CHANGE[entry.change],
        'semantic_model',
        { fields: sortedNames(entry.fields), storedType: entry.from, liveType: entry.to, change: entry.change },
        doctorSubject.column(dataset, column),
        index.impactOfColumn(dataset, column),
      );
    }
    const added = dryRun.columns.map((c) => c.name).filter((name) => !used.has(lc(name)) && !suggested.has(name));
    if (added.length > 0) {
      add('query_new_column', 'info', 'semantic_model', { count: added.length, columns: firstNames(added) }, doctorSubject.dataset(dataset), emptyAffects());
    }
  }

  // Over the limit: not run, so not healthy
  if (reads.overLimit > 0) findings.push(...examinationIncomplete('warehouse', [{ over_limit: reads.overLimit }]));

  const of = (layer: DoctorLayer) => findings.filter((f) => f.layer === layer);
  return {
    warehouse: checkResult('warehouse', of('warehouse'), { checked: ran, incomplete: reads.overLimit > 0, notes: [] }),
    semanticModel: checkResult('semantic_model', of('semantic_model'), {
      checked: compared,
      incomplete: untyped > 0,
      notes: untyped > 0 ? [`types_not_compared:${untyped}`] : [],
    }),
  };
}
