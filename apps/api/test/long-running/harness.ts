/**
 * Real API processes for `long-running/`, and the requests a test makes of
 * them: ordinary ones, and ones whose connection it cuts.
 */
import { fork, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { createServer } from 'net';
import * as path from 'path';

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface Request {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  body?: unknown;
}

export interface Response {
  status: number;
  body: any;
  /** `body.data`, when the answer is wrapped in it. */
  data: any;
  headers: http.IncomingHttpHeaders;
}

export class ApiProcess {
  private readonly held = new Map<string, number>();
  private readonly seen = new Map<string, number>();
  private readonly replies = new Map<number, (result?: unknown) => void>();
  private nextId = 0;
  private exited = false;

  private constructor(
    private readonly child: ChildProcess,
    private readonly port: number,
    private readonly token: string,
    readonly logFile: string
  ) {
    child.on('message', (message: any) => {
      if (message.event === 'held')
        this.held.set(message.gate, (this.held.get(message.gate) ?? 0) + 1);
      else this.replies.get(message.reply)?.(message.result);
    });
    child.on('exit', () => (this.exited = true));
  }

  static async start(options: {
    env: NodeJS.ProcessEnv;
    token: string;
    logFile: string;
  }): Promise<ApiProcess> {
    const port = await freePort();
    const log = fs.openSync(options.logFile, 'a');
    const child = fork(path.join(__dirname, 'api-process.ts'), [], {
      cwd: path.join(__dirname, '../..'),
      execArgv: ['-r', path.join(__dirname, 'register-ts.js')],
      env: { ...options.env, PORT: String(port) },
      stdio: ['ignore', log, log, 'ipc'],
    });
    fs.closeSync(log);
    const api = new ApiProcess(child, port, options.token, options.logFile);
    await api.until(
      'the API to answer',
      async () => {
        if (api.exited)
          throw new Error(`The API process ended: see ${options.logFile}\n${api.tail()}`);
        const res = await api.request({ method: 'GET', url: '/health/live' }).catch(() => null);
        return res?.status === 200;
      },
      120_000
    );
    return api;
  }

  tail(lines = 30): string {
    return fs.readFileSync(this.logFile, 'utf8').split('\n').slice(-lines).join('\n');
  }

  async until(
    what: string,
    done: () => Promise<boolean> | boolean,
    timeoutMs = 90_000
  ): Promise<void> {
    const stop = Date.now() + timeoutMs;
    while (!(await done())) {
      if (Date.now() > stop) throw new Error(`Timed out waiting for ${what}`);
      await sleep(100);
    }
  }

  private command(cmd: string, gate?: string, args?: unknown): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve) => {
      this.replies.set(id, resolve);
      this.child.send({ id, cmd, gate, args });
    });
  }

  /** Work that reaches this gate from now on waits there, and `reached` counts from here. */
  async hold(gate: string): Promise<void> {
    await this.command('hold', gate);
    // A late call of earlier work is not the arrival of the next one
    this.seen.set(gate, this.held.get(gate) ?? 0);
  }
  /** Work that reaches this gate from now on fails there. */
  fail = (gate: string) => this.command('fail', gate);
  /** New work passes; what waits there goes on waiting. */
  disarm = (gate: string) => this.command('disarm', gate);
  /** New work passes, and what waits goes on. */
  release = (gate: string) => this.command('release', gate);
  /** One round of the sweep of every job type; answers the names of the types. */
  sweep = () => this.command('sweep') as Promise<string[]>;

  /** Calls a service of the process (`graph-version`): what no route answers directly. */
  call = (cmd: 'loads' | 'join' | 'pack', args: unknown[] = []) =>
    this.command(cmd, undefined, args) as Promise<any>;

  /** Resolves when one more call waits at the gate than at the last `reached` of it. */
  async reached(gate: string, timeoutMs = 60_000): Promise<void> {
    const before = this.seen.get(gate) ?? 0;
    await this.until(
      `work to reach the gate ${gate}`,
      () => (this.held.get(gate) ?? 0) > before,
      timeoutMs
    );
    this.seen.set(gate, this.held.get(gate)!);
  }

  /** Tells the process to stop; its exit code and how long it took. */
  stop(signal: 'SIGTERM' | 'SIGINT' = 'SIGTERM'): Promise<{ code: number | null; afterMs: number }> {
    const started = Date.now();
    const gone = new Promise<{ code: number | null; afterMs: number }>((resolve) =>
      this.child.once('exit', (code) => resolve({ code, afterMs: Date.now() - started }))
    );
    this.child.kill(signal);
    return gone;
  }

  /** Blocks the event loop of the process: it is alive and does nothing else. Resolves when it goes on. */
  busy = (ms: number) => this.command('busy', String(ms));

  get running(): boolean {
    return !this.exited;
  }

  /** The hard way: no signal handler runs, so nothing is released or ended. */
  async kill(): Promise<void> {
    if (this.exited) return;
    const gone = new Promise((resolve) => this.child.once('exit', resolve));
    this.child.kill('SIGKILL');
    await gone;
  }

  private options(req: Request) {
    const body =
      req.body === undefined
        ? undefined
        : typeof req.body === 'string' || Buffer.isBuffer(req.body)
          ? req.body
          : JSON.stringify(req.body);
    return {
      body,
      options: {
        host: '127.0.0.1',
        port: this.port,
        method: req.method,
        path: `/api${req.url}`,
        agent: false as const,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      },
    };
  }

  request(req: Request, headers: Record<string, string> = {}): Promise<Response> {
    const { body, options } = this.options(req);
    return new Promise((resolve, reject) => {
      const request = http.request(
        { ...options, headers: { ...options.headers, ...headers } },
        (response) => {
          let text = '';
          response.on('data', (chunk) => (text += chunk));
          response.on('error', reject);
          response.on('end', () => {
            let parsed: any = text;
            try {
              parsed = JSON.parse(text);
            } catch {
              // An event stream, or an empty answer
            }
            const data =
              parsed && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
            resolve({ status: response.statusCode!, body: parsed, data, headers: response.headers });
          });
        }
      );
      request.on('error', reject);
      request.end(body);
    });
  }

  /** `request` that must succeed. */
  async ok(req: Request, headers?: Record<string, string>): Promise<any> {
    const res = await this.request(req, headers);
    if (res.status >= 300)
      throw new Error(
        `${req.method} ${req.url} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 600)}`
      );
    return res.data;
  }

  /** Sends a request and reads nothing of its answer. The function returned cuts the connection. */
  send(req: Request): () => void {
    const { body, options } = this.options(req);
    const request = http.request(options, (response) => {
      response.on('error', () => undefined);
      response.pause();
    });
    request.on('error', () => undefined);
    request.end(body);
    return () => request.destroy();
  }
}
