import { Client, QueryConfig, types as pgTypes } from 'pg';
import { onBudgetEnd, throwIfBudgetEnded } from '../../common/request-budget';
import { validateReadOnly } from './read-only-sql';
import {
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  SchemaTableCounts,
  ViewDefinition,
  ViewDefinitionsResult,
  TableAccess,
  TableColumn,
  TableInfo,
  TableSearch,
  TableSearchResult,
  ColumnInfo,
  ForeignKeyInfo,
  SampleDataResult,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  QueryColumn,
  QueryResult,
  QueryValidationResult,
  SessionOptions,
  StatementOptions,
  WarehouseSession,
} from './driver.interface';
import { validationFailure, isDryRunnable, PG_MAX_IDENTIFIER_BYTES, quoteAddress, quoteIdentifier, withStatementErrorPlace } from './query-helpers';

/** Statement timeout for agent SQL, in milliseconds. */
export const PG_STATEMENT_TIMEOUT_MS = 30000;

/** The maintenance database every PostgreSQL server is created with. */
const PG_FALLBACK_DATABASE = 'postgres';

/**
 * The login was accepted but the database cannot be opened: it does not exist
 * (3D000), or the login has no CONNECT privilege on it (42501).
 */
function isDatabaseUnavailable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '3D000' || code === '42501';
}

export interface TableListingRow {
  name: string;
  schema: string;
  type: 'TABLE' | 'VIEW';
  /** bigint as text; negative or null when unknown. */
  estimate: string | null;
  /** Columns the login has a privilege on, as `information_schema.columns` lists them. */
  columnCount?: number | null;
  comment?: string | null;
}

/**
 * CTEs that estimate the rows of partitioned tables; `roots` is the FROM and
 * WHERE of those tables, with `pg_class` columns as `c`. Autovacuum never
 * analyses a partitioned table itself, so its estimate is the sum of its leaf
 * partitions: unknown when one of them is, unless that one is empty.
 */
const partitionedCtes = (roots: string) => `parts AS (
           SELECT c.oid AS root, c.oid AS relid, c.relkind, c.reltuples
           ${roots}
           UNION ALL
           SELECT p.root, c.oid, c.relkind, c.reltuples
           FROM parts p
           JOIN pg_inherits i ON i.inhparent = p.relid
           JOIN pg_class c ON c.oid = i.inhrelid
           WHERE p.relkind = 'p'
         ), leaves AS (
           SELECT root,
                  CASE WHEN reltuples >= 0 THEN reltuples
                       WHEN relkind = 'r' AND pg_relation_size(relid) = 0 THEN 0
                  END AS estimate
           FROM parts WHERE relkind <> 'p'
         ), partitioned AS (
           SELECT root, CASE WHEN count(*) = count(estimate) THEN sum(estimate) END AS estimate
           FROM leaves GROUP BY root
         )`;

/** Row estimate, column count and comment of a relation `c`, with `partitioned` joined as `pt`. */
const TABLE_DETAILS = `CASE WHEN c.relkind = 'p' THEN COALESCE(pt.estimate, NULLIF(c.reltuples, 0))
                     WHEN c.relkind = 'r' THEN c.reltuples
                END::bigint AS estimate,
                (SELECT count(*)::int FROM pg_attribute a
                 WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                   AND (pg_has_role(c.relowner, 'USAGE')
                        OR has_column_privilege(c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES'))) AS "columnCount",
                obj_description(c.oid, 'pg_class') AS comment`;

/**
 * Tables and views of a schema with their row estimates, column counts and
 * comments, in one query.
 * `information_schema.tables` decides what is listed (what the login has a
 * privilege on); `pg_class` gives the estimate.
 */
export function buildListTablesQuery(schema: string): { text: string; values: string[] } {
  return {
    text: `WITH RECURSIVE ${partitionedCtes(`FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = $1 AND c.relkind = 'p'`)}
         SELECT t.table_name::text AS name, t.table_schema::text AS "schema",
                CASE WHEN t.table_type = 'BASE TABLE' THEN 'TABLE' ELSE 'VIEW' END AS type,
                ${TABLE_DETAILS}
         FROM information_schema.tables t
         JOIN pg_namespace n ON n.nspname = t.table_schema
         JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.table_name
         LEFT JOIN partitioned pt ON pt.root = c.oid
         WHERE t.table_schema = $1 AND t.table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY t.table_name`,
    values: [schema],
  };
}

/**
 * The tables and views `listSchemas` and `listTables` list, over all schemas of
 * the database, with `c` and `n` for the relation and its schema (#1342). The
 * privileges are those of `information_schema.tables`, written out: that view
 * joined back to `pg_class` takes some thirty times as long on 20,000 tables.
 */
const VISIBLE_TABLES = `pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relkind IN ('r', 'p', 'v') AND c.relpersistence <> 't'
             AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
             AND has_schema_privilege(n.oid, 'USAGE')
             AND (pg_has_role(c.relowner, 'USAGE')
                  OR has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                  OR has_any_column_privilege(c.oid, 'SELECT, INSERT, UPDATE, REFERENCES'))`;

/** Text as a pattern that finds it anywhere, with every character plain. */
const containsPattern = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * One page of a search over all schemas of a database, and how many tables it
 * matches, in one statement (#1342). The page is chosen from names alone; what
 * is shown of a table is read for the page only. Names sort in the C collation,
 * the same on every server, and the cursor is the last name and schema, which
 * together are unique: no page repeats or skips a table. The text is compared
 * in the collation of the database, so that letters outside ASCII match in
 * either case. Reads one row more than the limit, to tell whether there is one.
 */
export function buildSearchTablesQuery(search: TableSearch): { text: string; values: unknown[] } {
  const [name, schema] = search.after === undefined ? [null, null] : (JSON.parse(search.after) as [string, string]);
  const types = search.types ?? ['TABLE', 'VIEW'];
  return {
    text: `WITH RECURSIVE found AS (
           SELECT c.oid, c.relkind, c.reltuples, c.relowner,
                  c.relname::text COLLATE "C" AS name, n.nspname::text COLLATE "C" AS "schema"
           FROM ${VISIBLE_TABLES}
             AND c.relkind = ANY($1::"char"[])
             AND ($2::text IS NULL OR c.relname::text COLLATE "default" ILIKE $2
                  OR ($3::text IS NULL AND n.nspname::text COLLATE "default" ILIKE $2))
             AND ($3::text IS NULL OR n.nspname = $3
                  OR (lower(n.nspname::text) = lower($3) AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $3)))
             ${search.names ? 'AND lower(c.relname::text COLLATE "default") = ANY(SELECT lower(asked COLLATE "default") FROM unnest($7::text[]) AS asked)' : ''}
         ), page AS (
           SELECT * FROM found
           WHERE $4::text IS NULL OR (lower(name), name, "schema") > (lower($4::text COLLATE "C"), $4::text, $5::text)
           ORDER BY lower(name), name, "schema"
           LIMIT $6
         ), ${partitionedCtes("FROM page c WHERE c.relkind = 'p'")}
         SELECT c.name, c."schema", CASE WHEN c.relkind = 'v' THEN 'VIEW' ELSE 'TABLE' END AS type,
                ${TABLE_DETAILS},
                (SELECT count(*)::int FROM found) AS total
         FROM page c
         LEFT JOIN partitioned pt ON pt.root = c.oid
         ORDER BY lower(c.name), c.name, c."schema"`,
    values: [
      [...(types.includes('TABLE') ? ['r', 'p'] : []), ...(types.includes('VIEW') ? ['v'] : [])],
      search.q ? containsPattern(search.q) : null,
      search.schema ?? null,
      name,
      schema,
      search.limit + 1,
      ...(search.names ? [search.names] : []),
    ],
  };
}

/** `rowCountEstimate` is absent when PostgreSQL has none (a view, a table never analysed: -1). */
export function toTableInfo(row: TableListingRow, database: string): TableInfo {
  const estimate = row.estimate === null ? -1 : Number(row.estimate);
  return {
    name: row.name,
    schema: row.schema,
    database,
    type: row.type,
    ...(estimate >= 0 ? { rowCountEstimate: estimate } : {}),
    ...(typeof row.columnCount === 'number' ? { columnCount: row.columnCount } : {}),
    ...(row.comment?.trim() ? { comment: row.comment } : {}),
  };
}

export class PostgreSQLDriver implements DiscoveryDriver {
  readonly catalogReach = 'database';

  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();
    let client: Client | undefined;

    try {
      client = await this.connectToServer(params, 10000);
      const result = await client.query('SELECT current_database()::text AS database');
      const database: string | undefined = result.rows[0]?.database;
      const message = params.databaseName || !database
        ? 'Connection successful'
        : `Connection successful. No database is set, so Knecta connected to "${database}".`;
      return { success: true, message, latencyMs: Date.now() - start, database };
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    } finally {
      try {
        await client?.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /**
   * A client for work on the server as a whole (test, list databases). With no
   * database set, PostgreSQL opens the one named after the login; when that one
   * cannot be opened, `postgres` is tried. Not for agent SQL: it must never run
   * on a database nobody chose.
   */
  private async connectToServer(params: ConnectionParams, queryTimeoutMs?: number): Promise<Client> {
    try {
      return await this.createClient(params, undefined, queryTimeoutMs);
    } catch (error) {
      if (params.databaseName || !isDatabaseUnavailable(error)) throw error;
      try {
        return await this.createClient(params, PG_FALLBACK_DATABASE, queryTimeoutMs);
      } catch (fallbackError) {
        if (!isDatabaseUnavailable(fallbackError)) throw fallbackError;
        throw new Error(
          `No database is set, and neither the login's default nor "${PG_FALLBACK_DATABASE}" could be opened ` +
            `(${(error as Error).message}; ${(fallbackError as Error).message}). Set a database on the connection.`,
        );
      }
    }
  }

  private async createClient(params: ConnectionParams, database?: string, queryTimeoutMs = 30000): Promise<Client> {
    throwIfBudgetEnded();
    const client = new Client({
      host: params.host,
      port: params.port,
      database: database || params.databaseName || undefined,
      user: params.username || undefined,
      password: params.password || undefined,
      ssl: params.useSsl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 10000,
      query_timeout: queryTimeoutMs,
      types: UTC_TYPES,
    });
    try {
      await client.connect();
    } catch (error) {
      // A login that fails on this side (no password for a server that wants
      // one) leaves the socket open, and the server keeps the half-open login
      // until its authentication timeout. Not awaited: the server may not answer.
      void client.end().catch(() => undefined);
      throw error;
    }
    // A statement of a request that ran out of time is stopped on the server too (#828)
    const keep = onBudgetEnd(() => void stopClient(client));
    if (keep) client.once('end', keep);
    throwIfBudgetEnded();
    return client;
  }

  /**
   * Runs catalog statements of this class, whose text no caller gives, on the
   * session of the pool, which is read-only and already on the database, or on
   * a client of their own.
   */
  private async onClient<T>(session: WarehouseSession | undefined, open: () => Promise<Client>, work: (client: Client) => Promise<T>): Promise<T> {
    if (session instanceof PostgreSQLSession) return work(session.catalogClient);
    const client = await open();
    try {
      return await work(client);
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async listDatabases(params: ConnectionParams, session?: WarehouseSession): Promise<DatabaseInfo[]> {
    return this.onClient(session, () => this.connectToServer(params), async (client) => {
      const result = await client.query(
        `SELECT datname AS name FROM pg_database
         WHERE datistemplate = false AND datallowconn = true
           AND has_database_privilege(oid, 'CONNECT')
         ORDER BY datname`
      );
      return result.rows;
    });
  }

  async listSchemas(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaInfo[]> {
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const result = await client.query(
        `SELECT schema_name AS name
         FROM information_schema.schemata
         WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
         ORDER BY schema_name`
      );
      return result.rows.map(row => ({ name: row.name, database }));
    });
  }

  async listTables(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<TableInfo[]> {
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const result = await client.query<TableListingRow>(buildListTablesQuery(schema));
      return result.rows.map((row) => toTableInfo(row, database));
    });
  }

  /** One statement, whatever the number of schemas. */
  async searchTables(params: ConnectionParams, search: TableSearch, session?: WarehouseSession): Promise<TableSearchResult> {
    const database = search.database ?? params.databaseName;
    if (!database) throw new Error('A search for tables needs a database');
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const { rows } = await client.query<TableListingRow & { total: number }>(buildSearchTablesQuery(search));
      const page = rows.slice(0, search.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => toTableInfo(row, database)),
        next: last && rows.length > search.limit ? JSON.stringify([last.name, last.schema]) : null,
        // Without a row there is none to carry the count: nothing matches, or the pages before this one had it
        ...(last ? { total: last.total } : search.after === undefined ? { total: 0 } : {}),
      };
    });
  }

  async countTables(params: ConnectionParams, database: string, session?: WarehouseSession): Promise<SchemaTableCounts> {
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const { rows } = await client.query<{ schema: string; tables: number }>(
        `SELECT n.nspname::text AS "schema", count(*)::int AS tables
         FROM ${VISIBLE_TABLES}
         GROUP BY n.nspname
         ORDER BY n.nspname`,
      );
      return { schemas: rows };
    });
  }

  /**
   * The views and materialized views of some schemas (#1347): what `pg_views`
   * and `pg_matviews` hold, with a query only for a view the login may select
   * from. The search path is emptied for the statement, because PostgreSQL
   * leaves out the schema of a name that the path finds.
   */
  async listViewDefinitions(
    params: ConnectionParams,
    database: string,
    schemas: readonly string[],
    limit: number,
    session?: WarehouseSession,
  ): Promise<ViewDefinitionsResult> {
    const listed = `SELECT c.oid, n.nspname::text COLLATE "C" AS "schema", c.relname::text COLLATE "C" AS name,
                           has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT') AS readable
                    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE c.relkind IN ('v', 'm') AND c.relpersistence <> 't' AND n.nspname = ANY($1::text[])`;
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      await client.query('BEGIN READ ONLY');
      try {
        await client.query(`SET LOCAL search_path = pg_catalog`);
        const { rows: counts } = await client.query<{ readable: number; unreadable: number }>(
          `SELECT count(*) FILTER (WHERE readable)::int AS readable, count(*) FILTER (WHERE NOT readable)::int AS unreadable FROM (${listed}) v`,
          [schemas],
        );
        const { rows } = await client.query<ViewDefinition>(
          `SELECT p."schema", p.name, pg_get_viewdef(p.oid) AS definition
           FROM (SELECT * FROM (${listed}) v WHERE readable ORDER BY "schema", name LIMIT $2) p
           ORDER BY p."schema", p.name`,
          [schemas, limit],
        );
        return { views: rows, unreadable: counts[0].unreadable, leftOut: Math.max(0, counts[0].readable - rows.length) };
      } finally {
        // A connection that broke has nothing to end, and the error of the read is the one to see
        await client.query('ROLLBACK').catch(() => undefined);
      }
    });
  }

  async listColumns(params: ConnectionParams, database: string, schema: string, table: string, session?: WarehouseSession): Promise<ColumnInfo[]> {
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const result = await client.query(
        `SELECT c.column_name AS name,
                c.data_type AS "dataType",
                c.udt_name AS "nativeType",
                c.is_nullable = 'YES' AS "isNullable",
                c.column_default AS "defaultValue",
                c.character_maximum_length AS "maxLength",
                c.numeric_precision AS "numericPrecision",
                c.numeric_scale AS "numericScale",
                col_description(pgc.oid, c.ordinal_position) AS comment,
                COALESCE(c.ordinal_position = ANY(pk.conkey), false) AS "isPrimaryKey"
         FROM information_schema.columns c
         -- Joined as one: a table of the same name in another schema must not repeat the columns
         LEFT JOIN (pg_class pgc JOIN pg_namespace pgn ON pgn.oid = pgc.relnamespace)
           ON pgc.relname = c.table_name AND pgn.nspname = c.table_schema
         -- Not information_schema.table_constraints: it hides the key from a login with only SELECT.
         -- A table has at most one primary key, and ordinal_position is the attnum conkey holds
         LEFT JOIN pg_constraint pk ON pk.conrelid = pgc.oid AND pk.contype = 'p'
         WHERE c.table_schema = $1 AND c.table_name = $2
         ORDER BY c.ordinal_position`,
        [schema, table]
      );
      return result.rows;
    });
  }

  /** The view and the names of `listColumns`, without the joins only its key and comment need. */
  async listColumnsOfTables(
    params: ConnectionParams,
    database: string,
    schema: string,
    tables: readonly string[],
    session?: WarehouseSession,
  ): Promise<TableColumn[]> {
    if (tables.length === 0) return [];
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const result = await client.query<TableColumn>(
        `SELECT c.table_name::text AS "table", c.column_name::text AS name, c.data_type::text AS "dataType"
         FROM information_schema.columns c
         WHERE c.table_schema = $1 AND c.table_name = ANY($2::name[])
         ORDER BY c.table_name, c.ordinal_position`,
        [schema, tables],
      );
      return result.rows;
    });
  }

  /**
   * `information_schema` lists only what the login has a privilege on;
   * `pg_class` and `pg_attribute` hold every table and column (OD.4). One
   * query for all tables. Kinds: table, partitioned table, view, materialized
   * view, foreign table.
   */
  async listTableAccess(
    params: ConnectionParams,
    database: string,
    tables: readonly { schema: string; table: string }[],
  ): Promise<TableAccess[]> {
    if (tables.length === 0) return [];
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT n.nspname::text AS "schema", c.relname::text AS "table",
                COALESCE(has_schema_privilege(n.oid, 'USAGE') AND has_any_column_privilege(c.oid, 'SELECT'), false) AS readable,
                COALESCE(array_agg(a.attname::text ORDER BY a.attnum)
                  FILTER (WHERE NOT has_column_privilege(c.oid, a.attnum, 'SELECT')), '{}'::text[]) AS "unreadableColumns"
         FROM (SELECT DISTINCT lower(s) AS s, lower(t) AS t FROM unnest($1::text[], $2::text[]) AS w(s, t)) wanted
         JOIN pg_namespace n ON lower(n.nspname::text) = wanted.s
         JOIN pg_class c ON c.relnamespace = n.oid AND lower(c.relname::text) = wanted.t
         LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
         GROUP BY n.oid, n.nspname, c.oid, c.relname
         ORDER BY 1, 2`,
        [tables.map((t) => t.schema), tables.map((t) => t.table)],
      );
      return result.rows;
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /**
   * Whether the login may insert, update, delete or truncate any of the tables
   * (#669). A view counts as its own relation: PostgreSQL answers for the view.
   */
  async canWriteTables(
    params: ConnectionParams,
    database: string,
    tables: readonly { schema: string; table: string }[],
  ): Promise<boolean> {
    if (tables.length === 0) return false;
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT COALESCE(bool_or(has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')), false) AS writable
         FROM (SELECT DISTINCT lower(s) AS s, lower(t) AS t FROM unnest($1::text[], $2::text[]) AS w(s, t)) wanted
         JOIN pg_namespace n ON lower(n.nspname::text) = wanted.s
         JOIN pg_class c ON c.relnamespace = n.oid AND lower(c.relname::text) = wanted.t
         WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')`,
        [tables.map((t) => t.schema), tables.map((t) => t.table)],
      );
      return result.rows[0]?.writable === true;
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /** Table or view comment from the catalog (`COMMENT ON TABLE`), or null (SMQ.6). */
  async getTableComment(params: ConnectionParams, database: string, schema: string, table: string): Promise<string | null> {
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2
         LIMIT 1`,
        [schema, table],
      );
      const comment = result.rows[0]?.comment;
      return typeof comment === 'string' && comment.trim() !== '' ? comment : null;
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /** Declared UNIQUE constraints of a table, columns in key order (SMQ.6). */
  async listUniqueConstraints(params: ConnectionParams, database: string, schema: string, table: string): Promise<string[][]> {
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT array_agg(a.attname::text ORDER BY k.ord) AS columns
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
         WHERE con.contype = 'u' AND n.nspname = $1 AND c.relname = $2
         GROUP BY con.oid
         ORDER BY con.oid`,
        [schema, table],
      );
      return result.rows.map((r) => r.columns as string[]);
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async listForeignKeys(params: ConnectionParams, database: string, schema: string, session?: WarehouseSession): Promise<ForeignKeyInfo[]> {
    return this.onClient(session, () => this.createClient(params, database), async (client) => {
      const result = await client.query(
        // SMQ.7: from the catalog, one row per constraint with its columns in
        // key order as text[] (information_schema returned sql_identifier[],
        // which the driver does not parse into an array, and paired every
        // column of a composite key with every referenced column).
        `SELECT c.conname::text AS "constraintName",
                ns.nspname::text AS "fromSchema",
                cl.relname::text AS "fromTable",
                ARRAY(SELECT a.attname::text
                        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                       ORDER BY k.ord) AS "fromColumns",
                fns.nspname::text AS "toSchema",
                fcl.relname::text AS "toTable",
                ARRAY(SELECT a.attname::text
                        FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
                        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
                       ORDER BY k.ord) AS "toColumns"
         FROM pg_constraint c
         JOIN pg_class cl ON cl.oid = c.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         JOIN pg_class fcl ON fcl.oid = c.confrelid
         JOIN pg_namespace fns ON fns.oid = fcl.relnamespace
         WHERE c.contype = 'f' AND ns.nspname = $1
         ORDER BY cl.relname, c.conname`,
        [schema]
      );
      return result.rows;
    });
  }

  async getSampleData(params: ConnectionParams, database: string, schema: string, table: string, limit = 5): Promise<SampleDataResult> {
    const from = quoteAddress({ schema, table }, PG_MAX_IDENTIFIER_BYTES);

    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT * FROM ${from} LIMIT ${limit}`
      );

      const columns = result.fields.map(field => field.name);
      const rows = result.rows.map(row => columns.map(col => row[col]));

      return { columns, rows };
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async getColumnStats(params: ConnectionParams, database: string, schema: string, table: string, column: string): Promise<ColumnStatsResult> {
    const from = quoteAddress({ schema, table }, PG_MAX_IDENTIFIER_BYTES);
    const col = quoteIdentifier(column, { schema, table }, PG_MAX_IDENTIFIER_BYTES);

    const client = await this.createClient(params, database);
    try {
      // Get statistics
      const statsResult = await client.query(
        `SELECT
           COUNT(DISTINCT ${col}) AS "distinctCount",
           COUNT(*) FILTER (WHERE ${col} IS NULL) AS "nullCount",
           COUNT(*) AS "totalCount",
           MIN(${col}::text) AS "min",
           MAX(${col}::text) AS "max"
         FROM ${from}`
      );

      // Get sample distinct values
      const samplesResult = await client.query(
        `SELECT DISTINCT ${col}::text AS value
         FROM ${from}
         WHERE ${col} IS NOT NULL
         LIMIT 10`
      );

      const stats = statsResult.rows[0];
      const sampleValues = samplesResult.rows.map(row => row.value);

      return {
        distinctCount: parseInt(stats.distinctCount, 10),
        nullCount: parseInt(stats.nullCount, 10),
        totalCount: parseInt(stats.totalCount, 10),
        sampleValues,
        min: stats.min,
        max: stats.max,
      };
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async getColumnValueOverlap(
    params: ConnectionParams,
    database: string,
    childSchema: string,
    childTable: string,
    childColumn: string,
    parentSchema: string,
    parentTable: string,
    parentColumn: string,
    sampleSize = 1000,
  ): Promise<ColumnValueOverlapResult> {
    const child = { schema: childSchema, table: childTable };
    const parent = { schema: parentSchema, table: parentTable };
    const childFrom = quoteAddress(child, PG_MAX_IDENTIFIER_BYTES);
    const childCol = quoteIdentifier(childColumn, child, PG_MAX_IDENTIFIER_BYTES);
    const parentFrom = quoteAddress(parent, PG_MAX_IDENTIFIER_BYTES);
    const parentCol = quoteIdentifier(parentColumn, parent, PG_MAX_IDENTIFIER_BYTES);

    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `WITH child_sample AS (
           SELECT ${childCol} AS val
           FROM ${childFrom}
           LIMIT ${sampleSize}
         ),
         child_stats AS (
           SELECT
             COUNT(DISTINCT val) AS distinct_count,
             COUNT(*) FILTER (WHERE val IS NULL) AS null_count,
             COUNT(*) AS total_count
           FROM child_sample
         ),
         child_vals AS (
           SELECT DISTINCT val::text AS val
           FROM child_sample
           WHERE val IS NOT NULL
         ),
         parent_vals AS (
           SELECT DISTINCT ${parentCol}::text AS val
           FROM ${parentFrom}
           WHERE ${parentCol} IS NOT NULL
           LIMIT ${sampleSize}
         )
         SELECT
           cs.distinct_count AS "childDistinctCount",
           cs.null_count AS "childNullCount",
           cs.total_count AS "childSampleSize",
           (SELECT COUNT(*) FROM parent_vals) AS "parentDistinctCount",
           (SELECT COUNT(*) FROM child_vals c INNER JOIN parent_vals p ON c.val = p.val) AS "overlapCount"
         FROM child_stats cs`
      );

      const row = result.rows[0];
      const childDistinctCount = parseInt(row.childDistinctCount, 10);
      const childNullCount = parseInt(row.childNullCount, 10);
      const childSampleSize = parseInt(row.childSampleSize, 10);
      const parentDistinctCount = parseInt(row.parentDistinctCount, 10);
      const overlapCount = parseInt(row.overlapCount, 10);

      // Compute ratios
      const overlapRatio = overlapCount / Math.max(childDistinctCount, 1);
      const nullRatio = childNullCount / Math.max(childSampleSize, 1);

      return {
        childDistinctCount,
        childNullCount,
        childSampleSize,
        parentDistinctCount,
        overlapCount,
        overlapRatio,
        nullRatio,
      };
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async executeReadOnlyQuery(params: ConnectionParams, sql: string, maxRows = 100, options?: SessionOptions & StatementOptions): Promise<QueryResult> {
    // Layer 1 (application): exactly one read-only statement, before connecting.
    validateReadOnly(sql, { dialect: 'postgresql' });
    const session = await this.openSession(params, options);
    try {
      return await session.query(sql, maxRows, options);
    } finally {
      await session.close();
    }
  }

  async validateQuery(params: ConnectionParams, sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'postgresql' });
    const session = await this.openSession(params);
    try {
      return await session.validate(sql);
    } finally {
      await session.close();
    }
  }

  async openSession(params: ConnectionParams, options: SessionOptions = {}): Promise<WarehouseSession> {
    const timeoutMs = statementTimeoutMs(options);
    // The client's own limit sits behind the server's, so the server's error (57014) is the one seen.
    const clientLimitMs = timeoutMs + PG_CLIENT_TIMEOUT_MARGIN_MS;
    const client = options.serverWide
      ? await this.connectToServer(params, clientLimitMs)
      : await this.createClient(params, undefined, clientLimitMs);
    const session = new PostgreSQLSession(client, timeoutMs);
    try {
      await session.setUp();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }
}

const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP_VALUE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;

/** The moment a date or a timestamp without time zone names when read as UTC; null for a text of another form. */
function utcMoment(text: string): Date | null {
  const m = TIMESTAMP_VALUE.exec(text) ?? DATE_VALUE.exec(text);
  if (!m) return null;
  const [year, month, day, hour = '0', minute = '0', second = '0', fraction = ''] = m.slice(1);
  const moment = new Date(0);
  // Not Date.UTC, which reads a year under 100 as 19xx
  moment.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  moment.setUTCHours(Number(hour), Number(minute), Number(second), Number((fraction ?? '').padEnd(3, '0').slice(0, 3) || 0));
  return moment;
}

/**
 * How values are read from PostgreSQL. A `date` and a `timestamp` (without
 * time zone) name no moment: the default parser of `pg` reads them in the time
 * zone of this process, so `2024-02-29` became another day when the API does
 * not run in UTC. Here they are read as UTC, the same in every process; a
 * process in UTC reads what it read before. Everything else is `pg`'s own.
 */
const UTC_TYPES = {
  getTypeParser(oid: number, format?: 'text' | 'binary'): (value: any) => unknown {
    const fallback = (format === 'binary' ? pgTypes.getTypeParser(oid, 'binary') : pgTypes.getTypeParser(oid, 'text')) as (value: any) => unknown;
    // 1082 date, 1114 timestamp without time zone
    if (format === 'binary' || (oid !== 1082 && oid !== 1114)) return fallback;
    return (value: any) => (typeof value === 'string' ? utcMoment(value) : null) ?? fallback(value);
  },
};

/** How long after the server's statement timeout the client gives up by itself. */
const PG_CLIENT_TIMEOUT_MARGIN_MS = 5000;

/** The statement timeout of a session: the caller's, within 1 s and 1 h, else the default. */
function statementTimeoutMs(options: SessionOptions): number {
  const asked = options.statementTimeoutMs;
  if (typeof asked !== 'number' || !Number.isFinite(asked)) return PG_STATEMENT_TIMEOUT_MS;
  return Math.min(3_600_000, Math.max(1000, Math.floor(asked)));
}

/** How long a cancel request may take to reach the server. */
const PG_CANCEL_TIMEOUT_MS = 5000;

/** What `pg` keeps on a client and does not type: enough to send a cancel request. */
interface PgInternals {
  processID: number | null;
  secretKey: number | null;
  connection: NodeJS.EventEmitter & {
    connect(port: number, host: string): void;
    requestSsl(): void;
    cancel(processID: number, secretKey: number): void;
    stream: { destroy(): void };
  };
}

/**
 * Closes the client and stops its statement on the server. Closing alone does
 * not: the server goes on until it writes a row or its statement timeout. The
 * client is closed first, so that nothing new starts on it. Never throws.
 */
async function stopClient(client: Client): Promise<void> {
  const { processID, secretKey } = client as unknown as PgInternals;
  const closed = client.end().catch(() => undefined);
  if (processID !== null && secretKey !== null) {
    await new Promise<void>((resolve) => {
      // The protocol wants a connection of its own for it, which the server closes
      const { connection } = new Client({ host: client.host, port: client.port, ssl: client.ssl }) as unknown as PgInternals;
      const done = () => {
        clearTimeout(timer);
        connection.stream.destroy();
        resolve();
      };
      const timer = setTimeout(done, PG_CANCEL_TIMEOUT_MS);
      const send = () => connection.cancel(processID, secretKey);
      connection.on('error', done);
      connection.once('end', done);
      connection.once('connect', () => (client.ssl ? connection.requestSsl() : send()));
      connection.once('sslconnect', send);
      connection.connect(client.port, client.host);
    });
  }
  await closed;
}

/** Name of the server-side cursor that caps the rows read from PostgreSQL. */
const PG_CURSOR_NAME = '__knecta_capped';

/**
 * A reusable PostgreSQL session for agent SQL.
 *
 * Read-only by construction (DA2.3): every transaction in the session is
 * read-only by default (`default_transaction_read_only`), each query also runs
 * in an explicit `BEGIN TRANSACTION READ ONLY`, and the agent statement is
 * sent with the extended query protocol, which accepts one statement only.
 * The statement timeout is set for the session; the read-only validator
 * rejects SET and set_config, so a statement cannot change either setting.
 *
 * Row cap (DA2.11): a query is declared as a server-side cursor and only
 * `maxRows + 1` rows are fetched, so PostgreSQL never sends more. The user's
 * own ORDER BY and LIMIT keep their meaning because the statement is not
 * rewritten.
 */
export class PostgreSQLSession implements WarehouseSession {
  private broken = false;
  /** PostgreSQL itself refuses a write in this session. */
  readonly readOnlySession = true;

  constructor(
    private readonly client: Client,
    private readonly timeoutMs: number = PG_STATEMENT_TIMEOUT_MS,
  ) {
    // An idle client whose connection drops emits 'error'; without a listener
    // that would crash the process. Mark the session dead instead.
    client.on('error', () => {
      this.broken = true;
    });
    client.on('end', () => {
      this.broken = true;
    });
  }

  /** For the catalog statements of `PostgreSQLDriver` only; agent SQL goes through `query`. */
  get catalogClient(): Client {
    return this.client;
  }

  async setUp(): Promise<void> {
    await this.client.query(`SET statement_timeout = ${this.timeoutMs}`);
    await this.client.query('SET default_transaction_read_only = on');
  }

  async query(sql: string, maxRows: number, options?: StatementOptions): Promise<QueryResult> {
    validateReadOnly(sql, { dialect: 'postgresql' });
    const cap = Math.max(0, Math.floor(maxRows));

    await this.client.query('BEGIN TRANSACTION READ ONLY');
    // What stands in front of the statement in the text that is sent; an error's position is counted without it
    let prefix = '';
    try {
      // For this transaction only: the session keeps its own limit (#847)
      if (options?.timeoutMs !== undefined && options.timeoutMs < this.timeoutMs) {
        await this.client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.ceil(options.timeoutMs))}`);
      }
      let fields: Array<{ name: string }>;
      let rawRows: Record<string, unknown>[];

      if (isDryRunnable(sql)) {
        // DECLARE takes the statement as is; the newline ends a trailing line comment.
        prefix = `DECLARE ${PG_CURSOR_NAME} NO SCROLL CURSOR FOR\n`;
        const declare: QueryConfig & { queryMode: 'extended' } = {
          text: `${prefix}${sql}\n`,
          queryMode: 'extended',
        };
        await this.client.query(declare);
        const fetched = await this.client.query(`FETCH FORWARD ${cap + 1} FROM ${PG_CURSOR_NAME}`);
        fields = fetched.fields;
        rawRows = fetched.rows;
      } else {
        // EXPLAIN and SHOW cannot be declared as a cursor; their output is small.
        const query: QueryConfig & { queryMode: 'extended' } = { text: sql, queryMode: 'extended' };
        const result = await this.client.query(query);
        fields = result.fields;
        rawRows = result.rows;
      }
      // COMMIT also closes the cursor.
      await this.client.query('COMMIT');

      const columns = fields.map((field) => field.name);
      const truncated = rawRows.length > cap;
      const rows = rawRows.slice(0, cap).map((row) => columns.map((col) => row[col]));
      return { columns, rows, rowCount: rows.length, truncated };
    } catch (error) {
      await this.rollback();
      throw withStatementErrorPlace(error, sql, prefix);
    }
  }

  /**
   * The result columns of a statement with their types (#669). The statement
   * runs in a read-only transaction with the extended protocol, as `query`
   * does; the caller passes one that returns no row. Type names come from
   * `format_type` without modifiers (`character varying`, `integer`), and a
   * column that PostgreSQL traces to a table carries that table.
   */
  async describe(sql: string): Promise<QueryColumn[]> {
    validateReadOnly(sql, { dialect: 'postgresql' });
    await this.client.query('BEGIN TRANSACTION READ ONLY');
    try {
      const statement: QueryConfig & { queryMode: 'extended'; rowMode: 'array' } = { text: sql, queryMode: 'extended', rowMode: 'array' };
      const { fields } = await this.client.query(statement);
      const types = [...new Set(fields.map((f) => f.dataTypeID))];
      const tables = [...new Set(fields.map((f) => f.tableID).filter((id) => id > 0))];
      const names = await this.client.query(
        `SELECT 'type' AS kind, t.oid::int AS id, format_type(t.oid, NULL) AS name, NULL::text AS "schema"
           FROM unnest($1::oid[]) AS t(oid)
         UNION ALL
         SELECT 'table', c.oid::int, c.relname::text, n.nspname::text
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.oid = ANY($2::oid[])`,
        [types, tables],
      );
      await this.client.query('COMMIT');
      const typeName = new Map<number, string>();
      const table = new Map<number, { schema: string; table: string }>();
      for (const row of names.rows as { kind: string; id: number; name: string | null; schema: string | null }[]) {
        if (row.kind === 'type') typeName.set(row.id, row.name ?? 'unknown');
        else if (row.name && row.schema) table.set(row.id, { schema: row.schema, table: row.name });
      }
      return fields.map((f) => {
        // A column id of 0 is an expression: PostgreSQL does not say it comes from one table
        const from = f.columnID > 0 ? table.get(f.tableID) : undefined;
        return { name: f.name, dataType: typeName.get(f.dataTypeID) ?? 'unknown', ...(from ? { fromTable: from } : {}) };
      });
    } catch (error) {
      await this.rollback();
      throw error;
    }
  }

  async validate(sql: string): Promise<QueryValidationResult> {
    validateReadOnly(sql, { dialect: 'postgresql' });
    if (!isDryRunnable(sql)) return { ok: true, skipped: true };
    try {
      // EXPLAIN without ANALYZE parses, analyses and plans the statement without running it.
      const explain: QueryConfig & { queryMode: 'extended' } = {
        text: `EXPLAIN\n${sql}\n`,
        queryMode: 'extended',
      };
      await this.client.query(explain);
      return { ok: true };
    } catch (error) {
      if (this.broken) throw error; // a dropped connection is not a SQL error
      return validationFailure(error, { sql, prefix: 'EXPLAIN\n' });
    }
  }

  isAlive(): Promise<boolean> {
    return this.answers('SELECT 1');
  }

  /**
   * A login that was dropped, also when one of the same name was created since,
   * is `invalid role OID` (42704) here. Nothing else tells: `SELECT 1` works,
   * the `information_schema` views are empty and `has_*_privilege` is false.
   */
  loginExists(): Promise<boolean> {
    return this.answers('SELECT session_user');
  }

  private async answers(statement: string): Promise<boolean> {
    if (this.broken) return false;
    try {
      await this.client.query(statement);
      return true;
    } catch {
      this.broken = true;
      return false;
    }
  }

  async close(): Promise<void> {
    this.broken = true;
    try {
      await this.client.end();
    } catch {
      // Ignore cleanup errors
    }
  }

  async cancel(): Promise<void> {
    this.broken = true;
    await stopClient(this.client);
  }

  private async rollback(): Promise<void> {
    try {
      await this.client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
  }
}
