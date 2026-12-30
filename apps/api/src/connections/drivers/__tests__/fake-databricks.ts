/**
 * A fake of the parts of `@databricks/sql` that `DatabricksDriver` uses,
 * given to it by overriding `getDatabricks()`. It says nothing about how a
 * real workspace behaves: the driver was never run against one.
 */
import { randomBytes } from 'crypto';
import { DatabricksDriver } from '../databricks.driver';
import type { ConnectionParams } from '../driver.interface';

export interface Executed {
  sql: string;
  options: { maxRows?: number; queryTimeout?: number; useCloudFetch?: boolean; ordinalParameters?: string[] };
}

export interface FakeAnswer {
  rows: Record<string, unknown>[];
  /** Columns with their `TTypeId` numbers; without them the keys of the first row, as strings. */
  columns?: Array<{ name: string; type?: number; position?: number }>;
}

export const SECRET = randomBytes(32).toString('base64');

export const databricksParams = (extra: Partial<ConnectionParams> = {}, options: Record<string, unknown> = {}): ConnectionParams => ({
  host: 'dbc.example.com',
  port: 443,
  password: SECRET,
  useSsl: true,
  ...extra,
  options: { httpPath: '/sql/1.0/warehouses/abc', ...options },
});

export class FakeDatabricks {
  readonly executed: Executed[] = [];
  readonly connects: Record<string, unknown>[] = [];
  readonly sessionRequests: unknown[] = [];
  readonly fetchSizes: number[] = [];
  clients = 0;
  clientCloses = 0;
  sessionCloses = 0;
  operationCloses = 0;
  cancels = 0;
  /** Answers a statement; an Error that it returns or throws is how the statement fails. */
  answer: (sql: string, parameters: string[]) => FakeAnswer | Error | 'hang' = () => ({ rows: [] });
  connectError: Error | null = null;
  /** `openSession` settles only when `releaseOpen` is called. */
  holdOpen = false;
  releaseOpen: () => void = () => undefined;
  /** `executeStatement` settles only when `releaseExecute` is called. */
  holdExecute: RegExp | null = null;
  releaseExecute: () => void = () => undefined;

  /** The statements but the session's own `SET`. */
  get statements(): string[] {
    return this.executed.map((e) => e.sql).filter((sql) => !sql.startsWith('SET '));
  }

  install(driver: DatabricksDriver): jest.SpyInstance {
    return jest.spyOn(driver as any, 'getDatabricks').mockResolvedValue(this.module());
  }

  /** For drivers the code under test builds itself. */
  installOnAll(): jest.SpyInstance {
    return jest.spyOn(DatabricksDriver.prototype as any, 'getDatabricks').mockResolvedValue(this.module());
  }

  private module() {
    const fake = this;
    return {
      DBSQLClient: class {
        constructor() {
          fake.clients += 1;
        }
        async connect(options: Record<string, unknown>) {
          fake.connects.push(options);
          if (fake.connectError) throw fake.connectError;
          return this;
        }
        async openSession(request?: unknown) {
          fake.sessionRequests.push(request);
          if (fake.holdOpen) await new Promise<void>((resolve) => (fake.releaseOpen = resolve));
          return fake.session();
        }
        async close() {
          fake.clientCloses += 1;
        }
      },
    };
  }

  private session() {
    return {
      executeStatement: async (sql: string, options: Executed['options'] = {}) => {
        this.executed.push({ sql, options });
        if (this.holdExecute?.test(sql)) await new Promise<void>((resolve) => (this.releaseExecute = resolve));
        return this.operation(sql, options.ordinalParameters ?? []);
      },
      close: async () => {
        this.sessionCloses += 1;
      },
    };
  }

  private operation(sql: string, parameters: string[]) {
    const given = sql.startsWith('SET ') ? { rows: [] } : this.answer(sql, parameters);
    let cancelled: (error: Error) => void = () => undefined;
    const hanging = new Promise<never>((_, reject) => (cancelled = reject));
    hanging.catch(() => undefined);
    const settle = async (): Promise<FakeAnswer> => {
      if (given === 'hang') return hanging;
      if (given instanceof Error) throw given;
      return given;
    };
    let offset = 0;
    return {
      getSchema: async () => {
        const answer = await settle();
        const columns = answer.columns ?? Object.keys(answer.rows[0] ?? {}).map((name) => ({ name, type: 7, position: undefined }));
        return {
          columns: columns.map((c, i) => ({
            columnName: c.name,
            position: c.position ?? i + 1,
            typeDesc: { types: [{ primitiveEntry: { type: c.type ?? 7 } }] },
          })),
        };
      },
      fetchChunk: async ({ maxRows }: { maxRows: number }) => {
        const answer = await settle();
        this.fetchSizes.push(maxRows);
        const chunk = answer.rows.slice(offset, offset + maxRows);
        offset += chunk.length;
        return chunk;
      },
      hasMoreRows: async () => offset < (await settle()).rows.length,
      cancel: async () => {
        this.cancels += 1;
        cancelled(new Error('The operation was cancelled'));
      },
      close: async () => {
        this.operationCloses += 1;
      },
    };
  }
}
