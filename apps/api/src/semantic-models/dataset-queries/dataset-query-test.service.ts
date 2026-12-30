import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnprocessableEntityException,
  Optional,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { supportsDiscovery } from '../../connections/drivers';
import type { QueryColumn, QueryResult, WarehouseSession } from '../../connections/drivers/driver.interface';
import { classifyThrownDryRunError, classifyWarehouseError, type WarehouseFailure } from '../../connections/drivers/warehouse-error';
import { sourceNotDiscoverable } from '../../connections/source-discoverable';
import type { SqlDialect } from '../../common/sql/sql-analysis';
import { DiscoveryService } from '../../discovery/discovery.service';
import { RateLimiter } from '../../oauth/rate-limiter';
import { compileDenyPatterns } from '../../ontologies/value-index/deny-patterns';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ModelConnections } from '../access/model-connections';
import type { DatasetQueryTestBody } from '../dto/dataset-query-test.dto';
import { definitionOf } from '../elements/element-document';
import {
  isCrossSourceError,
  prepareCrossSourceQuery,
  withCrossSourceRelation,
  type CrossSourceError,
  type PreparedCrossSource,
} from '../sources/cross-source-relation';
import { analyzeDatasetQuery, crossSourceTableName, datasetQueryBody, datasetQueryNameMatch, sensitiveColumnsOfQuery, sourceAlias, type DatasetQueryRead } from '../sources/dataset-query';
import { datasetQueryDialect } from '../sources/dataset-relation';
import { formatDatasetSource } from '../sources/dataset-source';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import type { RunSource } from '../sources/run-sources';
import { ChosenSource, type SourceChoice, SourceChoiceService, databaseToName } from '../sources/source-choice';
import type { DatasetQueryInspection } from './dataset-query-check';
import {
  columnNameProblems,
  inconclusiveCode,
  maskRows,
  nearestName,
  problemOfSqlError,
  statusOf,
  TEST_PROBLEM_CODES,
  type DatasetQueryCheckName,
  type DatasetQueryTestCheck,
  type DatasetQueryTestColumn,
  type DatasetQueryTestProblem,
  type DatasetQueryTestResponse,
  type SentStatement,
} from './dataset-query-test';
import { statementTimeoutSeconds } from '../../common/request-budget';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** Tests per user and minute. */
export const DATASET_QUERY_TEST_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;

/** Tables whose columns are read to suggest a name for an unknown column. */
const MAX_TABLES_FOR_SUGGESTION = 20;

/** What stands before the query in every statement of the test; the query follows on its own lines. */
const RELATION_PREFIX = 'SELECT * FROM (\n';
const COUNT_PREFIX = 'SELECT COUNT(*) AS n FROM (\n';
const RELATION_SUFFIX = '\n) AS q';

type Checks = Record<DatasetQueryCheckName, DatasetQueryTestCheck>;

/** A table the query reads, with the database it is in and the source it is read on. */
type CatalogTable = DatasetQueryRead & { database: string; source: RunSource };

/** The answer while it is put together. */
interface Draft {
  checks: Checks;
  problems: DatasetQueryTestProblem[];
  columns: DatasetQueryTestColumn[];
  reads: DatasetQueryRead[];
  rows: unknown[][];
  rowCount: number | null;
  rowCountReason: DatasetQueryTestResponse['rowCountReason'];
  truncated: boolean;
  readOnlyLogin: DatasetQueryTestResponse['readOnlyLogin'];
  readOnlySession: DatasetQueryTestResponse['readOnlySession'];
  /** #676: only for a query over several sources. */
  inputs?: DatasetQueryTestResponse['inputs'];
  joinMs?: number;
}

const lower = (text: string): string => text.toLowerCase();
const sameTable = (a: { schema: string; table: string }, b: { schema: string; table: string }): boolean =>
  lower(a.schema) === lower(b.schema) && lower(a.table) === lower(b.table);

/** The SQL dialect of an engine with a catalog (the only engines a dataset query runs on); file connections are read by DuckDB. */
function dialectOf(dbType: string | null): SqlDialect {
  if (dbType === 's3' || dbType === 'azure_blob') return 'duckdb';
  return dbType === 'snowflake' || dbType === 'databricks' ? dbType : 'postgresql';
}

/** Runs one more statement in the session of an inspection, on the driver's read-only path, under the same time limit. */
export type InspectionStatement = (sql: string, maxRows: number) => Promise<QueryResult>;

export interface InspectionContext {
  dialect: SqlDialect;
  sources: readonly RunSource[];
}

export interface InspectOptions {
  /** Stop after the read-only rules: nothing connects. */
  rulesOnly?: boolean;
  /** #1325: the source the request chose, resolved by code; see `test`. */
  scope?: ChosenSource | null;
  /**
   * Called inside the read-only session when every step passed, to run further
   * statements over the query (the proof of a key). It handles its own errors.
   */
  withSession?: (run: InspectionStatement, columns: readonly DatasetQueryTestColumn[], context: InspectionContext) => Promise<void>;
}

/** What a request is about, once it may be worked on. */
interface Prepared {
  modelId: string;
  limits: { maxQueryLength: number; testRowLimit: number; testTimeoutSeconds: number };
  denyPatterns: string[];
  datasets: unknown[];
  sources: RunSource[];
  source: RunSource;
  dialect: SqlDialect;
  /**
   * #676: the sources of a query over several, in the order asked for. Such a
   * query is DuckDB SQL (`dialect`), names each table with its source in
   * front, and runs in DuckDB over the rows of its tables; `source` is then
   * the first of them and no statement of the query runs on it.
   */
  cross: RunSource[] | null;
  /** #1325: the database every table has to name (`databaseToName`), or null. */
  database: string | null;
  /** Rows a table of a query over several sources may have (`dataAgent.research.intermediateRowCap`). */
  inputRowCap: number;
}

/**
 * #669: runs the query of a dataset the way a query dataset would be read and
 * tells whether it works, which columns it gives and its first rows. Nothing
 * is stored.
 *
 * Order: the read-only rules, with no connection opened when they refuse;
 * the tables against the live catalog; the columns by a zero-row run; the
 * first rows; the row count. Every statement runs on the driver's read-only
 * path with the time limit of `semanticModel.queryDatasets.testTimeoutSeconds`.
 *
 * Privacy: the rows go into the response and nowhere else. No log line, audit
 * row or error of this service holds the query text, a row value or a message
 * of the database: a failure is a code, a position and a name of the query.
 */
@Injectable()
export class DatasetQueryTestService {
  private readonly logger = new Logger(DatasetQueryTestService.name);
  readonly limiter = new RateLimiter('semantic-model.query-test', DATASET_QUERY_TEST_RATE_LIMIT, RATE_WINDOW_MS);

  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly sources: SemanticModelSourcesService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** Counts one test for the user; 429 `RATE_LIMITED` over 20 per minute. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message: 'Too many query tests; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * `POST /api/semantic-models/:id/dataset-queries/test`.
   *
   * #1325: the query may read a connection the model does not have yet
   * (`body.datasetSource`); it is then tested against the sources the model
   * would have, and none is stored. `scope` is that choice already resolved,
   * for a create that has to run, check and store in the very same source:
   * only code gives it.
   */
  async test(modelId: string, body: DatasetQueryTestBody, person: PersonActor, scope?: ChosenSource | null): Promise<DatasetQueryTestResponse> {
    const userId = person.id;
    const started = Date.now();
    const prepared = await this.prepare(modelId, body, scope, person);
    const { source } = prepared;
    const draft = this.newDraft();

    // 1. The rules, before any connection
    const reads = this.rules(draft, prepared, body.sql);
    const sourceKeys = (prepared.cross ?? [source]).map((s) => s.key);
    // #676: the row cap in force, with every answer about a query over several sources
    const cap = prepared.cross ? { inputRowCap: prepared.inputRowCap } : {};
    if (!reads) return this.finish(draft, { modelId, userId, sourceKeys, started, ...cap });

    // 2. The tables, against the live catalog
    const tables = await this.tablesExist(draft, prepared, reads);
    if (tables) {
      // 3 to 5. Columns, first rows and the row count, in one read-only session
      if (prepared.cross) await this.runAcrossSources(draft, prepared, { sql: body.sql, tables, denyPatterns: prepared.denyPatterns });
      else await this.run(draft, { sql: body.sql, dialect: prepared.dialect, source, tables, limits: prepared.limits, denyPatterns: prepared.denyPatterns });
      if (draft.readOnlySession !== 'not_checked') draft.readOnlyLogin = await this.readOnlyLogin(tables);
    }
    return this.finish(draft, { modelId, userId, sourceKeys, started, ...cap });
  }

  /**
   * #670: steps 1 to 3 of the test for the check of a query dataset: the
   * rules, the tables, and the columns by a zero-row run. No row is read and
   * nothing is audited here: the caller audits what it does, and has checked
   * that the person may use the connections. The same refusals
   * as the test (403 `QUERY_DATASETS_DISABLED`, 422 `QUERY_TOO_LONG` and the
   * source codes).
   */
  async inspect(modelId: string, body: DatasetQueryTestBody, options: InspectOptions = {}): Promise<DatasetQueryInspection> {
    const started = Date.now();
    const prepared = await this.prepare(modelId, body, options.scope);
    const { source } = prepared;
    const draft = this.newDraft();
    const reads = this.rules(draft, prepared, body.sql);
    if (reads && !options.rulesOnly) {
      const tables = await this.tablesExist(draft, prepared, reads);
      const { withSession } = options;
      if (tables && prepared.cross) {
        await this.runAcrossSources(draft, prepared, {
          sql: body.sql,
          tables,
          denyPatterns: [],
          columnsOnly: true,
          after: withSession && ((run, columns) => withSession(run, columns, { dialect: prepared.dialect, sources: prepared.sources })),
        });
      } else if (tables) {
        await this.run(draft, {
          sql: body.sql,
          dialect: prepared.dialect,
          source,
          tables,
          limits: prepared.limits,
          denyPatterns: [],
          columnsOnly: true,
          after: withSession && ((run, columns) => withSession(run, columns, { dialect: prepared.dialect, sources: prepared.sources })),
        });
      }
    }
    const checks = [draft.checks.read_only, draft.checks.tables_exist, draft.checks.runs, draft.checks.column_names];
    // With the rules alone, the status says what they found: the other steps were not asked for
    const status = options.rulesOnly && reads ? 'inconclusive' : statusOf(checks);
    const codes = checks.filter((c) => c.code).map((c) => `${c.name}:${c.code}`);
    this.logger.log(
      `Inspected a dataset query on semantic model ${modelId}${options.rulesOnly ? ' (rules only)' : ''}: ${status}` +
        `${codes.length ? ` (${codes.join(', ')})` : ''}, ${draft.columns.length} columns, ${Date.now() - started} ms`,
    );
    return {
      status,
      checks,
      problems: draft.problems,
      columns: draft.columns.map(({ name, dataType }) => ({ name, dataType })),
      sourceKey: source.key,
      sourceKeys: (prepared.cross ?? [source]).map((s) => s.key),
      readOnlySession: draft.readOnlySession,
    };
  }

  /**
   * 403 `QUERY_DATASETS_DISABLED` while `semanticModel.queryDatasets.enabled`
   * is off. For an authoring path that may answer without running anything
   * (a remembered answer, #673): the switch holds there too.
   */
  async assertEnabled(): Promise<void> {
    const settings = await this.systemSettingsService.getSettings();
    if (!resolveSemanticModelSettings(settings.semanticModel).queryDatasets.enabled) throw queryDatasetsDisabled();
  }

  /** The switch, the length limit, the model and the one source: whatever refuses a request before it is looked at. */
  private async prepare(modelId: string, body: DatasetQueryTestBody, scope?: ChosenSource | null, person?: PersonActor): Promise<Prepared> {
    const settings = await this.systemSettingsService.getSettings();
    const limits = resolveSemanticModelSettings(settings.semanticModel).queryDatasets;
    if (!limits.enabled) throw queryDatasetsDisabled();
    const sql = body.sql;
    if (sql.length > limits.maxQueryLength) {
      throw new UnprocessableEntityException({
        code: 'QUERY_TOO_LONG',
        message: `The query is longer than ${limits.maxQueryLength} characters`,
        details: { length: sql.length, maxQueryLength: limits.maxQueryLength },
      });
    }

    const model = await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: { id: true, status: true, model: true } });
    if (!model) throw itemNotFound('semantic_model', modelId);
    assertModelNotDeleting(model);
    const modelSources: RunSource[] = scope ? [] : await this.sources.sourcesOf(model.id);
    const chosen = scope ?? (body.datasetSource ? await this.choose(modelSources, body.datasetSource, person) : null);
    const sources = chosen?.sources ?? modelSources;
    // A chosen source is the only one the query reads: it is never combined with others
    const cross = chosen ? null : this.sourcesOfCrossQuery(sources, body.sourceKeys);
    const source = chosen ? chosen.source : cross ? cross[0] : this.sourceOf(sources, body.sourceKeys);
    // Without a person it is code that checks a dataset, and has asked already
    if (person) await this.connections.assertMayRead(person, cross ?? [source]);
    for (const s of cross ?? [source]) {
      if (!s.dbType || !supportsDiscovery(s.dbType) || (cross && !datasetQueryDialect(s.dbType))) throw sourceNotDiscoverable(s.connectionId, 'no_discovery');
    }
    const datasets = definitionOf(model.model)?.datasets;
    return {
      modelId,
      limits,
      denyPatterns: resolveDataAgentSettings(settings.dataAgent).valueIndex.denyPatterns,
      datasets: Array.isArray(datasets) ? datasets : [],
      sources,
      source,
      dialect: cross ? 'duckdb' : dialectOf(source.dbType),
      cross,
      database: databaseToName(chosen),
      inputRowCap: resolveDataAgentSettings(settings.dataAgent).research.intermediateRowCap,
    };
  }

  /** Only a test takes a `datasetSource`: code that checks a dataset resolves it first and gives the `scope`. */
  private choose(sources: RunSource[], choice: SourceChoice, person: PersonActor | undefined): Promise<ChosenSource> {
    if (!person) throw new Error('A query on a chosen source was asked for without a person');
    return this.sourceChoice.choose(sources, choice, person);
  }

  private newDraft(): Draft {
    return {
      checks: {
        read_only: { name: 'read_only', outcome: 'not_run' },
        tables_exist: { name: 'tables_exist', outcome: 'not_run' },
        runs: { name: 'runs', outcome: 'not_run' },
        column_names: { name: 'column_names', outcome: 'not_run' },
      },
      problems: [],
      columns: [],
      reads: [],
      rows: [],
      rowCount: null,
      rowCountReason: null,
      truncated: false,
      readOnlyLogin: 'unknown',
      readOnlySession: 'not_checked',
    };
  }

  /** Step 1: the rules, before any connection. The tables the query reads, or null when the rules refuse it. */
  private rules(draft: Draft, prepared: Prepared, sql: string): DatasetQueryRead[] | null {
    const analysis = analyzeDatasetQuery(sql, prepared.dialect, {
      maxQueryLength: prepared.limits.maxQueryLength,
      sources: prepared.sources,
      sourceKeys: (prepared.cross ?? [prepared.source]).map((s) => s.key),
      datasets: prepared.datasets,
      ...(prepared.cross ? { crossSource: true } : {}),
    });
    draft.reads = analysis.reads;
    if (!analysis.ok) {
      draft.problems = analysis.problems.map((p) => ({ ...p }));
      // A table the rules cannot place is a table problem; anything else is a read-only problem
      const other = analysis.problems.find((p) => p.code !== TEST_PROBLEM_CODES.unknownTable);
      if (other) {
        this.fail(draft, 'read_only', other.code);
      } else {
        draft.checks.read_only.outcome = 'passed';
        this.fail(draft, 'tables_exist', TEST_PROBLEM_CODES.unknownTable);
      }
      return null;
    }
    draft.checks.read_only.outcome = 'passed';
    return this.readsAskedDatabase(draft, prepared, sql, analysis.reads) ? analysis.reads : null;
  }

  /**
   * #1325: whether every table is in the database the request asked for, when
   * the source covers all of its connection. A table of another database is
   * `unknown_table`; one that names none leaves the check open, since the
   * stored dataset could be read in any database. Neither connects.
   */
  private readsAskedDatabase(draft: Draft, prepared: Prepared, sql: string, reads: readonly DatasetQueryRead[]): boolean {
    const { database } = prepared;
    if (database === null) return true;
    const same = datasetQueryNameMatch(sql, prepared.dialect);
    const elsewhere = reads.filter((read) => read.database && !same(read.database, database));
    if (elsewhere.length > 0) {
      draft.problems.push(...elsewhere.map((read) => ({ code: TEST_PROBLEM_CODES.unknownTable, table: formatDatasetSource(read) })));
      this.fail(draft, 'tables_exist', TEST_PROBLEM_CODES.unknownTable);
      return false;
    }
    if (reads.every((read) => read.database)) return true;
    this.inconclusive(draft, 'tables_exist', 'database_unknown');
    return false;
  }

  // ─── The source ────────────────────────────────────────────────────────────

  /** #676: the sources of a query that names two or more; null for a query over one. 422 `SOURCE_NOT_FOUND` for a key the model lacks. */
  private sourcesOfCrossQuery(sources: readonly RunSource[], sourceKeys: readonly string[] | undefined): RunSource[] | null {
    const keys = [...new Set(sourceKeys ?? [])];
    if (keys.length < 2) return null;
    return keys.map((key) => {
      const source = sources.find((s) => s.key === key);
      if (!source) {
        throw new UnprocessableEntityException({
          code: 'SOURCE_NOT_FOUND',
          message: 'The semantic model has no source with that key',
          details: { sourceKey: key },
        });
      }
      return source;
    });
  }

  /** The one source a query over one source reads. */
  private sourceOf(sources: readonly RunSource[], sourceKeys: readonly string[] | undefined): RunSource {
    const keys = [...new Set(sourceKeys ?? [])];
    if (keys.length === 1) {
      const source = sources.find((s) => s.key === keys[0]);
      if (!source) {
        throw new UnprocessableEntityException({
          code: 'SOURCE_NOT_FOUND',
          message: 'The semantic model has no source with that key',
          details: { sourceKey: keys[0] },
        });
      }
      return source;
    }
    if (sources.length !== 1) {
      throw new UnprocessableEntityException({
        code: 'SOURCE_REQUIRED',
        message:
          sources.length === 0
            ? 'The semantic model has no source to run the query on'
            : 'The semantic model has several sources: say which one the query reads',
        details: { sourceKeys: sources.map((s) => s.key) },
      });
    }
    return sources[0];
  }

  // ─── Step 2: the catalog ───────────────────────────────────────────────────

  /**
   * Checks every table the query reads against the live catalog. Returns the
   * tables when all exist; otherwise the check has failed (`unknown_table`,
   * with the nearest table name of the schema) or could not run.
   */
  private async tablesExist(draft: Draft, prepared: Prepared, reads: readonly DatasetQueryRead[]): Promise<CatalogTable[] | null> {
    const tables: CatalogTable[] = [];
    for (const read of reads) {
      // A query over several sources names the source of each table; over one, it is that one
      const source = prepared.cross ? prepared.cross.find((s) => s.key === read.sourceKey) : prepared.source;
      const database = read.database ?? source?.databaseName;
      if (!source || !database) {
        this.inconclusive(draft, 'tables_exist', 'database_unknown');
        return null;
      }
      tables.push({ ...read, database, source });
    }

    const missing: CatalogTable[] = [];
    try {
      for (const place of new Set(tables.map((t) => JSON.stringify([t.source.key, t.database])))) {
        const wanted = tables.filter((t) => JSON.stringify([t.source.key, t.database]) === place);
        const existing = await this.existingTables(wanted[0].source.connectionId, wanted[0].database, wanted);
        missing.push(...wanted.filter((t) => !existing.some((e) => sameTable(e, t))));
      }
    } catch (error) {
      this.inconclusive(draft, 'tables_exist', inconclusiveCode(classifyThrownDryRunError(error)));
      return null;
    }
    if (missing.length === 0) {
      draft.checks.tables_exist.outcome = 'passed';
      return tables;
    }
    // The name as the query writes it: with its source in front in a query over several
    const written = (table: CatalogTable, name: string): string =>
      prepared.cross
        ? crossSourceTableName(table.source, { database: table.database, schema: table.schema, table: name })
        : formatDatasetSource({ schema: table.schema, table: name });
    for (const table of missing) {
      const suggestion = await this.nearestTable(table);
      draft.problems.push({
        code: TEST_PROBLEM_CODES.unknownTable,
        table: written(table, table.table),
        ...(suggestion ? { suggestion: written(table, suggestion) } : {}),
      });
    }
    this.fail(draft, 'tables_exist', TEST_PROBLEM_CODES.unknownTable);
    return null;
  }

  /** The tables of one database that exist: from the catalog whatever the login was granted, else from the listing. */
  private async existingTables(
    connectionId: string,
    database: string,
    wanted: readonly CatalogTable[],
  ): Promise<{ schema: string; table: string }[]> {
    const access = await this.discovery.listTableAccess(connectionId, database, wanted);
    if (access) return access;
    const existing: { schema: string; table: string }[] = [];
    for (const schema of new Set(wanted.map((t) => t.schema))) {
      const { data } = await this.discovery.listTables(connectionId, database, schema);
      existing.push(...data.map((t) => ({ schema, table: t.name })));
    }
    return existing;
  }

  /** The table of the schema with the nearest name; none when the schema cannot be listed. */
  private async nearestTable(table: CatalogTable): Promise<string | undefined> {
    try {
      const { data } = await this.discovery.listTables(table.source.connectionId, table.database, table.schema);
      return nearestName(
        table.table,
        data.map((t) => t.name),
      );
    } catch {
      return undefined;
    }
  }

  // ─── Steps 3 to 5: the run ─────────────────────────────────────────────────

  private async run(
    draft: Draft,
    input: {
      sql: string;
      dialect: SqlDialect;
      source: RunSource;
      tables: readonly CatalogTable[];
      limits: { testRowLimit: number; testTimeoutSeconds: number };
      denyPatterns: string[];
      /** #670: stop after the zero-row run; no row of the query is read. */
      columnsOnly?: boolean;
      /** #670: further statements in the same session, once the columns are known. */
      after?: (run: InspectionStatement, columns: readonly DatasetQueryTestColumn[]) => Promise<void>;
    },
  ): Promise<void> {
    const { sql, source, tables, limits } = input;
    const body = datasetQueryBody(sql, input.dialect);
    const bodyStart = Math.max(0, sql.search(/\S/));
    const sent = (prefix: string, suffix: string): SentStatement => ({
      text: `${prefix}${body}${suffix}`,
      prefixLength: prefix.length,
      bodyStart,
      bodyLength: body.length,
    });
    const describe = sent(RELATION_PREFIX, `${RELATION_SUFFIX} LIMIT 0`);
    const first = sent(RELATION_PREFIX, `${RELATION_SUFFIX} LIMIT ${limits.testRowLimit + 1}`);
    const count = sent(COUNT_PREFIX, RELATION_SUFFIX);
    const database = source.databaseName ?? tables[0]?.database;

    let session: WarehouseSession;
    try {
      session = await this.discovery.openReadOnlySession(source.connectionId, database ?? undefined, {
        statementTimeoutMs: statementTimeoutSeconds(limits.testTimeoutSeconds) * 1000,
      });
    } catch (error) {
      this.inconclusive(draft, 'runs', inconclusiveCode(classifyThrownDryRunError(error)));
      return;
    }
    try {
      draft.readOnlySession = session.readOnlySession ? 'in_place' : 'not_offered';

      // 3. Columns and types: a zero-row run
      let described: QueryColumn[] | null = null;
      if (session.describe) {
        try {
          described = await session.describe(describe.text);
        } catch (error) {
          await this.statementFailed(draft, error, sql, describe, tables);
          return;
        }
        if (!this.columnNamesPass(draft, described.map((c) => c.name))) {
          // The query runs, but its columns cannot become fields: no row is read
          draft.checks.runs.outcome = 'passed';
          draft.columns = this.columnsOf(described, tables, []);
          return;
        }
      }

      if (input.columnsOnly) {
        let columns = described;
        if (!columns) {
          // No engine metadata: the names of an empty result are all there is
          let empty: QueryResult;
          try {
            empty = await session.query(describe.text, 1);
          } catch (error) {
            await this.statementFailed(draft, error, sql, describe, tables);
            return;
          }
          draft.checks.runs.outcome = 'passed';
          if (empty.columns.length === 0) {
            this.inconclusive(draft, 'column_names', 'columns_unknown');
            return;
          }
          columns = empty.columns.map((name) => ({ name, dataType: 'unknown' }));
          if (!this.columnNamesPass(draft, empty.columns)) {
            draft.columns = this.columnsOf(columns, tables, []);
            return;
          }
        }
        draft.checks.runs.outcome = 'passed';
        draft.columns = this.columnsOf(columns, tables, []);
        if (input.after) await input.after((text, maxRows) => session.query(text, maxRows), draft.columns);
        return;
      }

      // 4. The first rows
      let result;
      try {
        result = await session.query(first.text, limits.testRowLimit);
      } catch (error) {
        await this.statementFailed(draft, error, sql, first, tables);
        return;
      }
      draft.checks.runs.outcome = 'passed';
      const columns: QueryColumn[] = described ?? result.columns.map((name) => ({ name, dataType: 'unknown' }));
      if (!described) {
        // No engine metadata: the names of the result are all there is, and an empty result has none
        if (result.columns.length === 0) this.inconclusive(draft, 'column_names', 'columns_unknown');
        else if (!this.columnNamesPass(draft, result.columns)) {
          draft.columns = this.columnsOf(columns, tables, []);
          return;
        }
      }
      const deny = compileDenyPatterns(input.denyPatterns);
      // S4: also a column the query derives from a sensitive one (`ssn AS a`), not only one named like it
      const masked = maskRows(columns, result.rows, deny, sensitiveColumnsOfQuery(sql, input.dialect, deny));
      draft.columns = this.columnsOf(columns, tables, masked.hidden);
      draft.rows = masked.rows;
      draft.truncated = result.truncated;

      // 5. The row count, under the same time limit
      try {
        const counted = await session.query(count.text, 1);
        const n = Number(counted.rows[0]?.[0]);
        if (counted.rows.length === 1 && Number.isFinite(n)) {
          draft.rowCount = n;
          draft.truncated = result.truncated || n > draft.rows.length;
        } else {
          draft.rowCountReason = 'unavailable';
        }
      } catch (error) {
        draft.rowCountReason = classifyWarehouseError(error).class === 'timeout' ? 'timeout' : 'unavailable';
      }
    } finally {
      await session.close();
    }
  }

  /**
   * #676, steps 3 to 5 for a query over several sources. Each table is read
   * on its own connection by a statement built in code (read-only path, row
   * cap), the rows are loaded into a locked DuckDB session and the query runs
   * there. A table over the cap: nothing runs and the check is inconclusive.
   * With `columnsOnly` and nothing to run after it, no row is read at all.
   */
  private async runAcrossSources(
    draft: Draft,
    prepared: Prepared,
    input: {
      sql: string;
      tables: readonly CatalogTable[];
      denyPatterns: string[];
      columnsOnly?: boolean;
      after?: (run: InspectionStatement, columns: readonly DatasetQueryTestColumn[]) => Promise<void>;
    },
  ): Promise<void> {
    const { limits } = prepared;
    const cross = prepareCrossSourceQuery(input.sql, prepared.cross!.map((s) => s.key), prepared.sources, { maxQueryLength: limits.maxQueryLength, datasets: prepared.datasets });
    if (!cross.ok) {
      // The rules passed a moment ago: only a source without an engine for this is left
      this.inconclusive(draft, 'runs', cross.reasonCode);
      return;
    }
    try {
      await withCrossSourceRelation(
        this.discovery,
        cross,
        { statementTimeoutMs: statementTimeoutSeconds(limits.testTimeoutSeconds) * 1000, rowCap: prepared.inputRowCap, rows: input.columnsOnly && !input.after ? 'none' : 'all' },
        async (session) => {
          draft.readOnlySession = session.inputsReadOnly ? 'in_place' : 'not_offered';
          draft.inputs = session.inputs;
          try {
            // 3. Columns and types: no row of the result is read
            const columns = await session.columns();
            if (!this.columnNamesPass(draft, columns.map((c) => c.name))) {
              draft.checks.runs.outcome = 'passed';
              draft.columns = this.columnsOf(columns, input.tables, []);
              return;
            }
            if (input.columnsOnly) {
              draft.checks.runs.outcome = 'passed';
              draft.columns = this.columnsOf(columns, input.tables, []);
              if (input.after) await input.after((text, maxRows) => session.query(text, maxRows), draft.columns);
              return;
            }

            // 4. The first rows
            const result = await session.firstRows(limits.testRowLimit);
            draft.checks.runs.outcome = 'passed';
            const deny = compileDenyPatterns(input.denyPatterns);
            const masked = maskRows(columns, result.rows, deny, sensitiveColumnsOfQuery(input.sql, 'duckdb', deny));
            draft.columns = this.columnsOf(columns, input.tables, masked.hidden);
            draft.rows = masked.rows;
            draft.truncated = result.truncated;

            // 5. The row count
            try {
              const n = await session.countRows();
              if (n !== null) {
                draft.rowCount = n;
                draft.truncated = result.truncated || n > draft.rows.length;
              } else {
                draft.rowCountReason = 'unavailable';
              }
            } catch (error) {
              draft.rowCountReason = isCrossSourceError(error) && error.reasonCode === 'timeout' ? 'timeout' : 'unavailable';
            }
          } finally {
            draft.joinMs = session.joinMs();
          }
        },
      );
    } catch (error) {
      if (!isCrossSourceError(error)) throw error;
      this.crossSourceFailed(draft, error, prepared);
    }
  }

  /**
   * A read of a query over several sources failed. Only a refusal of the query
   * itself is a failure; a table over the row cap, a lost connection, the time
   * limit or a missing permission leave the check inconclusive. The error is
   * a code and the name of a table: nothing of a database's message.
   */
  private crossSourceFailed(draft: Draft, error: CrossSourceError, prepared: Prepared): void {
    const source = error.input && prepared.cross?.find((s) => s.key === error.input!.sourceKey);
    const table = error.input && source ? `${sourceAlias(source.key)}.${error.input.table}` : undefined;
    switch (error.reasonCode) {
      case 'query_not_read_only':
        draft.problems.push({ code: TEST_PROBLEM_CODES.writeRefused });
        this.fail(draft, 'read_only', TEST_PROBLEM_CODES.writeRefused);
        return;
      case 'query_table_missing':
        draft.problems.push({ code: TEST_PROBLEM_CODES.unknownTable, ...(table ? { table } : {}) });
        this.fail(draft, 'tables_exist', TEST_PROBLEM_CODES.unknownTable);
        return;
      case 'query_column_missing':
      case 'query_fails':
        // In DuckDB, or a column of a table that went away between the listing and the read
        draft.problems.push({ code: TEST_PROBLEM_CODES.queryFailed, ...(table ? { table } : {}) });
        this.fail(draft, 'runs', TEST_PROBLEM_CODES.queryFailed);
        return;
      case 'input_too_large':
        draft.problems.push({ code: TEST_PROBLEM_CODES.inputTooLarge, ...(table ? { table } : {}) });
        this.inconclusive(draft, 'runs', TEST_PROBLEM_CODES.inputTooLarge);
        return;
      case 'input_type_not_supported':
      case 'permission_denied': {
        // Names the table, and the column where it is known: nothing ran, and nothing was judged
        const code = error.reasonCode === 'permission_denied' ? TEST_PROBLEM_CODES.permissionDenied : TEST_PROBLEM_CODES.inputTypeNotSupported;
        draft.problems.push({ code, ...(table ? { table } : {}), ...(error.input?.column ? { columnName: error.input.column } : {}) });
        this.inconclusive(draft, 'runs', code);
        return;
      }
      default:
        this.inconclusive(draft, 'runs', error.reasonCode);
    }
  }

  /** The `column_names` check; false when a name is empty or used twice. */
  private columnNamesPass(draft: Draft, names: readonly string[]): boolean {
    const problems = columnNameProblems(names);
    if (problems.length === 0) {
      draft.checks.column_names.outcome = 'passed';
      return true;
    }
    draft.problems.push(...problems);
    this.fail(draft, 'column_names', problems[0].code);
    return false;
  }

  private columnsOf(columns: readonly QueryColumn[], tables: readonly CatalogTable[], hidden: readonly boolean[]): DatasetQueryTestColumn[] {
    return columns.map((column, i) => {
      // Only a table the query itself reads, as the engine reported it
      const from = column.fromTable && tables.find((t) => sameTable(t, column.fromTable!));
      return {
        name: column.name,
        dataType: column.dataType,
        ...(from ? { fromTable: formatDatasetSource({ database: from.database, schema: from.schema, table: from.table }) } : {}),
        ...(hidden[i] ? { hidden: true as const } : {}),
      };
    });
  }

  /**
   * A statement of the run failed. Only a refusal of the statement itself is
   * a failure of the query; a lost connection, the time limit or a missing
   * permission leave the check inconclusive.
   */
  private async statementFailed(
    draft: Draft,
    error: unknown,
    sql: string,
    sent: SentStatement,
    tables: readonly CatalogTable[],
  ): Promise<void> {
    const failure: WarehouseFailure = classifyWarehouseError(error);
    if (failure.class === 'read_only') {
      // The drivers' validator refused what the rules let through: nothing reached the database
      draft.problems.push({ code: TEST_PROBLEM_CODES.writeRefused });
      this.fail(draft, 'read_only', TEST_PROBLEM_CODES.writeRefused);
      return;
    }
    if (failure.class !== 'sql') {
      this.inconclusive(draft, 'runs', inconclusiveCode(failure));
      return;
    }
    const problem = problemOfSqlError(error, failure, sql, sent);
    if (problem.code === TEST_PROBLEM_CODES.unknownColumn && problem.columnName) {
      const suggestion = nearestName(problem.columnName, await this.columnNames(tables));
      if (suggestion) problem.suggestion = suggestion;
    }
    draft.problems.push(problem);
    this.fail(draft, 'runs', problem.code);
    // The database's read-only session refused a write: the query is not read-only
    if (problem.code === TEST_PROBLEM_CODES.writeRefused) this.fail(draft, 'read_only', problem.code);
  }

  /** The column names of the tables the query reads, for a suggestion; what cannot be read is left out. */
  private async columnNames(tables: readonly CatalogTable[]): Promise<string[]> {
    const names: string[] = [];
    for (const table of tables.slice(0, MAX_TABLES_FOR_SUGGESTION)) {
      try {
        const { data } = await this.discovery.listColumns(table.source.connectionId, table.database, table.schema, table.table);
        names.push(...data.map((c) => c.name));
      } catch {
        // No suggestion from this table
      }
    }
    return names;
  }

  /** Layer 3: whether the login can only read the tables of the query; `unknown` where the engine cannot tell. */
  private async readOnlyLogin(tables: readonly CatalogTable[]): Promise<DatasetQueryTestResponse['readOnlyLogin']> {
    if (tables.length === 0) return 'unknown';
    try {
      // One answer for the query: a login that can write any of its tables, on any connection, is not read-only
      for (const place of new Set(tables.map((t) => JSON.stringify([t.source.key, t.database])))) {
        const here = tables.filter((t) => JSON.stringify([t.source.key, t.database]) === place);
        const writable = await this.discovery.canWriteTables(here[0].source.connectionId, here[0].database, here);
        if (writable === null) return 'unknown';
        if (writable) return false;
      }
      return true;
    } catch {
      return 'unknown';
    }
  }

  // ─── The answer ────────────────────────────────────────────────────────────

  private fail(draft: Draft, name: DatasetQueryCheckName, code: string): void {
    draft.checks[name] = { name, outcome: 'failed', code };
  }

  private inconclusive(draft: Draft, name: DatasetQueryCheckName, code: string): void {
    draft.checks[name] = { name, outcome: 'inconclusive', code };
  }

  private async finish(
    draft: Draft,
    context: { modelId: string; userId: string; sourceKeys: string[]; started: number; inputRowCap?: number },
  ): Promise<DatasetQueryTestResponse> {
    const checks = [draft.checks.read_only, draft.checks.tables_exist, draft.checks.runs, draft.checks.column_names];
    const status = statusOf(checks);
    const passed = status === 'passed';
    const response: DatasetQueryTestResponse = {
      status,
      checks,
      problems: draft.problems,
      columns: draft.columns,
      reads: draft.reads,
      // Rows only of a query that passed: a dataset cannot be made of any other
      rows: passed ? draft.rows : [],
      rowCount: passed ? draft.rowCount : null,
      rowCountReason: passed ? draft.rowCountReason : null,
      truncated: passed ? draft.truncated : false,
      durationMs: Date.now() - context.started,
      readOnlyLogin: draft.readOnlyLogin,
      readOnlySession: draft.readOnlySession,
      ...(draft.inputs ? { inputs: draft.inputs, joinMs: draft.joinMs ?? 0 } : {}),
      ...(context.inputRowCap !== undefined ? { inputRowCap: context.inputRowCap } : {}),
    };
    const codes = checks.filter((c) => c.code).map((c) => `${c.name}:${c.code}`);
    this.logger.log(
      `Tested a dataset query on semantic model ${context.modelId}: ${status}` +
        `${codes.length ? ` (${codes.join(', ')})` : ''}, ${response.columns.length} columns, ${response.rows.length} rows, ${response.durationMs} ms`,
    );
    await this.audit(context.userId, context.modelId, {
      sourceKeys: context.sourceKeys,
      ...(draft.inputs ? { engine: 'duckdb', inputs: draft.inputs.length, inputRows: draft.inputs.reduce((n, i) => n + i.rows, 0) } : {}),
      status,
      columnCount: response.columns.length,
      rowCount: response.rowCount,
      durationMs: response.durationMs,
    });
    return response;
  }

  /** `semantic_model.dataset_query_tested`: ids, status, counts and duration. Never the query or a value. */
  private async audit(userId: string, modelId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'semantic_model.dataset_query_tested',
          targetType: 'semantic_model',
          targetId: modelId,
          meta: meta as Prisma.InputJsonValue,
        },
      });
    } catch {
      this.logger.warn(`The audit row of a dataset query test on semantic model ${modelId} could not be written`);
    }
  }
}

function queryDatasetsDisabled(): ForbiddenException {
  return new ForbiddenException({ code: 'QUERY_DATASETS_DISABLED', message: 'Datasets from a query are switched off' });
}
