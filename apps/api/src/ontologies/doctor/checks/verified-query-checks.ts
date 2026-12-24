/**
 * OD.5 (#573): the verified-query layer of a check-up. The tables and columns
 * each active query names (from the dependency index) are compared with the
 * live catalog. Pure: no dry run, and no query is changed or disabled. A
 * finding holds the query id and the missing names, never the question, the
 * SQL or the stored error text. Design record:
 * docs/research/ontology-doctor.md, 6.3.
 *
 * A finding must be certain. What cannot be compared gives no finding, a layer
 * note and an `inconclusive` layer; the full examination dry-runs it.
 */
import { definitionOf } from '../../../semantic-models/elements/element-document';
import { databaseOfSource } from '../../../semantic-models/sources/dataset-source';
import type { DependencyIndex, VerifiedQueryReferences, VerifiedQueryTable } from '../dependency-index';
import type { QuerySourceDecision } from '../../verified-queries/verified-query-source';
import type { DoctorCatalog, ReadPart } from '../catalog-parts';
import { DoctorCheckResult, DoctorEvidence, DoctorFindingCode, FINDING_CATALOGUE, RawFinding, doctorSubject, emptyAffects } from '../doctor.types';
import { checkResult, mergeCheckResults, sortedNames } from './check-helpers';

/**
 * The part of the catalog read (`CatalogResult`, OD.4) these checks use.
 * Tables are lower-case `schema.table`. A table that is in neither list was
 * not read (unreadable, or outside the model), so it is unknown.
 */
export interface VerifiedQueryCatalog {
  engineSupported: boolean;
  connectionAvailable: boolean;
  /** The columns of every model table that was read. */
  tables: ReadonlyMap<string, readonly { name: string }[]>;
  missingTables: readonly string[];
  /** False: a missing table may exist without a grant. */
  missingIsCertain: boolean;
  /** Columns that exist and the login may not read, in any letter case. */
  hiddenColumns: ReadonlyMap<string, readonly string[]>;
}

/** A stored query as the check needs it; its SQL is read through the index only. */
export interface VerifiedQueryRow {
  id: string;
  /** `active` or `disabled`. */
  status: string;
  /** Whether `last_validation_error` is set; its text stays out of the Doctor. */
  hasValidationError: boolean;
  /** Where it runs, for a model with several sources; absent with one. */
  decision?: Pick<QuerySourceDecision, 'status'>;
}

export interface VerifiedQueryCheckInput {
  /** The stored document; never changed. */
  model: unknown;
  /** The database the catalog was read from. */
  databaseName: string;
  /** Null when it was not read. */
  catalog: VerifiedQueryCatalog | null;
  index: DependencyIndex;
  queries: readonly VerifiedQueryRow[];
}

/** System columns, which no catalog lists. */
const SYSTEM_COLUMN = /^(ctid|xmin|xmax|cmin|cmax|tableoid|oid|rowid|filename|file_row_number|file_index|metadata\$.*|\$\d+)$/;

/**
 * Unqualified names that a parser may read as a column and that are none:
 * functions written without parentheses, and date parts (`DATEDIFF(d, a, b)`).
 */
const MAYBE_NO_COLUMN = new Set([
  'current_schema', 'current_role', 'current_catalog', 'current_database', 'current_warehouse', 'current_account',
  'y', 'yr', 'yrs', 'q', 'qtr', 'qtrs', 'mon', 'mons', 'w', 'wk', 'woy', 'wy', 'week_iso', 'weekiso', 'weekofyear', 'weekofyeariso',
  'yearofweek', 'yearofweekiso', 'isoyear', 'isodow', 'd', 'dow', 'dw', 'doy', 'dy', 'dayofweekiso', 'dayofweek_iso', 'day_of_week', 'day_of_year',
  'h', 'hr', 'hrs', 'm', 'min', 'mins', 's', 'sec', 'secs', 'us', 'usec', 'usecs', 'microseconds', 'ns', 'nsec', 'nanosec', 'nanoseconds',
  'epoch_second', 'epoch_seconds', 'epoch_millisecond', 'epoch_milliseconds', 'epoch_microsecond', 'epoch_microseconds', 'epoch_nanosecond',
  'epoch_nanoseconds', 'decade', 'century', 'millennium', 'timezone', 'timezone_hour', 'timezone_minute',
]);

const lowerSet = (names: Iterable<string>) => new Set([...names].map((n) => n.toLowerCase()));

/** Compares the references of a query with the catalog. */
class CatalogComparison {
  private readonly columns = new Map<string, Set<string>>();
  private readonly hidden = new Map<string, Set<string>>();
  private readonly missing: Set<string>;
  /** The database a dataset's source names, where it names one. */
  private readonly databaseOf = new Map<string, string>();

  constructor(
    model: unknown,
    private readonly databaseName: string,
    catalog: VerifiedQueryCatalog,
  ) {
    for (const [table, columns] of catalog.tables) this.columns.set(table, lowerSet(columns.map((c) => c.name)));
    for (const [table, columns] of catalog.hiddenColumns) this.hidden.set(table, lowerSet(columns));
    this.missing = new Set(catalog.missingIsCertain ? catalog.missingTables : []);
    const datasets: unknown = definitionOf(model)?.datasets;
    for (const ds of Array.isArray(datasets) ? datasets : []) {
      if (typeof ds?.name !== 'string' || typeof ds.source !== 'string') continue;
      const database = databaseOfSource(ds.source)?.toLowerCase();
      if (database) this.databaseOf.set(ds.name, database);
    }
  }

  compare(refs: VerifiedQueryReferences): { missingTables: string[]; missingColumns: string[]; complete: boolean } {
    let complete = refs.complete;
    const missingTables: string[] = [];
    for (const t of refs.tables) {
      const state = this.stateOf(t);
      if (state === 'missing') missingTables.push(t.catalogKey!);
      if (state === 'unknown') complete = false;
    }
    const missingColumns: string[] = [];
    for (const c of refs.columns) {
      const name = c.column.toLowerCase();
      // Otherwise the table is the finding, or it could not be compared
      if (this.stateOf(c) !== 'read' || SYSTEM_COLUMN.test(name)) continue;
      // An unqualified name may belong to any table of the query
      const found = (c.qualified ? [c] : refs.tables).map((t) => this.columnIn(t, name));
      if (found.includes('yes')) continue;
      if (found.includes('unknown') || (!c.qualified && MAYBE_NO_COLUMN.has(name))) complete = false;
      else missingColumns.push(`${c.catalogKey}.${name}`);
    }
    return { missingTables: sortedNames(missingTables), missingColumns: sortedNames(missingColumns), complete };
  }

  /** `unknown` for a table that was not read, may exist without a grant, or is in another database. */
  private stateOf(t: VerifiedQueryTable): 'read' | 'missing' | 'unknown' {
    if (t.catalogKey === null || !(t.databases ?? []).every((db) => this.isReadDatabase(db, t.datasets))) return 'unknown';
    if (this.columns.has(t.catalogKey)) return 'read';
    return this.missing.has(t.catalogKey) ? 'missing' : 'unknown';
  }

  private isReadDatabase(database: string, datasets: string[]): boolean {
    return database === this.databaseName.trim().toLowerCase() || datasets.some((d) => this.databaseOf.get(d) === database);
  }

  private columnIn(t: VerifiedQueryTable, column: string): 'yes' | 'no' | 'unknown' {
    if (this.stateOf(t) !== 'read') return 'unknown';
    if (this.columns.get(t.catalogKey!)?.has(column)) return 'yes';
    return this.hidden.get(t.catalogKey!)?.has(column) ? 'unknown' : 'no';
  }
}

/** A catalog that knows no table: a query compared with it is "not compared". */
const NOTHING_READ: VerifiedQueryCatalog = {
  engineSupported: true,
  connectionAvailable: true,
  tables: new Map(),
  missingTables: [],
  missingIsCertain: false,
  hiddenColumns: new Map(),
};

/** Note of the queries the catalog comparison left out; a full examination that dry-runs every query drops it. */
export const QUERIES_NOT_COMPARED = 'queries_not_compared';

/** Every query against the part of the catalog that its tables are in. With one part this is `runVerifiedQueryChecks` over it. */
export function runSourceQueryChecks({ catalog, ...input }: Omit<VerifiedQueryCheckInput, 'catalog' | 'databaseName'> & { catalog: DoctorCatalog }): DoctorCheckResult {
  const { parts } = catalog;
  if (parts.length === 1 && parts[0].scope === null) {
    return runVerifiedQueryChecks({ ...input, databaseName: parts[0].databaseName, catalog: parts[0].catalog });
  }
  const byPart = new Map<ReadPart | null, VerifiedQueryRow[]>();
  for (const q of input.queries) {
    const datasets = new Set((input.index.referencesOfVerifiedQuery(q.id)?.tables ?? []).flatMap((t) => t.datasets));
    const found = parts.filter((p) => p.datasets.some((d) => datasets.has(d)));
    const part = found.length === 1 ? found[0] : null;
    byPart.set(part, [...(byPart.get(part) ?? []), q]);
  }
  const results = [...byPart].map(([part, queries]) =>
    runVerifiedQueryChecks({ ...input, queries, databaseName: part?.databaseName ?? '', catalog: part?.catalog ?? NOTHING_READ }),
  );
  return results.length > 0 ? results.reduce(mergeCheckResults) : runVerifiedQueryChecks({ ...input, databaseName: '', catalog: NOTHING_READ });
}

export function runVerifiedQueryChecks({ model, databaseName, catalog, index, queries }: VerifiedQueryCheckInput): DoctorCheckResult {
  const findings: RawFinding[] = [];
  const add = (code: DoctorFindingCode, id: string, evidence: DoctorEvidence) => {
    const subject = doctorSubject.verifiedQuery(id);
    findings.push({
      code,
      severity: FINDING_CATALOGUE[code].defaultSeverity,
      layer: 'verified_queries',
      subject,
      concepts: index.conceptsOf(subject),
      affects: emptyAffects(),
      evidence,
    });
  };

  for (const q of queries) if (q.status === 'disabled' && q.hasValidationError) add('verified_query_disabled', q.id, {});

  const active = queries.filter((q) => q.status === 'active');
  if (!catalog?.engineSupported || !catalog.connectionAvailable) {
    return checkResult('verified_queries', findings, {
      checked: 0,
      // Without an active query there is nothing to compare, so nothing is left out
      incomplete: active.length > 0,
      notes: active.length > 0 ? [`queries_catalog_unread:${active.length}`] : [],
    });
  }

  const comparison = new CatalogComparison(model, databaseName, catalog);
  let unreadSql = 0;
  let notCompared = 0;
  for (const q of active) {
    const refs = index.referencesOfVerifiedQuery(q.id);
    if (!refs) {
      // It runs on no one source of the model, or on one that cannot be told: its SQL is not at fault
      if (q.decision && q.decision.status !== 'source') notCompared += 1;
      else unreadSql += 1;
      continue;
    }
    const { missingTables, missingColumns, complete } = comparison.compare(refs);
    if (missingTables.length > 0 || missingColumns.length > 0) add('verified_query_will_fail', q.id, { missingTables, missingColumns });
    else if (!complete) notCompared += 1;
  }

  const notes: string[] = [];
  if (unreadSql > 0) notes.push(`queries_sql_unread:${unreadSql}`);
  if (notCompared > 0) notes.push(`${QUERIES_NOT_COMPARED}:${notCompared}`);
  return checkResult('verified_queries', findings, {
    checked: active.length - unreadSql - notCompared,
    incomplete: notes.length > 0,
    notes,
  });
}
