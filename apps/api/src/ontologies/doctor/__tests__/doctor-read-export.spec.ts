/**
 * OD.11 and OD.12 (#579, #580, epic #565): what the export reads. The latest
 * completed run comes with the acknowledgements in force, as the page shows it;
 * an older one as it was recorded.
 */
import { DoctorReadService } from '../doctor-read.service';
import { emptyCounts } from '../verdict';

const at = new Date('2027-03-10T08:00:00.000Z');
const until = new Date('2027-03-17T08:00:00.000Z');
const none = { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] };
const GRANT = 'GRANT SELECT ON "crm"."customers" TO <role>;';

const row = (fingerprint: string, severity: string, over: Record<string, unknown> = {}) => ({
  id: `finding-${fingerprint}`,
  runId: 'run-2',
  ontologyId: 'o-1',
  fingerprint,
  code: 'column_removed',
  severity,
  layer: 'warehouse',
  subject: { kind: 'column', key: 'orders.store_id' },
  concepts: ['Order'],
  causedBy: null,
  affects: none,
  evidence: {},
  treatment: { action: 'none', params: {}, alternatives: [] },
  firstSeenAt: at,
  carriedFromRunId: null,
  carriedFromCheckedAt: null,
  ...over,
});

const layers = [{ layer: 'warehouse', status: 'issues', checked: 3, openFindings: { ...emptyCounts(), breaking: 1 } }];

async function read(findings: ReturnType<typeof row>[], acknowledged: string[], latestId = 'run-2') {
  const prisma = {
    ontologyDoctorRun: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'run-2',
        ontologyId: 'o-1',
        tier: 'quick',
        trigger: 'manual',
        status: 'completed',
        verdict: 'needs_treatment',
        counts: { ...emptyCounts(), breaking: 1, affectedConcepts: 1 },
        layers,
        errorCode: null,
        startedByUser: null,
        createdAt: at,
        startedAt: at,
        finishedAt: at,
        durationMs: 5,
        ontology: { id: 'o-1', name: 'Retail' },
        findings,
      }),
    },
  };
  const acknowledgements = {
    latestCompletedRunId: jest.fn().mockResolvedValue(latestId),
    inForce: jest.fn().mockResolvedValue(new Map(acknowledged.map((f) => [f, { until, byUserId: 'user-1' }]))),
  };
  const service = new DoctorReadService(prisma as never, {} as never, acknowledgements as never);
  return service.getRunWithFindings('o-1', 'run-2');
}

describe('a run read for the export (OD.11, OD.12)', () => {
  it('leaves the acknowledged findings of the latest run out of the verdict, counts and layers', async () => {
    const { run, findings } = await read([row('a', 'breaking'), row('b', 'breaking', { causedBy: 'a' })], ['a']);

    expect(run).toMatchObject({ verdict: 'healthy', counts: emptyCounts(), affectedConcepts: 0 });
    expect(run.layers).toEqual([{ ...layers[0], openFindings: emptyCounts() }]);
    // Every finding is still there, the acknowledged one marked
    expect(findings.map((f) => [f.fingerprint, f.causedBy, f.acknowledged?.until ?? null])).toEqual([
      ['a', null, until.toISOString()],
      ['b', 'a', null],
    ]);
  });

  it('keeps needs_attention for an acknowledged finding that could not be checked', async () => {
    const { run } = await read([row('a', 'inconclusive')], ['a']);

    expect(run).toMatchObject({ verdict: 'needs_attention', counts: emptyCounts() });
  });

  it.each([
    ['an older run', ['a'], 'run-3'],
    ['the latest run without an acknowledgement', [], 'run-2'],
  ])('gives %s as it was recorded', async (_name, acknowledged, latestId) => {
    const { run, findings } = await read([row('a', 'breaking')], acknowledged, latestId);

    expect(run).toMatchObject({ verdict: 'needs_treatment', counts: { ...emptyCounts(), breaking: 1 }, affectedConcepts: 1, layers });
    expect(findings[0].acknowledged).toBeNull();
  });

  it('names no role in a grant template', async () => {
    const treatment = { action: 'grant_read_access', params: { statement: GRANT }, alternatives: [] };
    const { findings } = await read([row('a', 'inconclusive', { treatment })], ['a']);

    expect(findings[0].treatment.params.statement).toBe(GRANT);
  });
});
