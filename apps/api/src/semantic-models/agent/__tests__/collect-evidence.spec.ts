import { NO_PROGRESS } from '../run-progress';
import { createCollectEvidenceNode } from '../nodes/collect-evidence';
import { phaseStatus } from '../graph';
import { oneSource } from './helpers/generation-stubs';
import { withProvenance } from '../../elements/provenance';
import { joinsToTry } from '../../evidence/observed-usage';
import { shopDataset } from '../../evidence/__tests__/usage-fixtures';

const settings = { enabled: true, views: { enabled: true }, queryHistory: { maxStatements: 50000 }, denyPatterns: [], maxValuesPerField: 1000 };
const state = () => ({ ...oneSource(['public.orders']), tableProfiles: [], datasets: [], regeneration: null }) as never;

describe('collect_evidence node (#1347)', () => {
  const discovery = { listViewDefinitions: jest.fn(), queryHistoryAccess: jest.fn(), countQueryHistory: jest.fn(), readQueryHistory: jest.fn() };
  const evidence = { store: { replaceClaims: jest.fn(), recordRead: jest.fn() }, context: { partsOfRun: jest.fn(async () => []) } };

  beforeEach(() => jest.clearAllMocks());

  it('reads nothing with evidence off, or with nowhere to put claims, and is recorded as skipped', async () => {
    const off = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', { ...settings, enabled: false }, evidence as never);
    const bare = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', settings);

    await expect(off(state())).resolves.toEqual({ evidence: null, contextGiven: [] });
    await expect(bare(state())).resolves.toEqual({ evidence: null });
    expect(discovery.listViewDefinitions).not.toHaveBeenCalled();
    expect(evidence.store.replaceClaims).not.toHaveBeenCalled();
    expect(evidence.store.recordRead).not.toHaveBeenCalled();
    // #1348: the context is read for the provenance, by the node that has a reader of it
    expect(evidence.context.partsOfRun.mock.calls).toEqual([['run-1']]);
    expect(phaseStatus('collect_evidence', state(), { evidence: null })).toBe('skipped');
  });

  it('asks at the time of the read whether a query history is on, and no data source when it is off (#1349)', async () => {
    const history = { connectionOf: jest.fn(async () => null), storedOf: jest.fn() };
    const node = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', settings, { ...evidence, history } as never);
    const tableProfiles = [{ table: 'public.orders', schema: 'public', name: 'orders', columns: [] }];

    await expect(node({ ...(state() as object), tableProfiles } as never)).resolves.toMatchObject({ historyReads: [] });
    expect(history.connectionOf).toHaveBeenCalledTimes(1);
    expect(discovery.queryHistoryAccess).not.toHaveBeenCalled();
  });

  it('gives the parts of the context with the tables they name, ids and names only, also with evidence off (#1348)', async () => {
    evidence.context.partsOfRun.mockResolvedValueOnce([
      { id: 'part-1', kind: 'text', title: 'Orders', text: 'The orders table holds one row per order.' },
      { id: 'part-2', kind: 'file', title: 'Handbook', text: 'Nothing about data.' },
    ] as never);
    const node = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', { ...settings, enabled: false }, evidence as never);

    const result = await node({
      ...(state() as object),
      tableProfiles: [{ table: 'public.orders', schema: 'public', name: 'orders', columns: [{ name: 'id', kind: 'number' }] }],
    } as never);

    expect((result as { contextGiven: unknown }).contextGiven).toEqual([
      { kind: 'note', partId: 'part-1', targets: [expect.objectContaining({ schema: 'public', table: 'orders' })] },
      { kind: 'document', partId: 'part-2', targets: [] },
    ]);
    expect(JSON.stringify(result)).not.toContain('one row per order');
  });

  it('gives the later steps what people queried: its joins from `minFingerprints` on, and its count in the provenance (#1349, #1348)', async () => {
    const at = new Date(Date.now() - 86_400_000);
    const text = (column: string) => `SELECT o.${column} FROM orders o JOIN customers c ON c.id = o.buyer WHERE o.status = 'zz_secret'`;
    const page = ['id', 'id', 'status'].map((column, i) => ({ endedAt: at, database: 'shop', schema: 'public', loginHash: `h${i}`, text: text(column) }));
    discovery.queryHistoryAccess.mockResolvedValue({ access: 'yes', source: 'account', windowDays: 365, settleMs: 0 });
    discovery.countQueryHistory.mockResolvedValue({ queries: 3, people: 3 });
    discovery.readQueryHistory.mockImplementation(async function* () {
      yield page;
    });
    const history = {
      connectionOf: jest.fn(async () => ({ connectionId: 'conn-1', days: 30, excludeLogins: [], settingsAt: at })),
      storedOf: jest.fn(),
    };
    const on = { ...settings, views: { enabled: false }, queryHistory: { maxStatements: 1000 } };
    const node = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', on, { ...evidence, history } as never);
    const columns = (...names: string[]) => names.map((name) => ({ name, kind: 'text', distinctCount: 2 }));
    const tableProfiles = [
      { table: 'public.orders', schema: 'public', name: 'orders', columns: columns('id', 'buyer', 'status') },
      { table: 'public.customers', schema: 'public', name: 'customers', columns: columns('id') },
    ];
    const run = { ...oneSource(['public.orders', 'public.customers'], { dbType: 'postgresql' }), tableProfiles, datasets: [], regeneration: null };

    const { usage, evidence: report } = (await node(run as never)) as any;

    expect(report.sources).toEqual([expect.objectContaining({ sourceKind: 'query_history', status: 'read', read: 3, people: 3 })]);
    expect(joinsToTry(usage, 3)).toEqual([]);
    expect(joinsToTry(usage, 2)).toEqual([expect.objectContaining({ statements: 3, fingerprints: 2 })]);
    const relationship = { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['buyer'], to_columns: ['id'] };
    const datasetOf = (name: string, fields: string[]) => ({ ...shopDataset(name, name, fields), source: `shop.public.${name}` });
    const document = { semantic_model: [{ name: 'shop', datasets: [datasetOf('orders', ['id', 'buyer', 'status']), datasetOf('customers', ['id'])], relationships: [relationship] }] };
    const [row] = withProvenance([{ kind: 'relationship', key: relationship.name, origin: 'inferred', evidence: {} }], document, { usage, calls: [], sources: run.sources, tableProfiles: [] });
    expect(row.provenance).toEqual([{ kind: 'query_history', statements: 3, fingerprints: 2, lastSeen: at.toISOString() }]);
    expect(JSON.stringify([usage, report])).not.toContain('zz_secret');
  });

  it('is partial in the report when a source failed or was read in part', () => {
    const of = (status: string) => phaseStatus('collect_evidence', state(), { evidence: { sources: [{ status: 'read' }, { status }] } });
    expect([of('read'), of('skipped'), of('partial'), of('failed')]).toEqual(['done', 'done', 'partial', 'partial']);
  });
});
