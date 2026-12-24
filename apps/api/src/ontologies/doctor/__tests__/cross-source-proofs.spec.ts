/**
 * #648: the full examination proves a relationship between two sources with
 * the proof of #645. The warehouses are lists of values in memory; the keys
 * are compared in a real DuckDB session.
 */
import { createHash } from 'crypto';
import type { KeyReadRequest } from '../../../discovery/key-read-sql';
import type { RelationshipProofRequest } from '../../../discovery/relationship-proof-sql';
import { setSourceKey } from '../../../semantic-models/sources/dataset-source';
import type { DoctorCatalog } from '../catalog-parts';
import { CrossSourceProver } from '../checks/full/cross-source-prover';
import { ExaminationGate, type FullCheckContext } from '../checks/full/examination';
import { runRelationshipProofs } from '../checks/full/relationship-proofs';
import { runModelChecks } from '../checks/model-checks';
import { buildDependencyIndex } from '../dependency-index';
import { findingText, sameResultText } from '../finding-text';
import type { ExaminedElementRow } from '../checks/full/model-elements';
import { dataset, doctorFixture, plainField, relationship } from './doctor-fixture';
import { engineError, SECRET } from './fake-examination';

/** Lets one spec break the DuckDB session in which the keys are compared. */
let duckdbDown = false;
jest.mock('../../../connections/drivers/duckdb-tables', () => {
  const actual = jest.requireActual('../../../connections/drivers/duckdb-tables');
  return {
    ...actual,
    withLockedTables: (...args: unknown[]) =>
      duckdbDown ? Promise.reject(new Error("Conversion Error: could not cast 'C-1'")) : actual.withLockedTables(...args),
  };
});

type Rows = Record<string, (string | number)[]>;

const REL = 'orders_to_accounts';
const codes = (n: number, from = 0, prefix = 'C') => Array.from({ length: n }, (_, i) => `${prefix}-${i + from}`);
const numbers = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);
const distinct = (values: (string | number)[]) => [...new Set(values.map((v) => String(v).trim().toLowerCase()))];
const md5 = (v: string) => createHash('md5').update(v).digest('hex');

/** `accounts.account_code` in `ops`, `orders.account_code` in `ventas`. */
function modelWith(type = 'text', decoys = true) {
  return doctorFixture((i) => {
    const definition = i.model.semantic_model[0];
    const orders = dataset('orders', 'sales', [plainField('account_code', 'account_code', type)]);
    const accounts = dataset(
      'accounts',
      'crm',
      [plainField('account_code', 'account_code', type), ...(decoys ? [plainField('label')] : [])],
      { source: 'ops.crm.accounts', primary_key: ['account_code'] },
    );
    setSourceKey(orders, 'ventas');
    setSourceKey(accounts, 'ops');
    definition.datasets = [orders, accounts];
    definition.metrics = [];
    definition.relationships = [relationship(REL, 'orders', ['account_code'], 'accounts', ['account_code'])];
    i.conceptMappings = [];
    i.verifiedQueries = [];
  });
}

/** Discovery over the two tables; `fail` throws for a connection. */
function discoveryOf(orders: Rows, accounts: Rows, fail: { [connectionId: string]: () => unknown } = {}) {
  const values = (connectionId: string, column: string) => distinct((connectionId === 'connection-1' ? orders : accounts)[column] ?? []);
  const guard = (connectionId: string) => {
    if (fail[connectionId]) throw fail[connectionId]();
  };
  return {
    runRelationshipProof: jest.fn(async (connectionId: string, _db: string, request: RelationshipProofRequest) => {
      guard(connectionId);
      if (request.kind === 'uniqueness') {
        const all = (connectionId === 'connection-1' ? orders : accounts)[request.columns[0]] ?? [];
        return { data: { rows: all.length, distinct: distinct(all).length } };
      }
      if (request.kind === 'key_copy') {
        const [keys, other] = [request.column, request.other].map((c) => (connectionId === 'connection-1' ? orders : accounts)[c] ?? []);
        return { data: { rows: keys.length, same: keys.filter((k, i) => k === other[i]).length } };
      }
      if (request.kind !== 'integer_range') throw new Error('a statement of the proof inside one source');
      const n = values(connectionId, request.column).map(Number);
      return { data: { distinct: n.length, span: Math.max(...n) - Math.min(...n) + 1 } };
    }),
    readKeys: jest.fn(async (connectionId: string, _db: string, request: KeyReadRequest) => {
      guard(connectionId);
      const all = values(connectionId, request.table.columns[0].name);
      if (request.kind === 'sample') return { data: { keys: all.slice(0, request.limit) } };
      const hit = all.filter((v) => request.hashes.includes(md5(request.kind === 'lookup_count' && request.stripZeros ? v.replace(/^0+/, '') : v)));
      return { data: request.kind === 'lookup' ? { keys: hit } : { count: hit.length } };
    }),
    listColumns: jest.fn(async () => ({ data: [] })),
    validateQuery: jest.fn(),
    executeQuery: jest.fn(),
  };
}

async function prove(
  discovery: ReturnType<typeof discoveryOf>,
  {
    input = modelWith(),
    elements = [],
    max = 10,
    signal = new AbortController().signal,
    databases = ['warehouse', 'ops'],
    keys = ['ventas', 'ops'],
    sampleKeys = 5000,
    unplaced = [],
  }: { input?: ReturnType<typeof modelWith>; elements?: ExaminedElementRow[]; max?: number; signal?: AbortSignal; databases?: string[]; keys?: string[]; sampleKeys?: number; unplaced?: string[] } = {},
) {
  const at = (n: number) => ({ discovery, sourceKey: keys[n], connectionId: `connection-${n + 1}`, databaseName: databases[n], databaseType: 'postgresql' });
  const ctx: FullCheckContext = {
    gate: new ExaminationGate({ concurrency: 1, deadlineAt: Date.now() + 60_000, signal }),
    warehouse: at(0),
    warehouseOf: (name) => (unplaced.includes(name) ? null : at(name === 'accounts' ? 1 : 0)),
  };
  const crossSource = new CrossSourceProver(discovery as never, { getSettings: async () => ({ semanticModel: { crossSource: { sampleKeys } } }) } as never);
  try {
    const result = await runRelationshipProofs(ctx, {
      model: input.model,
      elements,
      index: buildDependencyIndex(input),
      known: new Set(),
      max,
      orphanWarnPercent: 1,
      crossSource,
    });
    // Codes, counts and source keys only
    expect(JSON.stringify(result)).not.toMatch(/C-\d|SELECT/);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    return result;
  } finally {
    ctx.gate.close();
  }
}

const row = (over: Partial<ExaminedElementRow>): ExaminedElementRow =>
  ({ kind: 'relationship', key: REL, inModel: true, reviewStatus: 'needs_review', checkStatus: 'passed', origin: 'inferred', reasonCode: null, ...over }) as ExaminedElementRow;

const textOf = (f: { code: string; evidence: unknown }) =>
  findingText({ code: f.code, severity: 'degraded', subject: { kind: 'relationship', key: REL }, concepts: [], affects: {}, evidence: f.evidence } as never).sentence;

describe('Ontology Doctor: relationships between two sources', () => {
  it('raises nothing for a join that holds, with each side read on its own connection', async () => {
    const discovery = discoveryOf({ account_code: codes(150) }, { account_code: codes(200), label: codes(200, 0, 'L') });
    const result = await prove(discovery, { sampleKeys: 120 });
    expect(result.findings).toEqual([]);
    expect(result).toMatchObject({ layer: { status: 'ok', checked: 1 }, judged: [REL], examined: [REL] });
    const reads = discovery.readKeys.mock.calls;
    expect(reads.filter((c) => c[2].kind === 'sample').map((c) => [c[0], c[1], (c[2] as { limit: number }).limit])).toEqual([['connection-1', 'warehouse', 120]]);
    expect(reads.filter((c) => c[2].kind !== 'sample').every((c) => c[0] === 'connection-2' && c[1] === 'ops')).toBe(true);
  });

  it('counts the target keys although the model declares a primary key', async () => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: [...codes(100), 'C-1'], label: codes(101, 0, 'L') }));
    expect(result.findings[0]).toMatchObject({
      code: 'relationship_proof_failed',
      severity: 'degraded',
      evidence: { reason: 'target_not_unique', toKeyRows: 101, toKeyDistinct: 100, sourceKeys: ['ventas', 'ops'] },
    });
  });

  it.each([
    ['join_empty', codes(100, 500), 'breaking', 0],
    ['low_containment', codes(30), 'degraded', 30],
  ])('fails with %s', async (reason, accounts, severity, matchedKeys) => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: accounts, label: codes(accounts.length, 0, 'L') }));
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'relationship_proof_failed',
        severity,
        evidence: { reason, sampledKeys: 100, matchedKeys, matchRate: matchedKeys / 100, sourceKeys: ['ventas', 'ops'] },
      }),
    ]);
    expect(textOf(result.findings[0])).toMatch(/sampled keys/);
    expect(textOf(result.findings[0])).not.toMatch(/\brows?\b.*found|distinct values/);
  });

  it('reports unmatched keys of a proved join in sampled keys', async () => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: codes(96), label: codes(96, 0, 'L') }));
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ code: 'relationship_orphan_rows', severity: 'degraded', evidence: { sampledKeys: 100, matchedKeys: 96, matchRate: 0.96 } });
    expect(textOf(result.findings[0])).toBe(
      '4% of the sampled keys (4 of 100) have no match on the other side, so answers that join these datasets may miss what belongs to them.',
    );
  });

  it.each(['needs_review', 'accepted'])('serial numbers prove nothing, also for a relationship that is %s', async (reviewStatus) => {
    const discovery = discoveryOf({ account_code: numbers(100) }, { account_code: numbers(200), label: codes(200, 0, 'L') });
    const result = await prove(discovery, { input: modelWith('integer'), elements: [row({ reviewStatus: reviewStatus as never })] });
    expect(result.findings).toEqual([
      expect.objectContaining({ code: 'relationship_proof_inconclusive', severity: 'inconclusive', evidence: expect.objectContaining({ reason: 'dense_integer_keys' }) }),
    ]);
    expect(result).toMatchObject({ judged: [], layer: { status: 'inconclusive', checked: 0 } });
    expect(textOf(result.findings[0])).toContain('serial numbers of any other system');
    expect(sameResultText(result.findings[0])).toContain('run of whole numbers with few gaps');
  });

  it('takes a link of the model context from the stored element, as the recheck does', async () => {
    const discovery = discoveryOf({ account_code: numbers(100) }, { account_code: numbers(200), label: codes(200, 0, 'L') });
    const input = modelWith('integer');
    input.model.semantic_model[0].relationships![0].custom_extensions = [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source: 'context_link' } }) }];
    expect((await prove(discovery, { input, elements: [row({})] })).findings).toEqual([]);
  });

  it('is inconclusive with too few keys', async () => {
    const result = await prove(discoveryOf({ account_code: codes(19) }, { account_code: codes(50), label: codes(50, 0, 'L') }));
    expect(result.findings[0]).toMatchObject({ code: 'relationship_proof_inconclusive', evidence: { reason: 'sample_too_small', sampledKeys: 19 } });
    expect(sameResultText(result.findings[0])).toContain('at least 20 different keys');
  });

  it('a lost connection of one side is named, and the next relationships are not tried', async () => {
    const input = modelWith();
    const definition = input.model.semantic_model[0];
    definition.relationships = [1, 2, 3, 4, 5].map((n) => ({ ...definition.relationships![0], name: `${REL}_${n}` }));
    const discovery = discoveryOf({ account_code: codes(100) }, { account_code: codes(100) }, {
      'connection-2': () => engineError(`Connection terminated unexpectedly ${SECRET}`),
    });
    const result = await prove(discovery, { input });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'relationship_proof_inconclusive',
      evidence: { reason: 'connection_failed', sourceKey: 'ops', sourceKeys: ['ventas', 'ops'], sampledKeys: 100 },
    });
    expect(result.notChecked.connection_lost).toBe(4);
    const samples = discovery.readKeys.mock.calls.filter((c) => c[2].kind === 'sample').length;
    expect(samples).toBeLessThan(5);
  });

  it('compares across when one source covers both databases', async () => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: codes(100, 500), label: codes(100) }), {
      keys: ['ventas', 'ventas'],
      databases: ['sales_db', 'crm_db'],
    });
    expect(result.findings[0]).toMatchObject({ code: 'relationship_proof_failed', evidence: { reason: 'join_empty', sourceKeys: ['ventas'] } });
  });

  it('stops with the run', async () => {
    const stop = new AbortController();
    const discovery = discoveryOf({ account_code: codes(100) }, { account_code: codes(100) });
    discovery.readKeys.mockImplementationOnce(async () => {
      stop.abort(new Error('cancelled'));
      return { data: { keys: codes(100) } };
    });
    await expect(prove(discovery, { signal: stop.signal })).rejects.toThrow('cancelled');
    expect(discovery.readKeys).toHaveBeenCalledTimes(1);
  });
});

describe('Ontology Doctor: every other outcome of the proof between two sources', () => {
  const healthy = () => discoveryOf({ account_code: codes(100) }, { account_code: codes(100), label: codes(100, 0, 'L') });
  const only = (result: Awaited<ReturnType<typeof prove>>) => {
    expect(result.findings).toHaveLength(1);
    return result.findings[0];
  };
  const inconclusive = (reason: string) =>
    expect.objectContaining({
      code: 'relationship_proof_inconclusive',
      severity: 'inconclusive',
      evidence: expect.objectContaining({ reason, sourceKeys: ['ventas', 'ops'] }),
    });

  it('raises nothing when the other column repeats the key (#758)', async () => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: codes(100), label: codes(100) }));
    expect(result.findings).toEqual([]);
  });

  it('is degraded when another column of the target matches as well', async () => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: codes(100), label: codes(100).reverse() }));
    expect(only(result)).toMatchObject({
      code: 'relationship_proof_failed',
      severity: 'degraded',
      evidence: { reason: 'no_better_than_chance', otherColumnMatchPercent: 100 },
    });
  });

  it('is inconclusive when the source table has no key', async () => {
    const result = await prove(discoveryOf({ account_code: [] }, { account_code: codes(100), label: codes(100, 0, 'L') }));
    expect(only(result)).toEqual(inconclusive('no_rows'));
  });

  it('is inconclusive, not failed, without a decoy column when the names say nothing', async () => {
    const input = modelWith('text', false);
    const definition = input.model.semantic_model[0];
    definition.datasets[0].fields = [plainField('buyer')];
    definition.relationships![0].from_columns = ['buyer'];
    const result = await prove(discoveryOf({ buyer: codes(100) }, { account_code: codes(100) }), { input });
    expect(only(result)).toEqual(inconclusive('no_decoy_columns'));
    expect(textOf(result.findings[0])).toMatch(/could not decide/);
  });

  it('is inconclusive for a key type that cannot be compared', async () => {
    const discovery = healthy();
    const result = await prove(discovery, { input: modelWith('boolean') });
    expect(only(result)).toEqual(inconclusive('unsupported_type'));
    expect(discovery.readKeys).not.toHaveBeenCalled();
  });

  // A missing column is the warehouse check's finding; here the join is only not proved, as inside one source
  it('is inconclusive for a join on a column that the dataset does not have', async () => {
    const input = modelWith();
    input.model.semantic_model[0].relationships![0].to_columns = ['gone'];
    const discovery = healthy();
    const result = await prove(discovery, { input });
    expect(only(result)).toEqual(inconclusive('column_missing'));
    expect(discovery.readKeys).not.toHaveBeenCalled();
  });

  it.each([
    ['timeout', () => engineError(`canceling statement due to statement timeout ${SECRET}`, '57014')],
    ['permission_denied', () => engineError(`permission denied for ${SECRET}`, '42501')],
    ['query_failed', () => engineError(`syntax error at ${SECRET}`, '42601')],
  ])('is inconclusive with %s when a side cannot be read, and names that side', async (reason, error) => {
    const result = await prove(discoveryOf({ account_code: codes(100) }, { account_code: codes(100) }, { 'connection-2': error }));
    expect(only(result)).toEqual(inconclusive(reason));
    expect(result.findings[0].evidence.sourceKey).toBe('ops');
    expect(result).toMatchObject({ judged: [], examined: [REL], layer: { status: 'inconclusive' } });
  });

  it('is inconclusive when the keys cannot be compared, without the words of DuckDB', async () => {
    duckdbDown = true;
    try {
      const result = await prove(healthy());
      expect(only(result)).toEqual(inconclusive('duckdb_failed'));
      expect(result.findings[0].evidence.sourceKey).toBeUndefined();
    } finally {
      duckdbDown = false;
    }
  });

  it('is inconclusive, with no statement, when the source of an end cannot be told', async () => {
    const discovery = healthy();
    const result = await prove(discovery, { unplaced: ['accounts'] });
    expect(only(result)).toMatchObject({ code: 'relationship_proof_inconclusive', evidence: { reason: 'source_unresolved' } });
    expect(discovery.readKeys).not.toHaveBeenCalled();
    expect(discovery.runRelationshipProof).not.toHaveBeenCalled();
  });
});

it('a stored check of a relationship between two sources names them, and reads as sampled keys', () => {
  const input = modelWith();
  const part = (sourceKey: string, datasets: string[]) => ({ sourceKey, datasets, catalog: null });
  const catalog = { parts: [part('ventas', ['orders']), part('ops', ['accounts'])], unresolved: [] } as unknown as DoctorCatalog;
  const { findings } = runModelChecks({
    model: input.model,
    catalog,
    index: buildDependencyIndex(input),
    elements: [row({ checkStatus: 'inconclusive', reasonCode: 'dense_integer_keys' } as never)] as never,
  });
  const found = findings.find((f) => f.code === 'relationship_check_inconclusive')!;
  expect(found.evidence).toEqual({ reason: 'dense_integer_keys', sourceKeys: ['ventas', 'ops'] });
  expect(textOf(found)).toContain('serial numbers of any other system');
});
