import { NO_PROGRESS } from '../run-progress';
import { createCollectEvidenceNode } from '../nodes/collect-evidence';
import { phaseStatus } from '../graph';
import { oneSource } from './helpers/generation-stubs';

const settings = { enabled: true, views: { enabled: true }, queryHistory: { enabled: false, maxStatements: 50000 }, denyPatterns: [], maxValuesPerField: 1000 };
const state = () => ({ ...oneSource(['public.orders']), tableProfiles: [], datasets: [], regeneration: null }) as never;

describe('collect_evidence node (#1347)', () => {
  const discovery = { listViewDefinitions: jest.fn(), queryHistoryAccess: jest.fn(), countQueryHistory: jest.fn(), readQueryHistory: jest.fn() };
  const evidence = { store: { replaceClaims: jest.fn(), recordRead: jest.fn() }, context: { partsOfRun: jest.fn(async () => []) } };

  beforeEach(() => jest.clearAllMocks());

  it('reads nothing with evidence off, or with nowhere to put claims, and is recorded as skipped', async () => {
    const off = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', { ...settings, enabled: false }, evidence as never);
    const bare = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', settings);

    await expect(off(state())).resolves.toEqual({ evidence: null });
    await expect(bare(state())).resolves.toEqual({ evidence: null });
    expect(discovery.listViewDefinitions).not.toHaveBeenCalled();
    expect(evidence.context.partsOfRun).not.toHaveBeenCalled();
    expect(phaseStatus('collect_evidence', state(), { evidence: null })).toBe('skipped');
  });

  it('asks no query history while the system has it off (#1349)', async () => {
    const history = { connectionsOf: jest.fn(), storedOf: jest.fn(), datasetsSince: jest.fn() };
    const node = createCollectEvidenceNode(discovery, NO_PROGRESS, 'run-1', settings, { ...evidence, history } as never);

    await expect(node(state())).resolves.toMatchObject({ historyReads: [] });
    expect(history.connectionsOf).not.toHaveBeenCalled();
    expect(discovery.queryHistoryAccess).not.toHaveBeenCalled();
  });

  it('is partial in the report when a source failed or was read in part', () => {
    const of = (status: string) => phaseStatus('collect_evidence', state(), { evidence: { sources: [{ status: 'read' }, { status }] } });
    expect([of('read'), of('skipped'), of('partial'), of('failed')]).toEqual(['done', 'done', 'partial', 'partial']);
  });
});
