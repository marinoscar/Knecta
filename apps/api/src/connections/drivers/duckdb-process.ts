import { fork, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * DuckDB in a process of its own, for a session whose statements have a time
 * limit (#686).
 *
 * Why a process. Measured on `duckdb` 1.4.4: the binding queues `interrupt`
 * and `close` behind the running statement, and `worker.terminate()` does not
 * stop one either, because the statement runs on native threads that a worker
 * does not own. Ending the process does, and frees its memory.
 *
 * - Statements (credentials among them) travel over the IPC channel, never in
 *   an argument or a variable.
 * - The process gets the few variables of `childEnvironment` and no stream, so
 *   it holds no secret of the API and cannot write SQL or a value to a log.
 * - It ends with SIGKILL when the session is closed or its limit fires, and by
 *   itself when the API process is gone. There is nothing to save: the
 *   database is in memory.
 */

interface Rows {
  columns: string[];
  rows: unknown[][];
}

type Call = { op: 'open'; tempDirectory: string } | { op: 'exec' | 'query'; sql: string } | { op: 'queryCapped'; sql: string; limit: number };

interface Answer {
  id: number;
  result?: unknown;
  error?: { message: string; fields: Record<string, unknown> };
}

/**
 * What the process may read of the API's environment: where the home folder
 * is (DuckDB keeps its extensions there), the locale and time zone, TLS roots,
 * the proxy and the settings DuckDB's cloud extension reads itself. Everything
 * else (`JWT_SECRET`, `ENCRYPTION_KEY`, database passwords, cloud keys of the
 * API) stays out.
 */
const CHILD_ENVIRONMENT = [
  'PATH',
  'LD_LIBRARY_PATH',
  'HOME',
  'TMPDIR',
  'TZ',
  'LANG',
  'LC_ALL',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'DUCKDB_S3_ENDPOINT',
  'DUCKDB_S3_USE_SSL',
  'DUCKDB_S3_REQUESTER_PAYS',
] as const;

export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(CHILD_ENVIRONMENT.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])));
}

export class DuckDBProcess {
  private readonly pending = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void }>();
  private lastId = 0;
  /**
   * Why no further call is taken; undefined while the process serves. Worded
   * for `classifyWarehouseError`: a lost connection, which judges no statement.
   */
  private ended?: string;
  /** Where DuckDB may move rows that exceed its memory limit. Its own, and removed with the process, which has no time to do it. */
  private readonly tempDirectory = join(tmpdir(), `knecta-duckdb-${randomUUID()}`);
  /** Resolves once the operating system has released the process. */
  private readonly gone: Promise<void>;

  private constructor(private readonly child: ChildProcess) {
    this.gone = new Promise((resolve) => {
      const onEnd = (how: string) => {
        this.ended ??= `connection closed: the DuckDB process ended (${how})`;
        for (const { reject } of this.pending.values()) reject(new Error(this.ended));
        this.pending.clear();
        resolve(rm(this.tempDirectory, { recursive: true, force: true }).catch(() => undefined));
      };
      child.once('exit', (code, signal) => onEnd(signal ?? `code ${code}`));
      // It could not be started, or a message could not be sent
      child.on('error', (error: NodeJS.ErrnoException) => {
        this.kill();
        if (child.pid === undefined) onEnd(error.code ?? 'not started');
      });
    });
    child.on('message', (answer: Answer) => this.settle(answer));
    this.keepApiAlive(false);
  }

  /** Starts the process with an empty in-memory database. Rejects with `unavailable: true` when the native module cannot be loaded there. */
  static async start(): Promise<DuckDBProcess> {
    const started = new DuckDBProcess(
      fork(join(__dirname, 'duckdb-child.js'), [], {
        env: childEnvironment(),
        // Not the API's own flags (`--inspect`, `--import`)
        execArgv: [],
        // Keeps BigInt, Date, Buffer, NaN and undefined, which JSON does not
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      }),
    );
    try {
      await started.call({ op: 'open', tempDirectory: started.tempDirectory });
    } catch (error) {
      await started.close();
      throw error;
    }
    return started;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  exec(sql: string): Promise<void> {
    return this.call({ op: 'exec', sql });
  }

  query(sql: string): Promise<Rows> {
    return this.call({ op: 'query', sql });
  }

  /** At most `limit` rows leave the process. */
  queryCapped(sql: string, limit: number): Promise<Rows> {
    return this.call({ op: 'queryCapped', sql, limit });
  }

  /** Ends the process now, with whatever it is running. */
  kill(): void {
    this.ended ??= 'connection closed: the DuckDB session was closed';
    // Until it is gone, which takes milliseconds
    this.keepApiAlive(true);
    this.child.kill('SIGKILL');
  }

  /** Ends the process and waits until it is gone. Safe to call again. */
  async close(): Promise<void> {
    this.kill();
    await this.gone;
  }

  private call<T>(call: Call): Promise<T> {
    if (this.ended) return Promise.reject(new Error(this.ended));
    const id = ++this.lastId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.keepApiAlive(true);
      // A failure to send: the process is ending, and its end rejects the call
      this.child.send({ ...call, id }, () => undefined);
    });
  }

  private settle({ id, result, error }: Answer): void {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    if (this.pending.size === 0) this.keepApiAlive(false);
    if (error) waiting.reject(Object.assign(new Error(error.message), error.fields));
    else waiting.resolve(result);
  }

  /** An idle session does not hold the API process (a script, a test) open; a call that is waited for does. */
  private keepApiAlive(yes: boolean): void {
    for (const handle of [this.child, this.child.channel]) {
      if (yes) handle?.ref();
      else handle?.unref();
    }
  }
}
