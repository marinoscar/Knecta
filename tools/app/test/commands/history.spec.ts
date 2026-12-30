import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { Command } from 'commander';

/**
 * `app history …` (CH.16, #1177) through the real API client against a small
 * HTTP server that answers like the API. People and elements are invented.
 */

const config = { apiUrl: '' };
let signedIn = true;
jest.unstable_mockModule('../../src/utils/config.js', () => ({ config }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => (signedIn ? { accessToken: 'access', refreshToken: 'refresh' } : null),
  saveTokens: () => undefined,
  isTokenExpired: () => false,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ refreshAccessToken: () => undefined }));

const { setColorEnabled } = await import('../../src/utils/brand.js');
const { resetCliTime, setUtc } = await import('../../src/utils/time.js');
const { MARKS, MAX_ELEMENTS, MAX_LIST, registerHistoryCommands } = await import('../../src/commands/history.js');

const MODEL = '11111111-1111-1111-1111-111111111111';
const ONTOLOGY = '22222222-2222-2222-2222-222222222222';
const MODEL_PATH = `/semantic-models/${MODEL}/history`;
const ONTOLOGY_PATH = `/ontologies/${ONTOLOGY}/business/history`;

const edited = {
  version: 48,
  action: 'element_edited',
  createdAt: '2026-12-26T15:14:09.000Z',
  actor: { id: '33333333-3333-3333-3333-333333333333', displayName: 'Javier Castillo' },
  counts: { metric: { added: 0, changed: 1, removed: 0, affected: 1 } },
  labels: [{ kind: 'metric', key: 'net_revenue', fields: ['expression', 'description'] }],
  elementCount: 1,
  reason: null,
  fileName: null,
  restoredFromVersion: null,
  semanticModel: null,
  renamedDomains: null,
  contextChange: null,
  regenerationScope: undefined,
  current: true,
  pin: null,
  marks: [],
  untrackedBefore: false,
  detailOmitted: false,
};
const imported = {
  ...edited,
  version: 47,
  action: 'imported',
  actor: null,
  labels: ['orders', 'customers', 'orders.total'].map((key) => ({ kind: 'dataset', key, fields: [] })),
  elementCount: 1204,
  current: false,
  pin: { name: 'Before year end', by: null, at: '2026-12-26T16:00:00.000Z' },
  marks: ['before_restore', 'ontology_build'],
  untrackedBefore: true,
};
/** Only check statuses changed: the API names the affected elements. */
const rechecked = {
  ...edited,
  version: 45,
  action: 'metric_checked',
  counts: { metric: { added: 0, changed: 0, removed: 0, affected: 4 } },
  labels: ['margin', 'net_revenue', 'orders_count'].map((key) => ({ kind: 'metric', key, fields: ['check_status'] })),
  elementCount: 0,
  current: false,
};
const baseline = { ...edited, version: 40, action: 'baseline', actor: null, counts: {}, labels: [], elementCount: 0, current: false };
const restored = { ...edited, version: 46, action: 'restored', restoredFromVersion: 41, current: false };

const connected = { ...baseline, version: 44, action: 'data_connected', actor: edited.actor, semanticModel: { id: '44444444-4444-4444-4444-444444444444', name: 'Procurement' } };

const paged = (items: unknown[], total = items.length) => ({
  items,
  total,
  page: 1,
  pageSize: 25,
  totalPages: 1,
  currentVersion: 48,
  historyStartsAt: '2026-11-02T08:00:00.000Z',
  retentionDays: 365,
});

const element = (over: Record<string, unknown> = {}) => ({
  lineageId: '44444444-4444-4444-4444-444444444444',
  parentLineageId: null,
  elementId: null,
  kind: 'metric',
  key: 'net_revenue',
  previousKey: null,
  change: 'changed',
  fields: ['expression', 'check_status'],
  affectedOnly: false,
  before: { fragment: { name: 'net_revenue', expression: 'SUM(a)' }, row: null },
  after: { fragment: { name: 'net_revenue', expression: 'SUM(b)' }, row: null },
  usedBy: { verifiedQueries: 2, concepts: 0, metrics: 1 },
  ...over,
});
const detail = (elements: unknown[], over: Record<string, unknown> = {}) => ({
  ...edited,
  previousVersion: 47,
  restorableWhole: false,
  items: elements,
  total: elements.length,
  page: 1,
  pageSize: 200,
  totalPages: 1,
  ...over,
});

interface Reply {
  status?: number;
  body?: unknown;
}

describe('app history', () => {
  let server: Server;
  let requests: URL[];
  let methods: Array<string | undefined>;
  let routes: Record<string, (query: URLSearchParams) => Reply>;
  let logs: string[];
  let errs: string[];

  const stdout = (): string => logs.join('\n');

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      requests.push(url);
      methods.push(req.method);
      const handler = routes[url.pathname.replace('/api', '')];
      const reply: Reply = handler
        ? handler(url.searchParams)
        : { status: 404, body: { code: 'NOT_FOUND', message: `Cannot GET ${url.pathname}` } };
      const ok = (reply.status ?? 200) < 400;
      res.writeHead(reply.status ?? 200);
      res.end(JSON.stringify(ok ? { data: reply.body, meta: { timestamp: 'now' } } : reply.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    config.apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });

  beforeEach(() => {
    setColorEnabled(false);
    signedIn = true;
    // As with --utc: the times do not depend on the machine, and no call reads the profile.
    resetCliTime();
    setUtc(true);
    requests = [];
    methods = [];
    logs = [];
    errs = [];
    routes = {};
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errs.push(args.join(' ')));
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
  });
  afterEach(() => {
    // Read-only, always.
    expect(methods.every((method) => method === 'GET')).toBe(true);
    jest.restoreAllMocks();
  });

  const run = (...args: string[]): Promise<unknown> => {
    const program = new Command().configureOutput({ writeErr: (text) => void errs.push(text) });
    registerHistoryCommands(program);
    return program.parseAsync(['history', ...args], { from: 'user' });
  };
  /** Runs a command that must exit 2 and returns what it printed as the error. */
  const failing = async (...args: string[]): Promise<string> => {
    errs = [];
    await expect(run(...args)).rejects.toThrow('exit 2');
    return errs.join('\n');
  };

  describe('arguments', () => {
    it.each([
      [[], 'Give one of --model <id> and --ontology <id>'],
      [['--model', MODEL, '--ontology', ONTOLOGY], 'Give one of --model <id> and --ontology <id>'],
      [['--model', ''], '--model is empty'],
      [['--ontology', ' '], '--ontology is empty'],
      [['--model', MODEL, '--restore'], "unknown option '--restore'"],
    ])('refuses %j before any request', async (args, message) => {
      expect(await failing('list', ...args)).toContain(message);
      expect(await failing('show', '48', ...args)).toContain(message);
      expect(requests).toEqual([]);
    });

    it.each(['0', '-1', '2.5', 'ten', '', '1e2'])('refuses --limit "%s"', async (limit) => {
      expect(await failing('list', '--model', MODEL, `--limit=${limit}`)).toContain('--limit must be a whole number of 1 or more');
      expect(requests).toEqual([]);
    });

    it('refuses a --limit over the maximum, a version that is no number and a missing version', async () => {
      expect(await failing('list', '--model', MODEL, '--limit', String(MAX_LIST + 1))).toContain('--limit can be at most 1,000');
      for (const version of ['latest', '0', '4.8']) {
        expect(await failing('show', version, '--model', MODEL)).toContain('<version> must be a whole number of 1 or more');
      }
      expect(await failing('show', '--model', MODEL)).toContain("missing required argument 'version'");
      expect(requests).toEqual([]);
    });
  });

  describe('list', () => {
    it('names the semantic model that a version connected', async () => {
      routes[ONTOLOGY_PATH] = () => ({ body: paged([connected]) });
      routes[`${ONTOLOGY_PATH}/44`] = () => ({ body: { ...detail([]), ...connected } });
      await run('list', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('Data connected: Procurement');
      logs = [];
      await run('show', '44', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('Data connected: Procurement');
    });

    it('says that a model was connected, without a name, when the reader has no access to it (#1380)', async () => {
      const hidden = { ...connected, semanticModel: { hidden: true } };
      routes[ONTOLOGY_PATH] = () => ({ body: paged([hidden]) });
      routes[`${ONTOLOGY_PATH}/44`] = () => ({ body: { ...detail([]), ...hidden } });
      await run('list', '--ontology', ONTOLOGY);
      expect(stdout()).toMatch(/44 .*Data connected: a semantic model you have no access to {2}/);
      await run('show', '44', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('Version 44 · Data connected: a semantic model you have no access to');
      expect(stdout()).not.toContain('undefined');
      logs = [];
      await run('list', '--ontology', ONTOLOGY, '--json');
      expect(JSON.parse(stdout()).items[0].semanticModel).toEqual({ hidden: true });
    });

    it('names the domains that an import renamed, on one line and without terminal codes', async () => {
      const domains = [{ from: 'Sa\u001b[31mles', to: 'Selling\nmore' }];
      const one = { ...imported, renamedDomains: { total: 1, domains } };
      const many = { ...imported, version: 46, renamedDomains: { total: 3, domains: [...domains, { from: 'Stock', to: 'Inventory' }] } };
      const none = { ...imported, version: 45, renamedDomains: null };
      routes[ONTOLOGY_PATH] = () => ({ body: paged([one, many, none]) });
      routes[`${ONTOLOGY_PATH}/47`] = () => ({ body: { ...detail([]), ...one } });
      await run('list', '--ontology', ONTOLOGY);
      expect(stdout()).toMatch(/47 .*Imported; renamed the domain Sales to Selling more {2}/);
      expect(stdout()).toMatch(/46 .*Imported; renamed the domains Sales to Selling more, Stock to Inventory and 1 more {2}/);
      expect(stdout()).toMatch(/45 .*Imported {2}/);
      logs = [];
      await run('show', '47', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('Imported; renamed the domain Sales to Selling more');
    });

    it('says what changed of the context and what a regeneration was asked for', async () => {
      const zero = { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };
      const context = { ...edited, action: 'context_updated', counts: {}, labels: [], elementCount: 0 };
      const some = { ...context, contextChange: { ...zero, notesAdded: 1, filesReplaced: 2 } };
      const all = {
        ...context,
        version: 47,
        contextChange: { notesAdded: 2, notesChanged: 1, notesRemoved: 3, filesAdded: 1, filesReplaced: 1, filesRemoved: 2 },
      };
      const empty = { ...context, version: 46, contextChange: zero };
      const older = { ...context, version: 45, contextChange: undefined };
      const scoped = { ...edited, version: 44, action: 'regenerated', regenerationScope: 'context_change' };
      const other = { ...edited, version: 43, action: 'regenerated', regenerationScope: 'datasets' };
      routes[MODEL_PATH] = () => ({ body: paged([some, all, empty, older, scoped, other]) });
      routes[`${MODEL_PATH}/48`] = () => ({ body: { ...detail([]), ...some } });
      routes[`${MODEL_PATH}/44`] = () => ({ body: { ...detail([]), ...scoped } });
      await run('list', '--model', MODEL);
      expect(stdout()).toMatch(/48 .*Context updated: 1 note added, 2 files replaced {2}/);
      expect(stdout()).toMatch(/47 .*Context updated: 2 notes added, 1 note changed, 3 notes removed, 1 file added, 1 file replaced, 2 files removed {2}/);
      expect(stdout()).toMatch(/46 .*Context updated {2}/);
      expect(stdout()).toMatch(/45 .*Context updated {2}/);
      expect(stdout()).toMatch(/44 .*Regenerated: what a changed context affects {2}/);
      expect(stdout()).toMatch(/43 .*Regenerated {2}/);
      logs = [];
      await run('show', '48', '--model', MODEL);
      expect(stdout()).toContain('Version 48 · Context updated: 1 note added, 2 files replaced');
      logs = [];
      await run('show', '44', '--model', MODEL);
      expect(stdout()).toContain('Version 44 · Regenerated: what a changed context affects');
    });

    it('prints the versions of a semantic model with UTC times', async () => {
      routes[MODEL_PATH] = () => ({ body: paged([edited, imported, restored, rechecked, baseline], 48) });
      await run('list', '--model', MODEL);
      expect(Object.fromEntries(requests[0].searchParams)).toEqual({ page: '1', pageSize: '25' });
      const text = stdout();
      expect(text).toContain('Change history · semantic model');
      expect(text).toMatch(/Starts +2026-11-02 08:00 UTC/);
      expect(text).toMatch(/Kept for +365 days/);
      expect(text).toContain('TIME (UTC)');
      expect(text).toMatch(/48 +2026-12-26 15:14 +Javier Castillo +Element edited +net_revenue +Current/);
      expect(text).toMatch(
        /47 +2026-12-26 15:14 +No person +Imported +orders, customers, orders\.total and 1,201 more +Pinned: Before year end, Before restore, Ontology built, Unrecorded change before/
      );
      expect(text).toMatch(/46 .*Restored from version 41/);
      expect(text).toMatch(/45 .*Metric checked +margin, net_revenue, orders_count and 1 more \(affected\)/);
      expect(text).toMatch(/40 .*No person +Baseline +-/);
      expect(text).toContain('The newest 5 of 48 versions. Use --limit to list more.');
      expect(requests).toHaveLength(1);
    });

    it('reads the business layer of an ontology, with no retention limit', async () => {
      routes[ONTOLOGY_PATH] = () => ({ body: { ...paged([{ ...edited, action: 'concept_edited' }]), retentionDays: 0 } });
      await run('list', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('Change history · business layer');
      expect(stdout()).toContain('Concept edited');
      expect(stdout()).toMatch(/Kept for +No limit/);
      expect(stdout()).not.toContain('The newest');
    });

    it('says when an ontology has no business layer', async () => {
      routes[ONTOLOGY_PATH] = () => ({ body: { ...paged([]), currentVersion: 0, historyStartsAt: null } });
      await run('list', '--ontology', ONTOLOGY);
      expect(stdout()).toContain('This ontology has no business layer yet.');
      expect(stdout()).not.toContain('Current version');
    });

    it('says when nothing is recorded', async () => {
      routes[MODEL_PATH] = () => ({ body: { ...paged([]), historyStartsAt: null } });
      await run('list', '--model', MODEL);
      expect(stdout()).toMatch(/Starts +-/);
      expect(stdout()).toContain('No versions are recorded.');
    });

    it('reads further pages up to --limit, once per version when a new one moves the pages', async () => {
      const page = (from: number, size: number) => Array.from({ length: size }, (_, i) => ({ ...edited, version: from - i }));
      // Version 301 was written after the first page was read, so the second starts with 201 again.
      routes[MODEL_PATH] = (q) => ({ body: paged(page(q.get('page') === '1' ? 300 : 201 - (Number(q.get('page')) - 2) * 100, 100), 300) });
      await run('list', '--model', MODEL, '--limit', '150', '--json');
      const printed = JSON.parse(stdout());
      expect(requests.map((url) => url.search)).toEqual(['?page=1&pageSize=100', '?page=2&pageSize=100']);
      expect(printed.items.map((v: { version: number }) => v.version)).toEqual(Array.from({ length: 150 }, (_, i) => 300 - i));
      expect(printed).toMatchObject({ total: 300, currentVersion: 48, retentionDays: 365, historyStartsAt: '2026-11-02T08:00:00.000Z' });
    });

    it('stops at the last page, and prints the items unchanged with --json', async () => {
      routes[MODEL_PATH] = () => ({ body: paged([edited, imported]) });
      await run('list', '--model', MODEL, '--limit', '100', '--json');
      expect(requests).toHaveLength(1);
      expect(JSON.parse(stdout()).items).toEqual([edited, imported]);
    });
  });

  describe('show', () => {
    it('prints the changed and the affected elements, and what uses them', async () => {
      routes[`${MODEL_PATH}/48`] = () => ({
        body: detail(
          [
            element({ previousKey: 'revenue' }),
            element({ kind: 'field', key: 'orders.total', change: 'added', fields: [], usedBy: { verifiedQueries: null, concepts: 1, metrics: 0 } }),
            element({ key: 'orders.note', kind: 'field', change: 'removed', usedBy: { verifiedQueries: 0, concepts: 0, metrics: 0 } }),
            element({ key: 'margin', affectedOnly: true, fields: ['check_status'], usedBy: { verifiedQueries: null, concepts: null, metrics: null } }),
          ],
          { reason: 'Refunds were\ncounted twice', fileName: 'sales.yaml' }
        ),
      });
      await run('show', '48', '--model', MODEL);
      const text = stdout();
      expect(text).toContain('Version 48 · Element edited');
      expect(text).toMatch(/Time +2026-12-26 15:14 UTC\nPerson +Javier Castillo\nChanges +metric: 1 changed, 1 affected\n/);
      expect(text).toMatch(/Reason +Refunds were counted twice\nFile +sales\.yaml\nVersion before +47\nMarks +Current/);
      const [changed, affected] = text.split('Affected, not changed (1)');
      expect(changed).toContain('Changed (3)');
      expect(changed).toMatch(/Changed +Metric +net_revenue \(was revenue\) +expression, check status +1 metric, 2 verified queries\n/);
      expect(changed).toMatch(/Added +Field +orders\.total +- +1 concept, verified queries not known\n/);
      expect(changed).toMatch(/Removed +Field +orders\.note +expression, check status +-\n/);
      expect(changed).not.toContain('margin');
      expect(affected).toMatch(/Affected +Metric +margin +check status +Not known/);
      // The definitions are printed only when asked for.
      expect(text).not.toContain('SUM(');
      expect(requests.map((url) => url.search)).toEqual(['?page=1&pageSize=200']);
    });

    it('explains an unrecorded change, a version without details and one without elements', async () => {
      routes[`${ONTOLOGY_PATH}/40`] = () => ({
        body: detail([], { ...baseline, previousVersion: null, untrackedBefore: true, detailOmitted: true }),
      });
      await run('show', '40', '--ontology', ONTOLOGY);
      const text = stdout();
      expect(text).toMatch(/Person +No person\nChanges +-\nVersion before +None kept/);
      expect(text).toContain('A change made before this version was not recorded');
      expect(text).toContain('too many elements to record one by one');
      expect(text).toContain('No elements are recorded for this version.');
    });

    it('drops terminal codes from names', async () => {
      routes[`${MODEL_PATH}/48`] = () => ({ body: detail([element({ key: '\u001b[31mnet\u0007_revenue' })]) });
      await run('show', '48', '--model', MODEL);
      // eslint-disable-next-line no-control-regex
      expect(stdout()).not.toMatch(/[\u0007\u001b]/);
    });

    const many = (total: number) => (q: URLSearchParams) => {
      const start = (Number(q.get('page')) - 1) * 200;
      const items = Array.from({ length: Math.max(0, Math.min(200, total - start)) }, (_, i) => element({ key: `m${start + i}` }));
      return { body: detail(items, { total, totalPages: Math.ceil(total / 200) }) };
    };

    it('reads every page of elements', async () => {
      routes[`${MODEL_PATH}/48`] = many(450);
      await run('show', '48', '--model', MODEL, '--json');
      const printed = JSON.parse(stdout());
      expect(printed.items.map((e: { key: string }) => e.key)).toEqual(Array.from({ length: 450 }, (_, i) => `m${i}`));
      expect(printed.items[0]).toEqual(element({ key: 'm0' }));
      expect(printed).toMatchObject({ version: 48, previousVersion: 47, restorableWhole: false, total: 450 });
      // The pages are one list now.
      expect(printed).not.toHaveProperty('page');
      expect(printed).not.toHaveProperty('totalPages');
      expect(requests).toHaveLength(3);
      expect(errs).toEqual([]);
    });

    it('stops at the limit and says so only when more elements exist', async () => {
      routes[`${MODEL_PATH}/48`] = many(MAX_ELEMENTS);
      await run('show', '48', '--model', MODEL);
      expect(stdout()).toContain('Changed (2,000)');
      expect(stdout()).not.toContain('Only the first');

      routes[`${MODEL_PATH}/48`] = many(MAX_ELEMENTS + 1);
      logs = [];
      await run('show', '48', '--model', MODEL);
      expect(stdout()).toContain('Only the first 2,000 of 2,001 elements are included.');

      logs = [];
      await run('show', '48', '--model', MODEL, '--json');
      expect(JSON.parse(stdout()).items).toHaveLength(MAX_ELEMENTS);
      expect(errs.join('\n')).toContain('Only the first 2,000 of 2,001');
    });
  });

  describe('time zone', () => {
    beforeEach(() => {
      resetCliTime();
      routes['/auth/me'] = () => ({ body: { timeZone: 'America/Mexico_City' } });
      routes[MODEL_PATH] = () => ({ body: paged([edited]) });
      routes[`${MODEL_PATH}/48`] = () => ({ body: detail([element()]) });
    });

    it('prints the times in the zone of the profile, and names it', async () => {
      await run('list', '--model', MODEL);
      expect(stdout()).toMatch(/Starts +2026-11-02 02:00 America\/Mexico_City/);
      expect(stdout()).toContain('TIME (America/Mexico_City)');
      expect(stdout()).toMatch(/48 +2026-12-26 09:14 +Javier Castillo/);
      await run('show', '48', '--model', MODEL);
      expect(stdout()).toMatch(/Time +2026-12-26 09:14 America\/Mexico_City/);
    });

    it('keeps the times of the API with --json, and does not read the profile', async () => {
      await run('list', '--model', MODEL, '--json');
      expect(JSON.parse(stdout())).toMatchObject({ historyStartsAt: '2026-11-02T08:00:00.000Z', items: [{ createdAt: edited.createdAt }] });
      logs = [];
      await run('show', '48', '--model', MODEL, '--json');
      expect(JSON.parse(stdout()).createdAt).toBe(edited.createdAt);
      expect(requests.map((url) => url.pathname)).not.toContain('/api/auth/me');
    });
  });

  describe('errors', () => {
    it('prints the message and code of the API and exits 2', async () => {
      routes[`${MODEL_PATH}/7`] = () => ({
        status: 404,
        body: { code: 'HISTORY_VERSION_NOT_FOUND', message: 'This version is not in the history' },
      });
      expect(await failing('show', '7', '--model', MODEL)).toBe('✖ This version is not in the history [HISTORY_VERSION_NOT_FOUND]');
      routes[MODEL_PATH] = () => ({ status: 403, body: { code: 'FORBIDDEN', message: 'Missing permissions: semantic_models:read' } });
      expect(await failing('list', '--model', MODEL, '--json')).toContain('Missing permissions: semantic_models:read');
      expect(logs).toEqual([]);
      routes[MODEL_PATH] = () => ({
        status: 429,
        body: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests for the change history. Try again later.', details: { retryAfterSeconds: 42 } },
      });
      expect(await failing('list', '--model', MODEL)).toContain('Try again in 42 seconds [TOO_MANY_REQUESTS]');
    });

    it('explains an older API, a malformed id, an answer without a body and a missing sign-in', async () => {
      expect(await failing('list', '--model', MODEL)).toContain('This API has no change history yet. Update Knecta to use it');
      const malformed = () => ({ status: 400, body: { code: 'BAD_REQUEST', message: 'id: Validation failed (uuid is expected)' } });
      routes['/semantic-models/sales/history'] = malformed;
      routes['/ontologies/sales/business/history'] = malformed;
      expect(await failing('list', '--model', 'sales')).toContain('"sales" is not a semantic model id');
      expect(await failing('list', '--ontology', 'sales')).toContain('"sales" is not an ontology id');
      routes[MODEL_PATH] = () => ({ status: 502 });
      expect(await failing('list', '--model', MODEL)).toContain('Failed to read the change history (HTTP 502)');
      signedIn = false;
      expect(await failing('list', '--model', MODEL)).toContain('app auth login');
    });
  });

  it('has the fields of the API', () => {
    const source = (file: string): string => readFileSync(fileURLToPath(new URL(`../../../../apps/api/src/change-history/${file}`, import.meta.url)), 'utf-8');
    const responses = source('history.responses.ts');
    const block = (from: string, to: string): string => responses.slice(responses.indexOf(from), responses.indexOf(to));
    const names = (text: string): string[] => [...text.matchAll(/^ {2,4}(\w+)(?::|,$)/gm)].map(([, name]) => name);
    expect(names(block('const version = {', 'export const HistoryVersionSchema')).sort()).toEqual(Object.keys(edited).sort());
    expect(names(block('const HistoryElementSchema', 'export const HistoryVersionDetailSchema')).sort()).toEqual(Object.keys(element()).sort());
    const [, marks] = /HISTORY_MARKS = \[([^\]]+)\]/.exec(source('history-view.ts')) ?? [];
    expect([...(marks ?? '').matchAll(/'(\w+)'/g)].map(([, mark]) => mark)).toEqual(Object.keys(MARKS));
  });

  it('has only the two reading commands', () => {
    const program = new Command();
    registerHistoryCommands(program);
    expect(program.commands[0].commands.map((command) => command.name())).toEqual(['list', 'show']);
  });
});
