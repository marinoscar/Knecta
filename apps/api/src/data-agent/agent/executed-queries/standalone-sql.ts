/**
 * `standaloneSql` of a DuckDB combine query (DA4.20, #353).
 *
 * A combine statement reads the temporary tables `finding_<id>` that hold the
 * rows of earlier findings, so it cannot run on the user's database as it is.
 * When every dependency ran on the same warehouse, untruncated, code builds one
 * statement the user can run there instead: the dependencies' SQL as CTEs
 * named `finding_<id>`, followed by the combine statement. The statement is
 * kept only when a dry run on the warehouse passes (no execution); otherwise
 * `standaloneSql` stays absent and the panel explains that the step ran on
 * combined results.
 *
 * The combine stage itself is #345: it calls `attachStandaloneSql` with its
 * dependencies and a `warehouseDryRun` of the run's connection. Pure apart
 * from the dry-run hook; nothing here logs.
 */
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { shownWarehouseError } from '../../../connections/drivers/warehouse-error';
import { isDatasetStatementRefused } from '../../../semantic-models/sources/dataset-statement';
import type { ExecutedQuery } from './types';

/** One finding the combine statement reads, with the statement that produced its rows. */
export interface CombineDependency {
  /** The finding id: the combine statement reads it as `finding_<findingId>`. */
  findingId: string;
  query: Pick<ExecutedQuery, 'sql' | 'engine' | 'dialect' | 'runnableOnSource' | 'truncated'> & { error?: string };
}

export type StandaloneSqlBuild = { ok: true; sql: string } | { ok: false; reason: string };

const FINDING_ID = /^[A-Za-z0-9_]+$/;
/** Dialects whose CTE bodies may not hold their own WITH or an ORDER BY. */
const STRICT_CTE_DIALECTS = new Set(['sqlserver', 'mssql']);

/** Drops trailing semicolons and whitespace. */
function trimStatement(sql: string): string {
  return sql.trim().replace(/(;\s*)+$/, '').trim();
}

/** Removes `--` and block comments and string literals, for the keyword checks only. */
function codeOnly(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** The `finding_<id>` names a statement reads (lower case). */
export function referencedFindingTables(sql: string): string[] {
  const names = new Set<string>();
  for (const m of codeOnly(sql).matchAll(/\bfinding_([A-Za-z0-9_]+)\b/gi)) names.add(`finding_${m[1]}`.toLowerCase());
  return [...names];
}

/**
 * Builds the standalone statement, or says why it cannot (pure). The statement
 * still needs a dry run on the warehouse (`attachStandaloneSql`).
 */
export function buildStandaloneSql(input: {
  /** The combine statement as it ran on DuckDB. */
  combineSql: string;
  dependencies: CombineDependency[];
  /** Dialect of the run's warehouse (`dialectOf(databaseType)`). */
  warehouseDialect: string;
}): StandaloneSqlBuild {
  const combine = trimStatement(input.combineSql);
  if (!combine) return { ok: false, reason: 'empty combine statement' };
  if (input.dependencies.length === 0) return { ok: false, reason: 'no dependencies' };
  if (input.warehouseDialect === 'duckdb') {
    // A file source: the "warehouse" is DuckDB over files, and finding tables are local to the run
    return { ok: false, reason: 'the source is not a SQL warehouse' };
  }

  const seen = new Set<string>();
  for (const dep of input.dependencies) {
    if (!FINDING_ID.test(dep.findingId)) return { ok: false, reason: `finding id ${dep.findingId} is not a plain name` };
    const name = `finding_${dep.findingId}`.toLowerCase();
    if (seen.has(name)) return { ok: false, reason: `finding ${dep.findingId} listed twice` };
    seen.add(name);
    const q = dep.query;
    if (q.engine !== 'warehouse' || !q.runnableOnSource) return { ok: false, reason: `finding ${dep.findingId} did not run on the warehouse` };
    if (q.dialect !== input.warehouseDialect) return { ok: false, reason: `finding ${dep.findingId} ran on another warehouse` };
    if (q.error !== undefined) return { ok: false, reason: `finding ${dep.findingId} failed` };
    // A truncated finding table holds only the capped rows: the full CTE would give other results
    if (q.truncated) return { ok: false, reason: `finding ${dep.findingId} was truncated` };
    if (!trimStatement(q.sql)) return { ok: false, reason: `finding ${dep.findingId} has no statement` };
  }

  const read = referencedFindingTables(combine);
  if (read.length === 0) return { ok: false, reason: 'the combine statement reads no finding table' };
  const missing = read.filter((n) => !seen.has(n));
  if (missing.length > 0) return { ok: false, reason: `the combine statement reads ${missing.join(', ')}, which is not a dependency` };

  const strict = STRICT_CTE_DIALECTS.has(input.warehouseDialect);
  const ctes: string[] = [];
  for (const dep of input.dependencies) {
    const body = trimStatement(dep.query.sql);
    if (strict) {
      const code = codeOnly(body);
      if (/^\s*WITH\b/i.test(code) || /\bORDER\s+BY\b/i.test(code)) {
        return { ok: false, reason: `finding ${dep.findingId} cannot be a CTE in ${input.warehouseDialect}` };
      }
    }
    ctes.push(`finding_${dep.findingId} AS (\n${body}\n)`);
  }

  // A combine statement with its own WITH: its CTEs follow the finding CTEs in one WITH clause
  const leadingWith = /^\s*WITH\s+/i.exec(codeOnly(combine));
  if (leadingWith) {
    if (/^\s*WITH\s+RECURSIVE\b/i.test(codeOnly(combine))) return { ok: false, reason: 'recursive combine statement' };
    const rest = combine.slice(leadingWith[0].length);
    return { ok: true, sql: `WITH\n${ctes.join(',\n')},\n${rest}` };
  }
  return { ok: true, sql: `WITH\n${ctes.join(',\n')}\n${combine}` };
}

/** Dry run on the warehouse: null when the statement passes, else the error. Never executes it. */
export type WarehouseDryRun = (sql: string) => Promise<string | null>;

/**
 * The warehouse dry run used for `standaloneSql`: the read-only validator and
 * the driver's dry run (`DiscoveryService.validateQuery`), no execution.
 */
export function warehouseDryRun(
  discoveryService: Pick<DiscoveryService, 'validateQuery'>,
  connectionId: string,
  databaseName?: string,
): WarehouseDryRun {
  return async (sql) => {
    try {
      const { data } = await discoveryService.validateQuery(connectionId, sql, databaseName);
      if (!data.ok) return shownWarehouseError({ code: data.code, message: data.error });
      // A statement the driver cannot dry-run is not known to work
      if (data.skipped === true) return 'the dry run was skipped';
      return null;
    } catch (err) {
      return isDatasetStatementRefused(err) ? err.message : shownWarehouseError(err, { opening: true });
    }
  };
}

/**
 * The `standaloneSql` of a combine statement: built, then dry-run on the
 * warehouse. Absent (`standaloneSql` undefined, with the reason) when either
 * step fails. The reason is for tests and metadata, never for logs with SQL.
 */
export async function attachStandaloneSql(
  input: { combineSql: string; dependencies: CombineDependency[]; warehouseDialect: string },
  dryRun: WarehouseDryRun,
): Promise<{ standaloneSql?: string; reason?: string }> {
  const built = buildStandaloneSql(input);
  if (!built.ok) return { reason: built.reason };
  const error = await dryRun(built.sql);
  if (error !== null) return { reason: 'the combined statement failed its dry run on the warehouse' };
  return { standaloneSql: built.sql };
}
