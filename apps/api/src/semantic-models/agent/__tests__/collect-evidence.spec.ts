import { NO_PROGRESS } from '../run-progress';
import { createCollectEvidenceNode } from '../nodes/collect-evidence';
import { phaseStatus } from '../graph';
import { oneSource } from './helpers/generation-stubs';

const settings = { enabled: true, views: { enabled: true }, denyPatterns: [], maxValuesPerField: 1000 };
const state = () => ({ ...oneSource(['public.orders']), tableProfiles: [], datasets: [], regeneration: null }) as never;

describe('collect_evidence node (#1347)', () => {
  const discovery = { listViewDefinitions: jest.fn() };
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

  it('is partial in the report when a source failed or was read in part', () => {
    const of = (status: string) => phaseStatus('collect_evidence', state(), { evidence: { sources: [{ status: 'read' }, { status }] } });
    expect([of('read'), of('skipped'), of('partial'), of('failed')]).toEqual(['done', 'done', 'partial', 'partial']);
  });
});
