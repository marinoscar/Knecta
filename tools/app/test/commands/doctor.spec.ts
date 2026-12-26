import { describe, expect, it, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { randomBytes } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

/**
 * `app doctor …` against a fake API (OD.15, #583): `apiRequest` is replaced by
 * a router over method and path that answers like the Ontology Doctor API
 * (`{ data }` envelope, `{ code, message }` errors, export as raw bytes).
 */

interface Answer {
  status?: number; headers?: Record<string, string>;
  body?: unknown;
  bytes?: Buffer;
}
type Handler = (init: RequestInit | undefined, url: URL) => Answer;

class FakeApi {
  routes = new Map<string, Handler | Handler[]>();
  calls: Array<{ method: string; path: string; body: unknown; signal: AbortSignal | null | undefined }> = [];

  on(method: string, path: string, handler: Handler | Handler[]): this {
    this.routes.set(`${method} ${path}`, handler);
    return this;
  }

  count(method: string, pathname: string): number {
    return this.calls.filter((c) => c.method === method && new URL(c.path, 'http://api.test').pathname === pathname).length;
  }

  async request(path: string, init?: RequestInit): Promise<Response> {
    const url = new URL(path, 'http://api.test');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path, body, signal: init?.signal });
    const entry = this.routes.get(`${method} ${url.pathname}`);
    if (!entry) return new Response(JSON.stringify({ code: 'NOT_FOUND', message: `No route ${method} ${url.pathname}` }), { status: 404 });
    const handler = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const out = handler(init, url);
    if (out.bytes !== undefined) return new Response(new Uint8Array(out.bytes), { status: out.status ?? 200 });
    return new Response(typeof out.body === 'string' ? out.body : JSON.stringify(out.body), {
      status: out.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...out.headers },
    });
  }
}

let api: FakeApi;
const mockApiRequest = jest.fn<any>();

jest.unstable_mockModule('../../src/lib/api-client.js', () => ({
  apiRequest: mockApiRequest,
}));

const ok =
  (data: unknown, status = 200): Handler =>
  () => ({ status, body: { data } });
const refuse =
  (status: number, code: string, message: string): Handler =>
  () => ({ status, body: { code, message } });
const networkDown: Handler = () => {
  throw new TypeError('fetch failed');
};

const BASE = '/ontologies/o1/doctor';
const RUN = `${BASE}/runs/r1`;
const FINDINGS = `${RUN}/findings`;

function counts(over: Partial<Record<'breaking' | 'degraded' | 'inconclusive' | 'info', number>> = {}) {
  return { breaking: 0, degraded: 0, inconclusive: 0, info: 0, ...over };
}

function run(over: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    tier: 'quick',
    trigger: 'manual',
    status: 'completed',
    verdict: 'healthy',
    counts: counts(),
    layers: [{ layer: 'semantic_model', status: 'ok', checked: 12 }],
    errorCode: null,
    startedBy: { id: 'u1', name: 'Lucia Fernandez' },
    createdAt: '2026-12-22T06:00:00Z',
    startedAt: '2026-12-22T06:00:01Z',
    finishedAt: '2026-12-22T06:01:05Z',
    durationMs: 64_000,
    affectedConcepts: 0,
    ...over,
  };
}

const STEPS = ['loading', 'catalog', 'warehouse', 'semantic_model', 'business_ontology', 'verified_queries', 'proving_relationships', 'dry_running_metrics', 'dry_running_verified_queries', 'saving'];

/** The progress of a full examination at one step; a total of 0 is not known yet. */
const progress = (key: string, done: number, total: number) => {
  const at = STEPS.indexOf(key);
  const steps = STEPS.map((k, i) => ({
    key: k,
    state: i < at ? 'done' : i === at ? 'running' : 'waiting',
    done: i === at && total > 0 ? done : null,
    total: i === at && total > 0 ? total : null,
    errorCode: null,
  }));
  return { kind: 'check_up_full', status: 'running', percent: 10, stepIndex: at + 1, stepCount: STEPS.length, steps };
};

const running = (key = 'catalog', done = 1, total = 4) =>
  run({ status: 'running', verdict: null, finishedAt: null, durationMs: null, progress: progress(key, done, total) });

const broken = (over: Record<string, unknown> = {}) =>
  run({ verdict: 'needs_treatment', counts: counts({ breaking: 1 }), affectedConcepts: 1, ...over });

function finding(n: number) {
  return {
    id: `f${n}`,
    code: 'column_missing',
    severity: 'breaking',
    subject: { kind: 'dataset_field', key: `orders.column_${n}` },
    treatment: { action: 'remap_field' },
  };
}

const page = (items: unknown[], total = items.length, n = 1, pageSize = 50) => ok({ items, total, page: n, pageSize });

/** Findings served `perPage` at a time, whatever was asked for. */
const findingsPages =
  (total: number, perPage: number): Handler =>
  (_init, url) => {
    const n = Number(url.searchParams.get('page'));
    const all = Array.from({ length: total }, (_, i) => finding(i + 1));
    return { body: { data: { items: all.slice((n - 1) * perPage, n * perPage), total, page: n, pageSize: perPage } } };
  };

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

describe('doctor commands', () => {
  let cmd: typeof import('../../src/commands/doctor.js');
  let Command: typeof import('commander').Command;
  let logs: string[];
  let errs: string[];
  const printed = () => logs.join('\n');
  const complained = () => errs.join('\n');
  const noSleep = async () => undefined;

  beforeAll(async () => {
    const brand = await import('../../src/utils/brand.js');
    brand.setColorEnabled(false);
    cmd = await import('../../src/commands/doctor.js');
    // As with --utc: the times do not depend on the machine, and no call reads the profile.
    (await import('../../src/utils/time.js')).setUtc(true);
    ({ Command } = await import('commander'));
  });

  beforeEach(() => {
    api = new FakeApi();
    mockApiRequest.mockImplementation((path: string, init?: RequestInit) => api.request(path, init));
    logs = [];
    errs = [];
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.join(' '));
    });
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errs.push(args.join(' '));
    });
  });

  /**
   * Run `app doctor …` through Commander. Returns the exit code: the first one
   * given to `process.exit`, else 0. `throwOnExit` is for Commander's own usage
   * errors, which must stop parsing where the process would.
   */
  async function cli(args: string[], throwOnExit = false): Promise<number> {
    const codes: number[] = [];
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      if (throwOnExit) throw new Exit(code ?? 0);
    }) as never);
    const program = new Command();
    cmd.registerDoctorCommands(program);
    const group = program.commands.find((c) => c.name() === 'doctor')!;
    for (const c of [group, ...group.commands]) c.configureOutput({ writeErr: (s) => errs.push(s), writeOut: (s) => logs.push(s) });
    try {
      await program.parseAsync(['node', 'app', 'doctor', ...args]);
    } catch (error) {
      if (!(error instanceof Exit)) throw error;
    }
    return codes[0] ?? 0;
  }

  /** A run that starts and ends as given. */
  function started(...polls: Handler[]): FakeApi {
    return api.on('POST', `${BASE}/runs`, ok({ runId: 'r1', status: 'queued' }, 202)).on('GET', RUN, polls);
  }

  describe('registration', () => {
    it('registers the four subcommands', () => {
      const program = new Command();
      cmd.registerDoctorCommands(program);
      const group = program.commands.find((c) => c.name() === 'doctor')!;
      expect(group.commands.map((c) => c.name())).toEqual(['run', 'status', 'history', 'report']);
    });

    it.each([
      ['a missing --ontology', ['status']],
      ['an unknown option', ['status', '--ontology', 'o1', '--colour']],
      ['an unknown subcommand', ['schedule']],
      ['no subcommand', []],
      ['a missing option value', ['history', '--ontology']],
    ])('exits 2 on %s, without calling the API', async (_name, args) => {
      expect(await cli(args, true)).toBe(2);
      expect(api.calls).toHaveLength(0);
    });

    it('exits 0 on --help', async () => {
      expect(await cli(['run', '--help'], true)).toBe(0);
      expect(printed()).toContain('--fail-on');
    });

    it.each([
      ['--fail-on', ['run', '--ontology', 'o1', '--wait', '--fail-on', 'info'], '--fail-on must be breaking or degraded'],
      ['--interval', ['run', '--ontology', 'o1', '--wait', '--interval', '0'], '--interval must be a whole number'],
      ['--limit', ['history', '--ontology', 'o1', '--limit', '1.5'], '--limit must be a whole number'],
      ['--format', ['report', '--ontology', 'o1', '--format', 'csv'], '--format must be json or md'],
      ['--fail-on without --wait', ['run', '--ontology', 'o1', '--fail-on', 'degraded'], '--fail-on needs --wait'],
    ])('exits 2 on a bad %s before calling the API', async (_name, args, message) => {
      expect(await cli(args)).toBe(2);
      expect(complained()).toContain(message);
      expect(printed()).toBe('');
      expect(api.calls).toHaveLength(0);
    });

    it.each([
      ['run', ['run', '--ontology', 'o1'], 'POST', `${BASE}/runs`],
      ['status', ['status', '--ontology', 'o1'], 'GET', BASE],
      ['history', ['history', '--ontology', 'o1'], 'GET', `${BASE}/runs`],
      ['report', ['report', '--ontology', 'o1', '--run', 'r1'], 'GET', `${RUN}/export`],
    ])('%s: a 403 goes to stderr with its code and exits 2', async (_name, args, method, path) => {
      api.on(method, path, refuse(403, 'FORBIDDEN', 'Missing permission ontologies:write'));
      expect(await cli(args)).toBe(2);
      expect(complained()).toContain('Missing permission ontologies:write [FORBIDDEN]');
      expect(printed()).toBe('');
    });
  });

  describe('ids', () => {
    const REAL = 'b3c1f0a2-1111-4222-8333-444455556666';
    const refused = refuse(400, 'BAD_REQUEST', 'Validation failed (uuid is expected)');

    it('names the malformed ontology id in one line', async () => {
      api.on('GET', BASE, refused);
      expect(await cli(['status', '--ontology', 'o1'])).toBe(2);
      expect(errs).toHaveLength(1);
      expect(complained()).toContain('"o1" is not an ontology id. Copy the id from the address of the ontology page');
      expect(complained()).not.toContain('uuid');
    });

    it('names the malformed run id when the ontology id is well formed', async () => {
      api.on('GET', `/ontologies/${REAL}/doctor/runs/last%20one/export`, refused);
      expect(await cli(['report', '--ontology', REAL, '--run', 'last one'])).toBe(2);
      expect(complained()).toContain('"last one" is not a run id. Copy the id from app doctor history');
    });

    it.each([
      ['--ontology', ['status', '--ontology', '']],
      ['--run', ['report', '--ontology', 'o1', '--run', '']],
    ])('refuses an empty %s without calling the API', async (name, args) => {
      expect(await cli(args)).toBe(2);
      expect(complained()).toContain(`${name} is empty`);
      expect(api.calls).toHaveLength(0);
    });
  });

  describe('run without --wait', () => {
    it('starts a quick check-up and says how to follow it', async () => {
      started(ok(run()));
      expect(await cli(['run', '--ontology', 'o1'])).toBe(0);
      expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${BASE}/runs`]);
      expect(api.calls[0].body).toEqual({ tier: 'quick' });
      expect(printed()).toContain('Check-up r1 queued');
      expect(printed()).toContain('app doctor status --ontology o1');
    });

    it('--full starts a full examination, and --json prints only the answer', async () => {
      started(ok(run()));
      expect(await cli(['run', '--ontology', 'o1', '--full', '--json'])).toBe(0);
      expect(api.calls[0].body).toEqual({ tier: 'full' });
      expect(JSON.parse(printed())).toEqual({ runId: 'r1', status: 'queued' });
      expect(errs).toEqual([]);
    });

    it('explains DOCTOR_RUNNING and exits 2', async () => {
      api.on('POST', `${BASE}/runs`, refuse(409, 'DOCTOR_RUNNING', 'A check-up is running'));
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(2);
      expect(complained()).toContain('already running on this ontology, so none was started');
      expect(complained()).toContain('app doctor status --ontology o1');
      expect(api.calls).toHaveLength(1);
    });

    it('exits 2 with the API message on another start error', async () => {
      api.on('POST', `${BASE}/runs`, () => ({ status: 502, body: '<html>bad gateway</html>' }));
      expect(await cli(['run', '--ontology', 'o1'])).toBe(2);
      expect(complained()).toContain('Failed to start the check-up (HTTP 502)');
    });
  });

  describe('run --wait', () => {
    const wait = (over: Partial<Parameters<typeof cmd.runDoctor>[0]> = {}) =>
      cmd.runDoctor({ ontology: 'o1', wait: true, sleep: noSleep, ...over });

    it('polls to the end, prints a healthy result and exits 0', async () => {
      started(ok(running()), ok(run()));
      const sleep = jest.fn(async (_ms: number) => undefined);
      const result = await wait({ sleep, intervalMs: 2000 });
      expect(result.exitCode).toBe(0);
      expect(sleep.mock.calls).toEqual([[2000]]);
      expect(api.count('GET', RUN)).toBe(2);
      expect(api.calls[1].signal).toBeInstanceOf(AbortSignal);
      expect(api.count('GET', FINDINGS)).toBe(0);
      expect(printed()).toContain('Step 2 of 10 · Read the tables and columns · 1 of 4');
      expect(printed()).toContain('Healthy');
      expect(printed()).toContain('0 breaking · 0 degraded · 0 inconclusive · 0 info');
      expect(printed()).toContain('2026-12-22 06:01 UTC (check-up, 1m 4s)');
      expect(printed()).toContain('app doctor report --ontology o1 --run r1 --format md');
      expect(printed()).not.toContain('Warning');
      expect(errs).toEqual([]);
    });

    it('lists the breaking findings and exits 1', async () => {
      started(ok(broken())).on('GET', FINDINGS, page([finding(1)]));
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(1);
      const query = new URL(api.calls[2].path, 'http://api.test').searchParams;
      expect(Object.fromEntries(query)).toEqual({ severity: 'breaking', acknowledged: 'false', page: '1', pageSize: '50' });
      expect(printed()).toContain('Needs treatment');
      expect(printed()).toMatch(/column_missing\s+dataset field orders\.column_1\s+remap_field/);
      expect(printed()).not.toContain('more');
    });

    it('reads the next page and prints at most 50 findings, saying how many are left out', async () => {
      started(ok(broken({ counts: counts({ breaking: 120 }) }))).on('GET', FINDINGS, findingsPages(120, 20));
      const result = await wait();
      expect(result.exitCode).toBe(1);
      expect(api.count('GET', FINDINGS)).toBe(3);
      expect(cmd.MAX_PRINTED_FINDINGS).toBe(50);
      expect(logs.filter((l) => l.startsWith('column_missing'))).toHaveLength(50);
      expect(printed()).toContain('orders.column_50 ');
      expect(printed()).not.toContain('orders.column_51 ');
      expect(printed()).toContain('and 70 more');
    });

    it('names the degraded findings after the breaking ones with --fail-on degraded, and only then', async () => {
      const bySeverity: Handler = (_init, url) => {
        const severity = url.searchParams.get('severity');
        const item = severity === 'breaking' ? finding(1) : { ...finding(2), code: 'graph_out_of_sync', severity, subject: { kind: 'ontology', key: 'graph:physical' }, treatment: { action: 'rebuild_ontology' } };
        return { body: { data: { items: [item], total: 1, page: 1, pageSize: 50 } } };
      };
      started(ok(broken({ counts: counts({ breaking: 1, degraded: 3 }) }))).on('GET', FINDINGS, bySeverity);
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(1);
      expect(printed()).not.toContain('Degraded findings');
      expect(api.count('GET', FINDINGS)).toBe(1);

      logs = [];
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--fail-on', 'degraded'])).toBe(1);
      expect(printed()).toMatch(/Breaking findings[\s\S]*orders\.column_1[\s\S]*Degraded findings[\s\S]*graph_out_of_sync\s+ontology graph:physical\s+rebuild_ontology\nand 2 more/);
      expect(printed()).toContain('graph_out_of_sync: The graph does not match the ontology, so the Data Agent may work from an incomplete copy.');
    });

    it('has no empty breaking table when only degraded findings are open', async () => {
      started(ok(run({ verdict: 'needs_attention', counts: counts({ degraded: 1 }) }))).on('GET', FINDINGS, page([finding(1)]));
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--fail-on', 'degraded'])).toBe(1);
      expect(printed()).toContain('Degraded findings');
      expect(printed()).not.toContain('Breaking findings');
    });

    it('explains each code once and says which findings are from an earlier full examination', () => {
      const item = (n: number, code: string, carriedFromCheckedAt: string | null) => ({ ...finding(n), code, carriedFromCheckedAt });
      const at = '2026-12-20T02:09:00Z';
      cmd.printFindings('degraded', [item(1, 'relationship_orphan_rows', at), item(2, 'relationship_orphan_rows', at), item(3, 'something_new', null)], 3);
      expect(logs.filter((l) => l.startsWith('relationship_orphan_rows: '))).toHaveLength(1);
      expect(printed()).not.toContain('something_new:');
      expect(printed()).toContain('2 of these are from the full examination of 2026-12-20 02:09 UTC. The next full examination tests them again.');
    });

    it('does not ask for another examination that would end the same way', () => {
      const item = (code: string, reason: string) => ({ ...finding(1), code, evidence: { reason }, treatment: { action: 'rerun_checkup' } });
      for (const [code, reasons] of Object.entries(cmd.SAME_RESULT)) {
        for (const reason of reasons) {
          logs.length = 0;
          cmd.printFindings('inconclusive', [item(code, reason)], 1);
          expect(printed()).toContain('by hand: another examination gives the same result');
          expect(printed()).not.toContain('rerun_checkup');
        }
        logs.length = 0;
        cmd.printFindings('inconclusive', [item(code, 'timeout')], 1);
        expect(printed()).toContain('rerun_checkup');
        expect(printed()).not.toContain('by hand');
      }
    });

    it('keeps a treatment that is not another check-up', () => {
      const item = { ...finding(1), code: 'query_key_inconclusive', evidence: { reason: 'input_type_not_supported' }, treatment: { action: 'change_query_input' } };
      cmd.printFindings('inconclusive', [item], 1);
      expect(printed()).toContain('change_query_input');
      expect(printed()).not.toContain('by hand');
    });

    it('knows the same reasons as the API', () => {
      const source = readFileSync(new URL('../../../../apps/api/src/ontologies/doctor/finding-text.ts', import.meta.url), 'utf8');
      const start = source.indexOf('export const SAME_RESULT');
      const table = source.slice(start, source.indexOf('\n};', start));
      const listed = [...table.matchAll(/^ {2}([a-z_]+): \{\n([\s\S]*?)^ {2}\},/gm)].map((m) => [m[1], [...m[2].matchAll(/^ {4}([a-z_]+):/gm)].map((r) => r[1])]);
      expect(Object.fromEntries(listed)).toEqual(cmd.SAME_RESULT);
    });

    describe('a model with several connections', () => {
      const item = (code: string, evidence: Record<string, unknown>) => ({ ...finding(1), code, evidence, treatment: { action: 'rerun_checkup' } });
      const between = { sourceKeys: ['ventas', 'ops'] };

      it('counts the unmatched keys of a sample, not rows', () => {
        const keys = item('relationship_orphan_rows', { ...between, sampledKeys: 5000, matchedKeys: 4800 });
        cmd.printFindings('degraded', [keys, keys], 2);
        expect(logs.filter((l) => l.startsWith('relationship_orphan_rows (between connections): Some of the sampled keys'))).toHaveLength(1);
        expect(printed()).not.toContain('Some rows');
        logs.length = 0;
        cmd.printFindings('degraded', [keys, item('relationship_orphan_rows', { orphanRows: 4 })], 2);
        expect(printed()).toContain('relationship_orphan_rows: Some rows');
        expect(printed()).toContain('Some of the sampled keys');
      });

      it.each(Object.entries({
        relationship_proof_inconclusive: ['source_unresolved', 'sample_too_small', 'unsupported_type'],
        metric_dry_run_inconclusive: ['cross_source_metric', 'source_unresolved'],
        verified_query_dry_run_inconclusive: ['verified_query_cross_source', 'verified_query_source_invalid', 'source_ambiguous'],
      }))('explains the reasons of %s', (code, reasons) => {
        for (const reason of reasons) {
          logs.length = 0;
          cmd.printFindings('inconclusive', [item(code, { reason })], 1);
          expect(printed()).toContain(`${code} (${reason}): ${cmd.SOURCE_REASONS[reason]}`);
          expect(printed()).toContain('by hand: another examination gives the same result');
        }
      });

      it('explains runs of whole numbers between connections, and prints what it did for one connection', () => {
        const code = 'relationship_proof_inconclusive';
        cmd.printFindings('inconclusive', [item(code, { ...between, reason: 'dense_integer_keys' })], 1);
        expect(printed()).toContain(`${code} (dense_integer_keys): ${cmd.DENSE_KEYS_BETWEEN}`);
        logs.length = 0;
        cmd.printFindings('inconclusive', [item(code, { reason: 'dense_integer_keys' })], 1);
        expect(printed()).not.toContain('(dense_integer_keys)');
      });

      it('says it in the words of the API', () => {
        const source = readFileSync(new URL('../../../../apps/api/src/ontologies/doctor/finding-text.ts', import.meta.url), 'utf8');
        for (const [reason, text] of [...Object.entries(cmd.SOURCE_REASONS), ['dense_integer_keys', cmd.DENSE_KEYS_BETWEEN]]) {
          expect(source).toContain(`  ${reason}: '${text}',`);
        }
      });
    });

    it('says "This one" when the only finding listed is from an earlier full examination', () => {
      cmd.printFindings('breaking', [{ ...finding(1), carriedFromCheckedAt: '2026-12-20T02:09:00Z' }], 1);
      expect(printed()).toContain('This one is from the full examination of 2026-12-20 02:09 UTC. The next full examination tests it again.');
    });

    it('prints the stages of a full examination, and the count of a stage as soon as there is one', async () => {
      started(
        ok(running('proving_relationships', 0, 0)),
        ok(running('proving_relationships', 2, 18)),
        ok(running('proving_relationships', 9, 18)),
        ok(running('dry_running_metrics', 0, 0)),
        ok(running('dry_running_metrics', 1, 7)),
        ok(running('dry_running_verified_queries', 1, 2)),
        ok(run({ tier: 'full' }))
      );
      expect((await wait({ full: true })).exitCode).toBe(0);
      expect(logs.filter((l) => l.startsWith('Step '))).toEqual([
        'Step 7 of 10 · Prove relationships',
        'Step 7 of 10 · Prove relationships · 2 of 18',
        'Step 8 of 10 · Dry-run metrics',
        'Step 8 of 10 · Dry-run metrics · 1 of 7',
        'Step 9 of 10 · Dry-run verified queries · 1 of 2',
      ]);
    });

    it('has a sentence for every finding code of the API', () => {
      const source = readFileSync(new URL('../../../../apps/api/src/ontologies/doctor/doctor.types.ts', import.meta.url), 'utf8');
      const codes = [...source.matchAll(/^ {2}([a-z_]+): \{ layer: '/gm)].map((m) => m[1]);
      expect(codes.length).toBeGreaterThanOrEqual(31);
      expect(codes.filter((code) => cmd.codeSentence(code) === null)).toEqual([]);
    });

    it('stops paging when a page is empty', async () => {
      api.on('GET', FINDINGS, [page([finding(1)], 9), page([], 9, 2)]);
      expect(await cmd.readFindings('o1', 'r1', 'breaking')).toHaveLength(1);
      expect(api.calls).toHaveLength(2);
    });

    it('keeps the exit code when the findings cannot be read', async () => {
      started(ok(broken())).on('GET', FINDINGS, refuse(500, 'INTERNAL', 'boom'));
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(1);
      expect(complained()).toContain('Could not list the breaking findings: boom [INTERNAL]');
      expect(printed()).toContain('Needs treatment');
    });

    it('passes on a degraded run by default and with --fail-on breaking', async () => {
      const degraded = run({ verdict: 'needs_attention', counts: counts({ degraded: 2 }) });
      started(ok(degraded));
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(0);
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--fail-on', 'breaking'])).toBe(0);
    });

    it('--fail-on degraded exits 1 on a degraded finding, and on a breaking one', async () => {
      started(ok(run({ verdict: 'needs_attention', counts: counts({ degraded: 2 }) }))).on('GET', FINDINGS, page([finding(1), finding(2)]));
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--fail-on', 'degraded'])).toBe(1);
      expect(api.count('GET', FINDINGS)).toBe(1);
      api.on('GET', RUN, ok(broken())).on('GET', FINDINGS, page([finding(1)]));
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--fail-on', 'degraded'])).toBe(1);
    });

    it('--fail-on degraded passes when only info and inconclusive are open', async () => {
      started(ok(run({ counts: counts({ info: 3, inconclusive: 1 }) })));
      expect((await wait({ failOn: 'degraded' })).exitCode).toBe(0);
    });

    it('does not read a missing count as a pass', () => {
      expect(cmd.exitCodeFor({ status: 'completed', counts: {} as never })).toBe(1);
      expect(cmd.exitCodeFor({ status: 'completed', counts: {} as never }, 'degraded')).toBe(1);
      expect(cmd.exitCodeFor({ status: 'running', counts: counts() })).toBe(1);
    });

    it.each([
      ['timeout', 'it took too long [timeout]'],
      ['model_unreadable', 'the semantic model could not be read [model_unreadable]'],
      ['something_new', '[something_new]'],
      [null, 'no reason recorded'],
    ])('exits 1 on a failed run (%s) and says why', async (errorCode, text) => {
      started(ok(run({ status: 'failed', verdict: null, errorCode })));
      expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(1);
      expect(printed()).toContain(`Check-up r1 failed: ${text}`);
      expect(printed()).not.toContain('Healthy');
      expect(printed()).not.toContain('Full report');
      expect(api.count('GET', FINDINGS)).toBe(0);
    });

    it('shows a check-up that took under a second as <1s, as real quick ones do', async () => {
      started(ok(run({ durationMs: 282 })));
      expect((await wait()).exitCode).toBe(0);
      expect(printed()).toContain('(check-up, <1s)');
    });

    it('exits 2 with the reason of the API when the full examination is not available', async () => {
      api.on('POST', `${BASE}/runs`, refuse(400, 'TIER_NOT_AVAILABLE', 'The full examination is not available yet'));
      expect(await cli(['run', '--ontology', 'o1', '--full', '--wait'])).toBe(2);
      expect(complained()).toContain('The full examination is not available yet [TIER_NOT_AVAILABLE]');
    });

    it('exits 1 on a cancelled run', async () => {
      started(ok(run({ tier: 'full', status: 'cancelled', verdict: null })));
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--full'])).toBe(1);
      expect(printed()).toContain('Full examination r1 was cancelled');
    });

    it('warns about checks that could not be decided, even when it passes', async () => {
      started(
        ok(
          run({
            verdict: 'needs_attention',
            counts: counts({ inconclusive: 1 }),
            layers: [
              { layer: 'source_warehouse', status: 'skipped', checked: 0, notes: ['graph_check_skipped'] },
              { layer: 'semantic_model', status: 'inconclusive', checked: 3 },
            ],
          })
        )
      );
      expect((await wait()).exitCode).toBe(0);
      expect(printed()).toContain(
        'Warning: 1 check could not be decided; not fully examined: source warehouse, semantic model. This is not a clean result.'
      );
      expect(printed()).toContain('Source warehouse: The graph was not compared with the ontology.');
      expect(printed()).not.toContain('graph_check_skipped');
    });

    it('prints layer notes as sentences with their count, unknown codes as words, and leaves them raw with --json', async () => {
      const notes = ['types_not_compared:66', 'full_results_stale', 'something_new:3'];
      started(ok(run({ layers: [{ layer: 'warehouse', status: 'ok', checked: 212, notes }] })));
      await wait();
      expect(logs.filter((l) => l.startsWith('Warehouse: '))).toEqual([
        'Warehouse: 66 column types were not compared.',
        'Warehouse: The results of the full examination are older than the model. Run a full examination.',
        'Warehouse: Something new: 3.',
      ]);

      expect(await cli(['run', '--ontology', 'o1', '--wait', '--json'])).toBe(0);
      expect(printed()).toContain('"types_not_compared:66"');
    });

    it('has the sentence of the Markdown report for every note code of the API', () => {
      const source = readFileSync(new URL('../../../../apps/api/src/ontologies/doctor/finding-text.ts', import.meta.url), 'utf8');
      const block = /const NOTES[^{]*\{\n([\s\S]*?)\n\};/.exec(source)![1];
      const codes = [...block.matchAll(/^ {2}([a-z_]+): \(/gm)].map((m) => m[1]);
      expect(codes).toHaveLength(13);
      for (const code of codes) {
        const spelled = `${code.charAt(0).toUpperCase()}${code.slice(1).replace(/_/g, ' ')}`;
        expect(cmd.noteText(code)).not.toContain(spelled);
      }
      expect(cmd.noteText('dataset_without_table:1')).toBe('1 dataset was not compared: the source is not a single table.');
      expect(cmd.noteText('schemas_not_listed:2')).toBe('2 schemas could not be listed, so new tables in them are unknown.');
      expect(cmd.noteText('stored_checks_not_run:3')).toBe('3 relationships and metrics have never been checked. A full examination tests them.');
      expect(cmd.noteText('stored_checks_not_run:1')).toBe('1 relationship or metric has never been checked. A full examination tests it.');
      expect(cmd.noteText('queries_sql_unread')).toBe('Some verified queries were not checked: the SQL could not be read.');
    });

    it('has no warning only when everything was checked', () => {
      expect(cmd.inconclusiveNotice({ counts: counts(), layers: [{ layer: 'a', status: 'issues', checked: 1 }] })).toBeNull();
      expect(cmd.inconclusiveNotice({ counts: counts({ inconclusive: 2 }), layers: [] })).toContain('2 checks could not be decided');
      expect(cmd.inconclusiveNotice({ counts: counts(), layers: [{ layer: 'a', status: 'skipped', checked: 0 }] })).toContain(
        'not fully examined: a'
      );
    });

    it('--json keeps stdout to the run and sends the warnings to stderr', async () => {
      const ended = broken({ counts: counts({ breaking: 1, inconclusive: 1 }) });
      started(networkDown, ok(running()), ok(ended));
      expect(await cli(['run', '--ontology', 'o1', '--wait', '--json', '--interval', '1'])).toBe(1);
      expect(JSON.parse(printed())).toEqual(ended);
      expect(complained()).toContain('Could not read the run (fetch failed)');
      expect(complained()).toContain('1 check could not be decided');
      expect(api.count('GET', FINDINGS)).toBe(0);
    });

    it('prints progress when the stage changes, and within a stage at most once a minute', async () => {
      let now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      started(ok(running('catalog', 1)), ok(running('catalog', 2)), ok(running('catalog', 3)), ok(running('saving', 0, 0)), ok(run()));
      // The second poll is 30 s after the first line, the third 60 s after it.
      await wait({ intervalMs: 30_000, sleep: async (ms) => void (now += ms) });
      const lines = logs.filter((l) => l.startsWith('Step '));
      expect(lines).toEqual(['Step 2 of 10 · Read the tables and columns · 1 of 4', 'Step 2 of 10 · Read the tables and columns · 3 of 4', 'Step 10 of 10 · Save the diagnosis']);
    });

    describe('when polls fail', () => {
      it('tries again after a network error, a 5xx, a 408 and a 429, and warns once', async () => {
        started(
          networkDown,
          refuse(503, 'UNAVAILABLE', 'restarting'),
          refuse(408, 'TIMEOUT', 'slow'),
          refuse(429, 'TOO_MANY_REQUESTS', 'slow down'),
          ok(run())
        );
        expect((await wait()).exitCode).toBe(0);
        expect(api.count('GET', RUN)).toBe(5);
        expect(errs).toHaveLength(1);
      });

      it.each([
        [403, 'FORBIDDEN'],
        [404, 'NOT_FOUND'],
      ])('gives up at once on a %s', async (status, code) => {
        started(refuse(status, code, 'no'));
        expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(2);
        expect(api.count('GET', RUN)).toBe(1);
        expect(complained()).toContain(`no [${code}]`);
      });

      it('gives up at once when nobody is signed in', async () => {
        started(() => {
          throw new Error('Not authenticated. Run: app auth login');
        });
        await expect(wait()).rejects.toThrow('Not authenticated');
        expect(api.count('GET', RUN)).toBe(1);
      });

      it('gives up after 30 failures in a row, and says the run may go on', async () => {
        started(networkDown);
        const sleep = jest.fn(async (_ms: number) => undefined);
        await expect(wait({ sleep })).rejects.toThrow(
          'Gave up after 30 failed tries: fetch failed. Run r1 may still be running on the server. Look with: app doctor status --ontology o1'
        );
        expect(cmd.MAX_POLL_FAILURES).toBe(30);
        expect(api.count('GET', RUN)).toBe(30);
        expect(sleep).toHaveBeenCalledTimes(29);
        expect(api.calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual([`${BASE}/runs`]);
      });

      it('counts only failures in a row', async () => {
        const failures = Array.from({ length: 29 }, () => networkDown);
        started(...failures, ok(running()), ...failures, ok(run()));
        expect((await wait()).exitCode).toBe(0);
        expect(api.count('GET', RUN)).toBe(60);
      });

      it('giving up exits 2', async () => {
        jest.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
          queueMicrotask(fn);
          return 0;
        }) as never);
        started(networkDown);
        expect(await cli(['run', '--ontology', 'o1', '--wait'])).toBe(2);
        expect(complained()).toContain('Gave up after 30 failed tries');
      });
    });

    describe('time limit', () => {
      let now: number;
      const sleep = async (ms: number) => void (now += ms);
      beforeEach(() => {
        now = Date.parse('2026-12-22T00:00:00Z');
        jest.spyOn(Date, 'now').mockImplementation(() => now);
      });

      it('stops waiting after 3 hours by default', async () => {
        started(ok(running()));
        const from = now;
        await expect(wait({ intervalMs: 60_000, sleep })).rejects.toThrow('Timed out waiting. Run r1 may still be running');
        expect(now - from).toBe(3 * 60 * 60 * 1000);
        expect(api.count('GET', RUN)).toBe(181);
      });

      it('takes a run that ends at the last poll', async () => {
        started(ok(running()), ok(running()), ok(run()));
        expect((await wait({ intervalMs: 5000, timeoutMs: 10_000, sleep })).exitCode).toBe(0);
      });

      it('applies while polls fail too', async () => {
        started(networkDown);
        await expect(wait({ intervalMs: 5000, timeoutMs: 10_000, sleep })).rejects.toThrow('Timed out waiting');
        expect(api.count('GET', RUN)).toBe(3);
      });
    });

    it('Ctrl-C stops the wait with 130 without cancelling the run, and the handler is removed afterwards', async () => {
      const before = process.listenerCount('SIGINT');
      const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      started(ok(running()), ok(run()));
      await wait({
        sleep: async () => {
          expect(process.listenerCount('SIGINT')).toBe(before + 1);
          (process.listeners('SIGINT').at(-1) as () => void)();
        },
      });
      expect(exit).toHaveBeenCalledWith(130);
      expect(complained()).toContain('Run r1 goes on');
      expect(api.calls.filter((c) => c.method === 'POST')).toHaveLength(1);
      expect(process.listenerCount('SIGINT')).toBe(before);
    });
  });

  describe('status', () => {
    const overview = (over: Record<string, unknown> = {}) => ({
      enabled: true,
      latest: run({ verdict: 'needs_attention', counts: counts({ degraded: 2 }), affectedConcepts: 3 }),
      previousFailure: null,
      live: null,
      ...over,
    });

    it('prints the latest verdict, counts and the last and next check-up', async () => {
      api.on('GET', BASE, ok(overview({ nextRunAt: '2026-12-23T06:00:00Z' })));
      expect(await cli(['status', '--ontology', 'o1'])).toBe(0);
      expect(printed()).toContain('Needs attention');
      expect(printed()).toContain('2 degraded');
      expect(printed()).toContain('3 affected');
      expect(printed()).toContain('2026-12-22 06:01 UTC');
      expect(printed()).toContain('2026-12-23 06:00 UTC');
      expect(printed()).not.toContain('switched off');
    });

    it('prints the live run and a newer failure, saying the verdict is older', async () => {
      api.on(
        'GET',
        BASE,
        ok(
          overview({
            enabled: false,
            live: {
              runId: 'r2',
              tier: 'full',
              trigger: 'manual',
              status: 'running',
              progress: progress('proving_relationships', 2, 9),
              startedAt: '2026-12-22T07:00:00Z',
            },
            previousFailure: { runId: 'r0', errorCode: 'interrupted', finishedAt: '2026-12-22T06:30:00Z' },
          })
        )
      );
      await cmd.showStatus({ ontology: 'o1' });
      expect(printed()).toContain('The Ontology Doctor is switched off.');
      expect(printed()).toContain('not scheduled');
      expect(printed()).toContain('Full examination r2 · Step 7 of 10 · Prove relationships · 2 of 9 · since 2026-12-22 07:00 UTC');
      expect(printed()).toContain('the last run failed (2026-12-22 06:30 UTC): the API restarted while it ran [interrupted].');
      expect(printed()).toContain('The verdict above is older.');
    });

    it('says when there is no completed check-up', async () => {
      api.on('GET', BASE, ok(overview({ latest: null })));
      await cmd.showStatus({ ontology: 'o1' });
      expect(printed()).toContain('No completed check-up yet');
      expect(printed()).not.toContain('Verdict');
    });

    it('--json prints the answer as it came', async () => {
      api.on('GET', BASE, ok(overview()));
      expect(await cli(['status', '--ontology', 'o1', '--json'])).toBe(0);
      expect(JSON.parse(printed())).toEqual(overview());
    });

    it('encodes the ontology id in the path', async () => {
      api.on('GET', '/ontologies/a%2Fb%3Fc/doctor', ok(overview()));
      await cmd.showStatus({ ontology: 'a/b?c', json: true });
      expect(api.calls[0].path).toBe('/ontologies/a%2Fb%3Fc/doctor');
    });
  });

  describe('history', () => {
    const runs = (total: number): Handler => (_init, url) => {
      const n = Number(url.searchParams.get('page'));
      const size = Number(url.searchParams.get('pageSize'));
      const all = Array.from({ length: total }, (_, i) => run({ id: `run-${i + 1}` }));
      return { body: { data: { items: all.slice((n - 1) * size, n * size), total, page: n, pageSize: size } } };
    };

    it('lists the runs, with no counts for one that did not complete', async () => {
      api.on(
        'GET',
        `${BASE}/runs`,
        page([run(), run({ id: 'r0', status: 'failed', verdict: null, errorCode: 'timeout', durationMs: 7_300_000 })])
      );
      expect(await cli(['history', '--ontology', 'o1'])).toBe(0);
      expect(api.calls[0].path).toBe(`${BASE}/runs?page=1&pageSize=20`);
      expect(printed()).toMatch(/r1\s+quick\s+manual\s+completed\s+Healthy\s+0\s+0\s+0\s+2026-12-22 06:00\s+1m 4s/);
      expect(printed()).toMatch(/r0\s+quick\s+manual\s+failed\s+timeout\s+-\s+-\s+-\s+2026-12-22 06:00\s+2h 1m/);
      expect(printed()).toContain('2 of 2 check-ups');
    });

    it('pages up to --limit', async () => {
      api.on('GET', `${BASE}/runs`, runs(400));
      const history = await cmd.listHistory({ ontology: 'o1', limit: 150 });
      expect(api.calls.map((c) => c.path)).toEqual([`${BASE}/runs?page=1&pageSize=100`, `${BASE}/runs?page=2&pageSize=100`]);
      expect(history.items).toHaveLength(150);
      expect(history.items[149].id).toBe('run-150');
      expect(printed()).toContain('150 of 400 check-ups');
    });

    it('stops at the total, and --json prints items and total', async () => {
      api.on('GET', `${BASE}/runs`, runs(3));
      expect(await cli(['history', '--ontology', 'o1', '--limit', '500', '--json'])).toBe(0);
      expect(api.calls).toHaveLength(1);
      const out = JSON.parse(printed()) as { items: unknown[]; total: number };
      expect([out.items.length, out.total]).toEqual([3, 3]);
    });

    it('says when there are none', async () => {
      api.on('GET', `${BASE}/runs`, page([]));
      await cmd.listHistory({ ontology: 'o1' });
      expect(printed()).toContain('No check-ups yet');
    });
  });

  describe('report', () => {
    let dir: string;
    let stdout: Buffer[];
    // A BOM, CRLF and LF line ends, bytes that are not UTF-8, and no final newline.
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{\r\n "a": "é"\n}\r\n'), randomBytes(4096), Buffer.from([0x00, 0xff, 0xfe])]);
    const exported: Handler = () => ({ bytes });

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'doctor-report-'));
      stdout = [];
      jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: Uint8Array | string) => {
        stdout.push(Buffer.from(chunk));
        return true;
      }) as never);
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('--out writes the bytes of the API, replacing the file', async () => {
      api.on('GET', `${RUN}/export`, exported);
      const file = join(dir, 'report.json');
      writeFileSync(file, Buffer.alloc(20_000, 1));
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1', '--out', file])).toBe(0);
      expect(readFileSync(file).equals(bytes)).toBe(true);
      expect(api.calls.map((c) => c.path)).toEqual([`${RUN}/export?format=json`]);
      expect(printed()).toContain(`Wrote ${file}`);
      expect(stdout).toEqual([]);
    });

    it.each([[[] as string[]], [['--out', '-']]])('writes the bytes and nothing else to stdout %j', async (extra) => {
      api.on('GET', `${RUN}/export`, exported);
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1', '--format', 'md', ...extra])).toBe(0);
      expect(Buffer.concat(stdout).equals(bytes)).toBe(true);
      expect(api.calls[0].path).toBe(`${RUN}/export?format=md`);
      expect(logs).toEqual([]);
      expect(errs).toEqual([]);
    });

    it('takes the latest completed run when none is named', async () => {
      api.on('GET', BASE, ok({ enabled: true, latest: run(), previousFailure: null, live: null })).on('GET', `${RUN}/export`, exported);
      const result = await cmd.writeReport({ ontology: 'o1' });
      expect(result).toEqual({ runId: 'r1', path: null, bytes: bytes.length });
    });

    it('exits 2 when there is no completed check-up', async () => {
      api.on('GET', BASE, ok({ enabled: true, latest: null, previousFailure: null, live: null }));
      expect(await cli(['report', '--ontology', 'o1'])).toBe(2);
      expect(complained()).toContain('No completed check-up yet');
      expect(stdout).toEqual([]);
    });

    it('says so in plain words when the API is older than the export', async () => {
      api.on('GET', `${RUN}/export`, refuse(404, 'NOT_FOUND', 'Cannot GET /api/ontologies/o1/doctor/runs/r1/export?format=json'));
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1'])).toBe(2);
      expect(complained()).toContain('This API cannot export reports yet');
      expect(complained()).not.toContain('Cannot GET');
      expect(stdout).toEqual([]);
    });

    it('writes no file when the export is refused', async () => {
      api.on('GET', `${RUN}/export`, refuse(404, 'NOT_FOUND', 'No such run'));
      const file = join(dir, 'report.json');
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1', '--out', file])).toBe(2);
      expect(existsSync(file)).toBe(false);
      expect(complained()).toContain('No such run [NOT_FOUND]');
      expect(stdout).toEqual([]);
    });

    it.each([
      ['a run that is not completed', refuse(409, 'DOCTOR_NOT_COMPLETED', 'Only a completed check-up can be exported'), 'Only a completed check-up can be exported [DOCTOR_NOT_COMPLETED]'],
      [
        'too many exports',
        (() => ({ status: 429, headers: { 'Retry-After': '42' }, body: { code: 'TOO_MANY_REQUESTS', message: 'Too many exports; try again later' } })) as Handler,
        'Too many requests. Try again in 42 seconds [TOO_MANY_REQUESTS]',
      ],
    ])('%s: exits 2 and leaves an existing file as it was', async (_name, handler, message) => {
      api.on('GET', `${RUN}/export`, handler);
      const file = join(dir, 'report.json');
      writeFileSync(file, 'the older report');
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1', '--out', file])).toBe(2);
      expect(complained()).toContain(message);
      expect(readFileSync(file, 'utf8')).toBe('the older report');
    });

    it('exits 2 when the file cannot be written', async () => {
      api.on('GET', `${RUN}/export`, exported);
      expect(await cli(['report', '--ontology', 'o1', '--run', 'r1', '--out', join(dir, 'missing', 'r.json')])).toBe(2);
      expect(complained()).toContain('ENOENT');
    });
  });

  describe('CLI colour rule', () => {
    it('uses no chalk and no ANSI escape in doctor.ts', () => {
      const source = readFileSync(fileURLToPath(new URL('../../src/commands/doctor.ts', import.meta.url)), 'utf-8');
      expect(source).not.toMatch(/from ['"]chalk['"]/);
      for (const escape of ['\\x1b[', '\\u001b[', '\\033[', '\x1b[']) expect(source).not.toContain(escape);
    });
  });
});
