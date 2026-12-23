/** OD.10 (#578): the limits of a full examination, what is left unchecked, and the knownFailures skip. */
import {
  examinationIncomplete,
  ExaminationGate,
  examineElements,
  knownFailures,
  MAX_CONNECTION_FAILURES,
  withFullChecks,
  type FullCheckContext,
  type WatchedWarehouse,
} from '../checks/full/examination';
import { emptyAffects, type RawFinding } from '../doctor.types';
import { engineError, examination, fakeClient, timings } from './fake-examination';

const never = () => new Promise<never>(() => undefined);
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const finding = (key: string, severity: RawFinding['severity'] = 'inconclusive'): RawFinding => ({
  code: 'verified_query_dry_run_inconclusive',
  severity,
  layer: 'verified_queries',
  subject: { kind: 'verified_query', key },
  concepts: [],
  affects: emptyAffects(),
  evidence: {},
});

/** One dry run per element; a failure gives an inconclusive finding, as the checks do. */
function run(ctx: FullCheckContext, elements: string[], max = 100) {
  return examineElements(ctx, {
    layer: 'verified_queries',
    elements,
    max,
    examine: async (id: string, { client, lastFailure }: WatchedWarehouse) => {
      try {
        await client.validateQuery('c', `SELECT '${id}'`, 'd');
        return { finding: null };
      } catch {
        return { finding: finding(id), connectionFailed: lastFailure()?.class === 'connection' };
      }
    },
  });
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `q${i + 1}`);

describe('ExaminationGate and examineElements', () => {
  it('holds the concurrency limit across checks that share a gate', async () => {
    let active = 0;
    let most = 0;
    const client = fakeClient({
      validateQuery: async () => {
        most = Math.max(most, ++active);
        await later(5);
        active -= 1;
        return { data: { ok: true }, timings };
      },
    });
    const ctx = examination(client, { concurrency: 2 });
    const [a, b] = await Promise.all([run(ctx, ids(4)), run(ctx, ids(4))]);
    ctx.gate.close();
    expect(most).toBe(2);
    expect([a.layer.checked, b.layer.checked]).toEqual([4, 4]);
  });

  it('reports progress after each element', async () => {
    const seen: [number, number][] = [];
    const ctx = examination(fakeClient(), { onProgress: (done, total) => void seen.push([done, total]) });
    await run(ctx, ids(3), 2);
    ctx.gate.close();
    expect(seen).toEqual([[1, 2], [2, 2]]);
  });

  it('leaves what is not done at the deadline as time_limit, with no finding', async () => {
    const client = fakeClient({ validateQuery: never });
    const ctx = examination(client, { deadlineMs: 30 });
    const result = await run(ctx, ids(3));
    ctx.gate.close();
    expect(result).toMatchObject({ findings: [], notChecked: { time_limit: 3 }, layer: { status: 'inconclusive', checked: 0 } });
    expect(client.validateQuery).toHaveBeenCalledTimes(1);
    expect(ctx.gate.stoppedBy).toBe('time_limit');
  });

  it('tries nothing after a deadline that has passed, in this check or the next', async () => {
    const client = fakeClient();
    const ctx = examination(client, { deadlineMs: -1 });
    await later(5);
    const results = [await run(ctx, ids(2)), await run(ctx, ids(2))];
    ctx.gate.close();
    expect(results.map((r) => r.notChecked)).toEqual([{ time_limit: 2 }, { time_limit: 2 }]);
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it('counts both the cap and the time limit', async () => {
    const ctx = examination(fakeClient({ validateQuery: never }), { deadlineMs: 20 });
    const result = await run(ctx, ids(5), 2);
    ctx.gate.close();
    expect(result.notChecked).toEqual({ over_limit: 3, time_limit: 2 });
  });

  it('stops after three connection failures in a row and shows one of them', async () => {
    const client = fakeClient({ validateQuery: async () => Promise.reject(engineError('', 'ECONNREFUSED')) });
    const ctx = examination(client);
    const first = await run(ctx, ids(6));
    const second = await run(ctx, ids(2));
    ctx.gate.close();
    expect(MAX_CONNECTION_FAILURES).toBe(3);
    expect(client.validateQuery).toHaveBeenCalledTimes(3);
    expect(ctx.gate.stoppedBy).toBe('connection_lost');
    expect(first.findings.map((f) => f.subject.key)).toEqual(['q1']);
    expect(first.notChecked).toEqual({ connection_lost: 5 });
    expect(second).toMatchObject({ findings: [], notChecked: { connection_lost: 2 } });
  });

  it('counts failures in a row only: a success starts again', async () => {
    let call = 0;
    const client = fakeClient({
      validateQuery: async () => {
        call += 1;
        if (call % 3 === 0) return { data: { ok: true }, timings };
        throw engineError('', 'ECONNREFUSED');
      },
    });
    const ctx = examination(client);
    const result = await run(ctx, ids(9));
    ctx.gate.close();
    expect(client.validateQuery).toHaveBeenCalledTimes(9);
    expect(ctx.gate.stoppedBy).toBeNull();
    expect(result.findings).toHaveLength(6);
  });

  it('does not count statements the warehouse judged as connection failures', async () => {
    const client = fakeClient({
      validateQuery: async () => ({ data: { ok: false, error: 'column "connection_error" does not exist', code: '42703' }, timings }),
    });
    const ctx = examination(client);
    await run(ctx, ids(5));
    ctx.gate.close();
    expect(client.validateQuery).toHaveBeenCalledTimes(5);
    expect(ctx.gate.stoppedBy).toBeNull();
  });

  it('tries nothing when the connection is already known to be lost', async () => {
    const client = fakeClient();
    const ctx = examination(client);
    ctx.gate.connectionLost();
    const result = await run(ctx, ids(2));
    ctx.gate.close();
    expect(result).toMatchObject({ findings: [], notChecked: { connection_lost: 2 } });
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it('rejects with the reason of the run when it is cancelled mid-statement, and starts no further element', async () => {
    const run_ = new AbortController();
    const client = fakeClient({ validateQuery: never });
    const ctx = examination(client, { signal: run_.signal });
    const pending = run(ctx, ids(3));
    setTimeout(() => run_.abort(new Error('cancelled by the user')), 10);
    await expect(pending).rejects.toThrow('cancelled by the user');
    ctx.gate.close();
    expect(client.validateQuery).toHaveBeenCalledTimes(1);
  });

  it('rejects when the run was cancelled before it started', async () => {
    const controller = new AbortController();
    controller.abort(new Error('shutdown'));
    const client = fakeClient();
    const ctx = examination(client, { signal: controller.signal });
    await expect(run(ctx, ids(2))).rejects.toThrow('shutdown');
    ctx.gate.close();
    expect(client.validateQuery).not.toHaveBeenCalled();
  });

  it('ends with the error of a failing progress report without working through the rest', async () => {
    const client = fakeClient();
    const ctx = examination(client, {
      onProgress: async () => {
        throw new Error('progress not saved');
      },
    });
    await expect(run(ctx, ids(4))).rejects.toThrow('progress not saved');
    await later(5);
    ctx.gate.close();
    // Today the next element in the queue starts before the failure stops the gate, so one more statement may be sent
    expect(client.validateQuery.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('close removes its timer and its listener on the run signal', async () => {
    const controller = new AbortController();
    const removed = jest.spyOn(controller.signal, 'removeEventListener');
    const gate = new ExaminationGate({ concurrency: 0, deadlineAt: Date.now() + 20, signal: controller.signal });
    gate.close();
    await later(40);
    expect(gate.stoppedBy).toBeNull();
    expect(gate.signal.aborted).toBe(false);
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function));
    controller.abort();
    expect(gate.signal.aborted).toBe(false);
    // A concurrency below one still runs
    await expect(gate.limit(async () => 1)).resolves.toBe(1);
  });
});

describe('examinationIncomplete', () => {
  it('is empty when everything was checked', () => {
    expect(examinationIncomplete('semantic_model', [{}, { time_limit: 0 }])).toEqual([]);
  });

  it('gives one finding per reason, summed over the checks of the layer', () => {
    const found = examinationIncomplete('semantic_model', [{ time_limit: 2, over_limit: 1 }, { time_limit: 3, connection_lost: 4 }]);
    expect(found.map((f) => [f.code, f.severity, f.layer, f.subject.key, f.evidence])).toEqual([
      ['examination_incomplete', 'inconclusive', 'semantic_model', 'examination:semantic_model:time_limit', { notChecked: 5, reason: 'time_limit' }],
      ['examination_incomplete', 'inconclusive', 'semantic_model', 'examination:semantic_model:over_limit', { notChecked: 1, reason: 'over_limit' }],
      [
        'examination_incomplete',
        'inconclusive',
        'semantic_model',
        'examination:semantic_model:connection_lost',
        { notChecked: 4, reason: 'connection_lost' },
      ],
    ]);
  });
});

describe('withFullChecks', () => {
  const quick = { layer: 'semantic_model' as const, status: 'ok' as const, checked: 7, notes: ['computed_fields_not_compared'] };
  const full = (status: 'ok' | 'issues' | 'inconclusive') => ({ findings: [], notChecked: {}, layer: { layer: 'semantic_model' as const, status, checked: 1 } });

  it('keeps the worst status, and the count and notes of the quick layer', () => {
    expect(withFullChecks(quick, [full('ok'), full('issues'), full('inconclusive')])).toEqual({ ...quick, status: 'issues' });
    expect(withFullChecks(quick, [full('inconclusive')])).toEqual({ ...quick, status: 'inconclusive' });
    expect(withFullChecks({ ...quick, status: 'skipped' }, [full('ok')]).status).toBe('ok');
  });
});

describe('knownFailures', () => {
  const ref = (key: string) => ({ kind: 'relationship' as const, key, name: key });

  it('takes what depends on a breaking warehouse finding and the subject of any breaking finding', () => {
    const warehouse: RawFinding = {
      ...finding('x', 'breaking'),
      code: 'column_removed',
      layer: 'warehouse',
      subject: { kind: 'column', key: 'customers.region_code' },
      affects: { ...emptyAffects(), relationships: [ref('r1')], metrics: [ref('m1')], verifiedQueries: [ref('v1')] },
    };
    const model: RawFinding = { ...finding('x', 'breaking'), layer: 'semantic_model', subject: { kind: 'metric', key: 'm2' } };
    const relationshipBroken: RawFinding = { ...model, subject: { kind: 'relationship', key: 'r2' } };
    const known = knownFailures([warehouse, model, relationshipBroken, finding('v2', 'breaking')]);
    expect([...known.relationships]).toEqual(['r1', 'r2']);
    expect([...known.metrics]).toEqual(['m1', 'm2']);
    expect([...known.verifiedQueries]).toEqual(['v1', 'v2']);
  });

  it('takes nothing from a finding that is not breaking, nor from what a non-warehouse finding affects', () => {
    const degraded: RawFinding = {
      ...finding('v1', 'degraded'),
      layer: 'warehouse',
      affects: { ...emptyAffects(), relationships: [ref('r1')] },
    };
    const concept: RawFinding = {
      ...finding('c', 'breaking'),
      layer: 'business_ontology',
      subject: { kind: 'concept', key: 'Customer' },
      affects: { ...emptyAffects(), relationships: [ref('r2')] },
    };
    const known = knownFailures([degraded, concept]);
    expect([known.relationships.size, known.metrics.size, known.verifiedQueries.size]).toEqual([0, 0, 0]);
  });
});
