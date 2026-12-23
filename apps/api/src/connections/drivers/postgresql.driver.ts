import { Client, QueryConfig } from 'pg';
import { validateReadOnly } from './read-only-sql';
import {
  DiscoveryDriver,
  ConnectionParams,
  ConnectionTestResult,
  DatabaseInfo,
  SchemaInfo,
  TableAccess,
  TableInfo,
  ColumnInfo,
  ForeignKeyInfo,
  SampleDataResult,
  ColumnStatsResult,
  ColumnValueOverlapResult,
  QueryResult,
  QueryValidationResult,
  WarehouseSession,
} from './driver.interface';
import { validationFailure, isDryRunnable } from './query-helpers';

/** Statement timeout for agent SQL, in milliseconds. */
export const PG_STATEMENT_TIMEOUT_MS = 30000;

export class PostgreSQLDriver implements DiscoveryDriver {
  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();
    const client = new Client({
      host: params.host,
      port: params.port,
      database: params.databaseName || undefined,
      user: params.username || undefined,
      password: params.password || undefined,
      ssl: params.useSsl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 10000,
      query_timeout: 10000,
    });

    try {
      await client.connect();
      await client.query('SELECT 1');
      const latencyMs = Date.now() - start;
      return { success: true, message: 'Connection successful', latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  private async createClient(params: ConnectionParams, database?: string): Promise<Client> {
    const client = new Client({
      host: params.host,
      port: params.port,
      database: database || params.databaseName || undefined,
      user: params.username || undefined,
      password: params.password || undefined,
      ssl: params.useSsl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 10000,
      query_timeout: 30000,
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
    return client;
  }

  private sanitizeIdentifier(identifier: string): string {
    // Remove any double quotes and keep only alphanumeric and underscore
    return identifier.replace(/[^a-zA-Z0-9_]/g, '');
  }

  async listDatabases(params: ConnectionParams): Promise<DatabaseInfo[]> {
    const client = await this.createClient(params);
    try {
      const result = await client.query(
        `SELECT datname AS name FROM pg_database
         WHERE datistemplate = false AND datallowconn = true
         ORDER BY datname`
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

  async listSchemas(params: ConnectionParams, database: string): Promise<SchemaInfo[]> {
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT schema_name AS name
         FROM information_schema.schemata
         WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
         ORDER BY schema_name`
      );
      return result.rows.map(row => ({ name: row.name, database }));
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async listTables(params: ConnectionParams, database: string, schema: string): Promise<TableInfo[]> {
    const client = await this.createClient(params, database);
    try {
      const result = await client.query(
        `SELECT table_name AS name, table_schema AS "schema",
                CASE WHEN table_type = 'BASE TABLE' THEN 'TABLE' ELSE 'VIEW' END AS type
         FROM information_schema.tables
         WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY table_name`,
        [schema]
      );

      const tables: TableInfo[] = [];
      for (const row of result.rows) {
        let rowCountEstimate: number | undefined;

        // Get row count estimate for tables (not views)
        if (row.type === 'TABLE') {
          try {
            const countResult = await client.query(
              `SELECT reltuples::bigint AS estimate
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = $1 AND c.relname = $2`,
              [schema, row.name]
            );
            if (countResult.rows.length > 0) {
              rowCountEstimate = parseInt(countResult.rows[0].estimate, 10);
            }
          } catch {
            // Ignore errors getting row count estimate
          }
        }

        tables.push({
          name: row.name,
          schema: row.schema,
          database,
          type: row.type,
          rowCountEstimate,
        });
      }

      return tables;
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async listColumns(params: ConnectionParams, database: string, schema: string, table: string): Promise<ColumnInfo[]> {
    const client = await this.createClient(params, database);
    try {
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
                CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS "isPrimaryKey"
         FROM information_schema.columns c
         -- Joined as one: a table of the same name in another schema must not repeat the columns
         LEFT JOIN (pg_class pgc JOIN pg_namespace pgn ON pgn.oid = pgc.relnamespace)
           ON pgc.relname = c.table_name AND pgn.nspname = c.table_schema
         LEFT JOIN (
           SELECT kcu.column_name, kcu.table_schema, kcu.table_name
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
           WHERE tc.constraint_type = 'PRIMARY KEY'
         ) pk ON pk.table_schema = c.table_schema AND pk.table_name = c.table_name AND pk.column_name = c.column_name
         WHERE c.table_schema = $1 AND c.table_name = $2
         ORDER BY c.ordinal_position`,
        [schema, table]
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

  async listForeignKeys(params: ConnectionParams, database: string, schema: string): Promise<ForeignKeyInfo[]> {
    const client = await this.createClient(params, database);
    try {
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
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  async getSampleData(params: ConnectionParams, database: string, schema: string, table: string, limit = 5): Promise<SampleDataResult> {
    const client = await this.createClient(params, database);
    try {
      const sanitizedSchema = this.sanitizeIdentifier(schema);
      const sanitizedTable = this.sanitizeIdentifier(table);

      const result = await client.query(
        `SELECT * FROM "${sanitizedSchema}"."${sanitizedTable}" LIMIT ${limit}`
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
    const client = await this.createClient(params, database);
    try {
      const sanitizedSchema = this.sanitizeIdentifier(schema);
      const sanitizedTable = this.sanitizeIdentifier(table);
      const sanitizedColumn = this.sanitizeIdentifier(column);

      // Get statistics
      const statsResult = await client.query(
        `SELECT
           COUNT(DISTINCT "${sanitizedColumn}") AS "distinctCount",
           COUNT(*) FILTER (WHERE "${sanitizedColumn}" IS NULL) AS "nullCount",
           COUNT(*) AS "totalCount",
           MIN("${sanitizedColumn}"::text) AS "min",
           MAX("${sanitizedColumn}"::text) AS "max"
         FROM "${sanitizedSchema}"."${sanitizedTable}"`
      );

      // Get sample distinct values
      const samplesResult = await client.query(
        `SELECT DISTINCT "${sanitizedColumn}"::text AS value
         FROM "${sanitizedSchema}"."${sanitizedTable}"
         WHERE "${sanitizedColumn}" IS NOT NULL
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
    const client = await this.createClient(params, database);
    try {
      const sanitizedChildSchema = this.sanitizeIdentifier(childSchema);
      const sanitizedChildTable = this.sanitizeIdentifier(childTable);
      const sanitizedChildColumn = this.sanitizeIdentifier(childColumn);
      const sanitizedParentSchema = this.sanitizeIdentifier(parentSchema);
      const sanitizedParentTable = this.sanitizeIdentifier(parentTable);
      const sanitizedParentColumn = this.sanitizeIdentifier(parentColumn);

      const result = await client.query(
        `WITH child_sample AS (
           SELECT "${sanitizedChildColumn}" AS val
           FROM "${sanitizedChildSchema}"."${sanitizedChildTable}"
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
           SELECT DISTINCT "${sanitizedParentColumn}"::text AS val
           FROM "${sanitizedParentSchema}"."${sanitizedParentTable}"
           WHERE "${sanitizedParentColumn}" IS NOT NULL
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

  async executeReadOnlyQuery(params: ConnectionParams, sql: string, maxRows = 100): Promise<QueryResult> {
    // Layer 1 (application): exactly one read-only statement, before connecting.
    validateReadOnly(sql, { dialect: 'postgresql' });
    const session = await this.openSession(params);
    try {
      return await session.query(sql, maxRows);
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

  async openSession(params: ConnectionParams): Promise<WarehouseSession> {
    const client = await this.createClient(params);
    const session = new PostgreSQLSession(client);
    try {
      await session.setUp();
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }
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

  constructor(private readonly client: Client) {
    // An idle client whose connection drops emits 'error'; without a listener
    // that would crash the process. Mark the session dead instead.
    client.on('error', () => {
      this.broken = true;
    });
    client.on('end', () => {
      this.broken = true;
    });
  }

  async setUp(): Promise<void> {
    await this.client.query(`SET statement_timeout = ${PG_STATEMENT_TIMEOUT_MS}`);
    await this.client.query('SET default_transaction_read_only = on');
  }

  async query(sql: string, maxRows: number): Promise<QueryResult> {
    validateReadOnly(sql, { dialect: 'postgresql' });
    const cap = Math.max(0, Math.floor(maxRows));

    await this.client.query('BEGIN TRANSACTION READ ONLY');
    try {
      let fields: Array<{ name: string }>;
      let rawRows: Record<string, unknown>[];

      if (isDryRunnable(sql)) {
        // DECLARE takes the statement as is; the newline ends a trailing line comment.
        const declare: QueryConfig & { queryMode: 'extended' } = {
          text: `DECLARE ${PG_CURSOR_NAME} NO SCROLL CURSOR FOR\n${sql}\n`,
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
      return validationFailure(error);
    }
  }

  async isAlive(): Promise<boolean> {
    if (this.broken) return false;
    try {
      await this.client.query('SELECT 1');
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

  private async rollback(): Promise<void> {
    try {
      await this.client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors
    }
  }
}
