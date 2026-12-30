/** What a run learns from views and SQL files (#1347): every way a source can end, over a fake warehouse and store. */
import type { ViewDefinitionsResult } from '../../../connections/drivers/driver.interface';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import type { RunContextPart } from '../../context/run-context.service';
import type { RunSource } from '../../sources/run-sources';
import { allViewsListed, collectRunEvidence, MAX_VIEWS_PER_RUN, type CollectRunEvidenceInput } from '../collect-run-evidence';
import type { EvidenceTableInput } from '../vocabulary';

const source = (key: string, dbType = 'postgresql'): RunSource => ({ key, connectionId: `conn-${key}`, connectionName: key, dbType, databaseName: `${key}db`, position: 0 }) as RunSource;

const table = (sourceKey: string, name: string, database = `${sourceKey}db`): EvidenceTableInput => ({
  sourceKey,
  database,
  schema: 'public',
  name,
  columns: ['id', 'customer_id', 'amount'].map((c) => ({ name: c, isText: false, distinctCount: null })),
});

const view = (name: string, definition = 'SELECT o.id FROM public.orders o JOIN public.customers c ON c.id = o.customer_id') => ({ schema: 'public', name, definition });
const listed = (views = [view('v_orders')], unreadable = 0, leftOut = 0): { data: ViewDefinitionsResult } => ({ data: { views, unreadable, leftOut } });
const part = (id: string, text: string, kind: RunContextPart['kind'] = 'sql'): RunContextPart => ({ id, kind, title: `${id}.sql`, text, fileName: null });

function world(answer: (connectionId: string, database: string) => unknown = () => listed(), change: Partial<CollectRunEvidenceInput> = {}) {
  const discovery = { listViewDefinitions: jest.fn(async (connectionId: string, database: string) => answer(connectionId, database) as never) };
  const store = { replaceClaims: jest.fn(async () => undefined), recordRead: jest.fn(async () => undefined) };
  const input: CollectRunEvidenceInput = {
    runId: 'run-1',
    sources: [source('shop')],
    tables: [table('shop', 'orders'), table('shop', 'customers')],
    otherTables: [],
    parts: [],
    readViews: true,
    denyPatterns: [...DEFAULT_VALUE_INDEX_DENY_PATTERNS],
    maxValuesPerField: 1000,
    ...change,
  };
  const progress = jest.fn();
  const collect = (signal?: AbortSignal) => collectRunEvidence(input, { discovery, store, signal, onProgress: progress });
  const stored = () => (store.replaceClaims.mock.calls as unknown[][]).map(([, scope, claims]) => ({ scope, claims: claims as Array<{ kind: string }> }));
  const recorded = () => (store.recordRead.mock.calls as unknown[][]).map(([, read]) => read);
  return { discovery, store, progress, collect, stored, recorded };
}

const warehouseError = (code: string) => Object.assign(new Error('zq-driver-text'), { code });

describe('collectRunEvidence (#1347)', () => {
  it('reads the views of the schemas of the tables and stores their claims for the run', async () => {
    const w = world();

    const report = await w.collect();

    expect(w.discovery.listViewDefinitions).toHaveBeenCalledWith('conn-shop', 'shopdb', ['public'], MAX_VIEWS_PER_RUN);
    expect(MAX_VIEWS_PER_RUN).toBe(2000);
    expect(report).toMatchObject({
      statementsRead: 1,
      statementsParsed: 1,
      claims: { table_use: 2, join: 1 },
      sources: [{ sourceKind: 'view', sourceKey: 'shop', partId: null, status: 'read', code: null, unreadable: 0, leftOut: 0, databasesFailed: 0 }],
    });
    expect(w.store.replaceClaims).toHaveBeenCalledWith(
      { runId: 'run-1' },
      { sourceKind: 'view', sourceKeys: ['shop'] },
      expect.arrayContaining([expect.objectContaining({ kind: 'join', sourceRef: 'public.v_orders' })]),
      expect.objectContaining({ sourceKind: 'view', connectionId: 'conn-shop', status: 'read' }),
    );
    expect(allViewsListed(report)).toEqual(['shop']);
    expect(w.progress).toHaveBeenCalledWith(0, 1);
    expect(w.progress).toHaveBeenLastCalledWith(1, 1);
  });

  it('is partial when some views are closed to the login, and their connection still counts as listed', async () => {
    const report = await world(() => listed([view('v_orders')], 2)).collect();

    expect(report!.sources[0]).toMatchObject({ status: 'partial', code: 'permission_denied', unreadable: 2 });
    expect(allViewsListed(report)).toEqual(['shop']);
  });

  it('is partial with limit_reached over the limit, and then not listed whole', async () => {
    const report = await world(() => listed([view('v_orders')], 0, 4)).collect();

    expect(report!.sources[0]).toMatchObject({ status: 'partial', code: 'limit_reached', leftOut: 4 });
    expect(allViewsListed(report)).toEqual([]);
  });

  it('gives each connection what is left of the limit', async () => {
    const w = world(() => listed([view('v_one'), view('v_two')]), {
      sources: [source('shop'), source('support')],
      tables: [table('shop', 'orders'), table('support', 'customers')],
    });

    await w.collect();

    expect(w.discovery.listViewDefinitions.mock.calls.map((c: unknown[]) => c[3])).toEqual([2000, 1998]);
  });

  it.each([
    ['no view can be read', listed([], 3), 'permission_denied'],
    ['no warehouse runs', { data: { views: null, reason: 'no_warehouse' } }, 'no_warehouse'],
  ])('records a failed read and keeps the claims when %s', async (_title, answer, code) => {
    const w = world(() => answer, { parts: [part('p1', 'SELECT id FROM orders')] });

    const report = await w.collect();

    expect(report!.sources[0]).toMatchObject({ sourceKind: 'view', status: 'failed', code });
    expect(w.recorded()).toEqual([expect.objectContaining({ sourceKind: 'view', status: 'failed', code })]);
    expect(w.stored().map((s) => (s.scope as { sourceKind: string }).sourceKind)).toEqual(['sql_file']);
    expect(allViewsListed(report)).toEqual([]);
  });

  it.each([
    [warehouseError('42501'), 'permission_denied'],
    [warehouseError('57014'), 'timeout'],
    [warehouseError('ECONNREFUSED'), 'connection_failed'],
    [new Error('zq-driver-text'), 'query_failed'],
  ])('records a code for a source that throws (%#), never its message, and goes on with the others', async (error, code) => {
    const w = world(
      (connectionId) => {
        if (connectionId === 'conn-shop') throw error;
        return listed([view('v_t', 'SELECT id FROM public.tickets')]);
      },
      { sources: [source('shop'), source('support')], tables: [table('shop', 'orders'), table('support', 'tickets')] },
    );

    const report = await w.collect();

    expect(report!.sources.map((s) => [s.sourceKey, s.status, s.code, s.databasesFailed])).toEqual([
      ['shop', 'failed', code, 1],
      ['support', 'read', null, 0],
    ]);
    expect(JSON.stringify([report, w.store.recordRead.mock.calls, w.store.replaceClaims.mock.calls])).not.toContain('zq-driver-text');
  });

  it('is partial when one database of a connection fails', async () => {
    const report = await world(
      (_c, database) => {
        if (database === 'other') throw warehouseError('ECONNREFUSED');
        return listed();
      },
      { tables: [table('shop', 'orders'), table('shop', 'customers'), table('shop', 'lines', 'other')] },
    ).collect();

    expect(report!.sources[0]).toMatchObject({ status: 'partial', code: 'connection_failed', databasesFailed: 1 });
    expect(allViewsListed(report)).toEqual([]);
  });

  it('skips the views of an engine that tells none', async () => {
    const report = await world(() => ({ data: null }), { parts: [part('p1', 'SELECT id FROM orders')] }).collect();

    expect(report!.sources[0]).toMatchObject({ sourceKind: 'view', status: 'skipped', code: 'not_supported' });
    expect(report!.sources[1]).toMatchObject({ sourceKind: 'sql_file', status: 'read' });
  });

  it('reads SQL files alone when views are switched off, and only parts of kind sql', async () => {
    const w = world(undefined, { readViews: false, parts: [part('p0', 'SELECT id FROM orders', 'text'), part('p1', 'SELECT id FROM orders;\nSELECT id FROM suppliers;\nnot sql at all')] });

    const report = await w.collect();

    expect(w.discovery.listViewDefinitions).not.toHaveBeenCalled();
    expect(report!.sources).toEqual([
      expect.objectContaining({ sourceKind: 'sql_file', partId: 'p1', sourceKey: null, status: 'read', read: 3, parsed: 1 }),
    ]);
    expect(report!.sources[0].failed).toMatchObject({ no_known_table: 1 });
    expect(w.store.replaceClaims).toHaveBeenCalledWith({ runId: 'run-1' }, { sourceKind: 'sql_file', sourceRefs: ['p1'] }, expect.anything(), expect.objectContaining({ sourceRef: 'p1', connectionId: null }));
  });

  it('says of each SQL file that was read which connections its tables are on (#1350)', async () => {
    const w = world(undefined, {
      readViews: false,
      sources: [source('shop'), source('support')],
      tables: [table('shop', 'orders'), table('support', 'tickets')],
      parts: [part('both', 'SELECT id FROM tickets;\nSELECT id FROM orders;\nSELECT amount FROM orders'), part('one', 'SELECT id FROM tickets'), part('none', 'SELECT id FROM suppliers')],
    });

    const report = await w.collect();

    expect(report!.sources.map((s) => [s.partId, s.sourceKeys])).toEqual([
      ['both', ['shop', 'support']],
      ['one', ['support']],
      ['none', []],
    ]);
  });

  it('gives no sourceKeys for a view source or a file that was not read (#1350)', async () => {
    const w = world(undefined, { sources: [source('lake', 'unknown-type')], tables: [table('lake', 'orders')], parts: [part('p1', 'SELECT id FROM orders')] });

    const report = await w.collect();

    expect(report!.sources.map((s) => 'sourceKeys' in s)).toEqual([false, false]);
  });

  it('records a file as skipped when no connection says how its SQL is written', async () => {
    const w = world(undefined, { sources: [source('lake', 'unknown-type')], tables: [table('lake', 'orders')], parts: [part('p1', 'SELECT id FROM orders')] });

    const report = await w.collect();

    expect(report!.sources.map((s) => [s.sourceKind, s.status, s.code])).toEqual([
      ['view', 'skipped', 'not_supported'],
      ['sql_file', 'skipped', 'not_supported'],
    ]);
    expect(w.store.replaceClaims).not.toHaveBeenCalled();
  });

  it('is nothing to report with no view and no file, though the read is recorded', async () => {
    const w = world(() => listed([]));

    await expect(w.collect()).resolves.toBeNull();
    expect(w.recorded()).toEqual([expect.objectContaining({ sourceKind: 'view', status: 'read' })]);
    expect(w.store.replaceClaims).not.toHaveBeenCalled();
  });

  it('does nothing for a run without a table', async () => {
    const w = world(undefined, { tables: [], parts: [part('p1', 'SELECT 1')] });

    await expect(w.collect()).resolves.toBeNull();
    expect(w.discovery.listViewDefinitions).not.toHaveBeenCalled();
    expect(w.store.recordRead).not.toHaveBeenCalled();
  });

  it('keeps only claims about the tables of the run, the others of the model found through them', async () => {
    const w = world(() => listed([view('v_join'), view('v_other', 'SELECT id FROM public.customers')]), {
      tables: [table('shop', 'orders')],
      otherTables: [table('shop', 'customers'), table('shop', 'orders')],
    });

    await w.collect();

    const claims = w.stored()[0].claims as unknown as Array<{ sourceRef: string; subject: { tables: Array<{ table: string }> } }>;
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.every((c) => c.subject.tables.some((t) => t.table === 'orders'))).toBe(true);
    expect(claims.some((c) => c.sourceRef === 'public.v_other')).toBe(false);
  });

  it('ends at a cancellation during the listing, recording no failure', async () => {
    const controller = new AbortController();
    const w = world(() => {
      controller.abort(new Error('run cancelled'));
      throw warehouseError('57014');
    });

    await expect(w.collect(controller.signal)).rejects.toThrow('run cancelled');
    expect(w.store.recordRead).not.toHaveBeenCalled();
    expect(w.store.replaceClaims).not.toHaveBeenCalled();
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => `SELECT id, amount FROM orders WHERE amount > ${i};`).join('\n');

  it('lets other work run while it parses, so that the sign of life of the run goes on', async () => {
    const w = world(undefined, { readViews: false, parts: [part('p1', many(4000))] });
    let beats = 0;
    const heartbeat = setInterval(() => beats++, 5);
    try {
      await w.collect();
    } finally {
      clearInterval(heartbeat);
    }

    expect(beats).toBeGreaterThan(1);
    expect(w.progress.mock.calls.length).toBeGreaterThan(2);
  });

  it('ends at a cancellation during the parse and stores nothing of that file', async () => {
    const controller = new AbortController();
    const w = world(undefined, { readViews: false, parts: [part('p1', many(4000))] });
    w.progress.mockImplementation((done: number) => {
      if (done > 0) controller.abort(new Error('run cancelled'));
    });

    await expect(w.collect(controller.signal)).rejects.toThrow('run cancelled');
    expect(w.progress.mock.calls.at(-1)![0]).toBeLessThan(4000);
    expect(w.store.replaceClaims).not.toHaveBeenCalled();
  });
});
