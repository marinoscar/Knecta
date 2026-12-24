/**
 * The proof of a relationship between two connections (#645, design record
 * sections 12.2 to 12.4). The statements built in code run on DuckDB, one
 * session per connection.
 */
import { StatementTimeoutError } from '../../../../../connections/drivers/duckdb-tables';
import { Logger } from '@nestjs/common';
import { MAX_HASHES_PER_READ } from '../../../../../discovery/key-read-sql';
import { isIntegerColumn } from '../key-columns';
import { CrossSourceProof, CrossSourceProofOptions, proveAcrossSources } from '../prove-across-sources';
import { proveBetween } from '../prove-between';
import { AT, SOURCES, Table, column, datasetOf, duckWarehouse, range, relationship } from './duck-warehouse';
import type { ProposedRelationship } from '../../relationship-proposals';

const PLANTED = 'zq-planted-key-7001';

const codes = (n: number) => range(n, (i) => `c-${i * 13}`);
/** `orders.customer_code` of connection a against `customers.customer_code` of connection b. */
const pair = (from: unknown[], to: unknown[], opts: { type?: [string, string]; toKey?: boolean; other?: unknown[] } = {}): Table[] => {
  const [fromType, toType] = opts.type ?? ['text', 'text'];
  return [
    { side: 'a', name: 'orders', columns: [column('customer_code', fromType, from)] },
    {
      side: 'b',
      name: 'customers',
      columns: [
        column('customer_code', toType, to, { isKey: opts.toKey ?? true }),
        column('other', toType, opts.other ?? to.map((_, i) => (toType === 'text' ? `o-${i}` : -1000 - i))),
      ],
    },
  ];
};
const join = (extra: Partial<ProposedRelationship> = {}) => relationship('orders', ['customer_code'], 'customers', ['customer_code'], extra);

async function prove(tables: Table[], r: ProposedRelationship = join(), options: Partial<CrossSourceProofOptions> = {}) {
  const warehouse = await duckWarehouse(tables);
  try {
    const proof = await proveAcrossSources(
      r,
      AT,
      { datasets: tables.map(datasetOf), profiles: [], sampleKeys: 5000, ...options },
      warehouse.runner,
    );
    return { proof, calls: warehouse.calls };
  } finally {
    await warehouse.close();
  }
}

const outcome = (proof: CrossSourceProof) => [proof.checkStatus, proof.reasonCode ?? null];
const requestsOf = (calls: Awaited<ReturnType<typeof prove>>['calls'], kind: string) =>
  calls.map((c) => c.request as any).filter((q) => q?.kind === kind);

describe('isIntegerColumn', () => {
  it.each([
    ['NUMBER with scale 0', { dataType: 'NUMBER', numericScale: 0 }, true],
    ['NUMBER with scale 2', { dataType: 'NUMBER', numericScale: 2 }, false],
    ['numeric, native DECIMAL(18,0)', { dataType: 'numeric', nativeType: 'DECIMAL(18,0)' }, true],
    ['numeric, native DECIMAL(18,2)', { dataType: 'numeric', nativeType: 'DECIMAL(18,2)' }, false],
    ['numeric without a scale', { dataType: 'numeric', nativeType: 'numeric' }, false],
    ['FLOAT', { dataType: 'FLOAT', numericScale: 0 }, false],
    ['bigint', { dataType: 'bigint' }, true],
    ['text', { dataType: 'text' }, false],
  ])('%s', (_name, col, expected) => {
    expect(isIntegerColumn(col)).toBe(expected);
  });
});

describe('the outcomes of the proof (design record 12.4)', () => {
  it.each([
    ['every key is found', pair(codes(40), codes(60)), {}, ['passed', null]],
    ['keys differ in case and white space only', pair(codes(40).map((c) => `  ${String(c).toUpperCase()}\t`), codes(60)), {}, ['passed', null]],
    ['no row', pair([], codes(60)), {}, ['inconclusive', 'no_rows']],
    ['19 distinct keys', pair(codes(19), codes(60)), {}, ['inconclusive', 'sample_too_small']],
    ['20 distinct keys', pair(codes(20), codes(60)), {}, ['passed', null]],
    ['no key matches', pair(range(30, (i) => `x-${i}`), codes(60)), {}, ['failed', 'join_empty']],
    ['fewer than half match', pair([...codes(9), ...range(21, (i) => `x-${i}`)], codes(60)), {}, ['failed', 'low_containment']],
    ['another column of the target matches as well, in other rows', pair(codes(40), codes(60), { other: codes(60).reverse() }), {}, ['failed', 'no_better_than_chance']],
    ['the target is not unique', pair(codes(40), [...codes(40), ...codes(40)], { toKey: false }), {}, ['inconclusive', 'target_not_unique']],
    ['a float with a fraction', pair(range(30, (i) => i + 0.5), range(30, (i) => i + 0.5), { type: ['float', 'float'] }), {}, ['inconclusive', 'unsupported_type']],
    ['a date', pair(range(30, (i) => `2020-01-${(i % 28) + 1}`), codes(30), { type: ['date', 'text'] }), {}, ['inconclusive', 'unsupported_type']],
    ['numbers with an empty fraction', pair(range(30, (i) => i * 100), range(60, (i) => i * 100), { type: ['numeric', 'integer'] }), {}, ['passed', null]],
    ['a column that the dataset does not have', pair(codes(40), codes(60)), { fromColumns: ['gone'] }, ['failed', 'column_missing']],
  ])('%s', async (_name, tables, extra, expected) => {
    const { proof } = await prove(tables, join(extra));
    expect(outcome(proof)).toEqual(expected);
  });

  it('records counts and ratios of the sample, and warns about what is left over', async () => {
    const { proof } = await prove(pair([...codes(30), 'x-1', 'x-2'], codes(60)));
    expect(proof).toMatchObject({ checkStatus: 'passed', cardinality: 'one_to_one', fullyMatching: false });
    expect(proof.evidence).toMatchObject({
      kind: 'cross_source',
      engine: 'duckdb',
      sampledKeys: 32,
      matchedKeys: 30,
      matchRate: 0.9375,
      coercions: ['text_cast', 'trim', 'case'],
    });
    expect(JSON.stringify(proof)).not.toContain('c-13');
  });

  it('asks the target for the sampled keys only, by their MD5', async () => {
    const { proof, calls } = await prove(pair(codes(100), codes(200)), join(), { sampleKeys: 30 });
    expect(proof.evidence.sampledKeys).toBe(30);
    expect(calls.filter((c) => c.method === 'readKeys').map((c) => c.connectionId)).toEqual(['conn-a', 'conn-b', 'conn-b']);
    const [lookup] = requestsOf(calls, 'lookup');
    expect(lookup.hashes).toHaveLength(30);
    expect(JSON.stringify(calls)).not.toContain('c-13');
  });

  it('splits more hashes than one statement takes', async () => {
    const n = MAX_HASHES_PER_READ + 1;
    const { proof, calls } = await prove(pair(codes(n), codes(n)), join(), { sampleKeys: n });
    expect(proof.evidence).toMatchObject({ sampledKeys: n, matchedKeys: n });
    expect(requestsOf(calls, 'lookup').map((q) => q.hashes.length)).toEqual([MAX_HASHES_PER_READ, 1]);
  }, 120_000);

  it('reports the match rate without leading zeros and changes nothing', async () => {
    const tables = pair(range(30, (i) => `00${i * 37}`), range(60, (i) => i * 37), { type: ['text', 'integer'] });
    const { proof } = await prove(tables);
    expect(outcome(proof)).toEqual(['failed', 'join_empty']);
    expect(proof.evidence).toMatchObject({ matchRate: 0, zeroPaddingMatchRate: 1 });
  });
});

describe('serial numbers are no shared key', () => {
  const serial = (type: [string, string] = ['integer', 'integer']) =>
    pair(
      range(100, (i) => (type[0] === 'text' ? String(i) : i)),
      range(120),
      { type },
    );

  it.each([
    ['equal names', serial(), {}, ['inconclusive', 'dense_integer_keys']],
    ['text on the from side and a declared origin', serial(['text', 'integer']), { origin: 'declared' as const }, ['inconclusive', 'dense_integer_keys']],
    ['a link a person wrote', serial(), { candidateSource: 'context_link' as const }, ['passed', null]],
  ])('%s', async (_name, tables, extra, expected) => {
    const { proof } = await prove(tables, join(extra));
    expect(outcome(proof)).toEqual(expected);
  });

  it('tells decimals without a fraction apart by the scale in the catalog', async () => {
    const tables = pair(range(100), range(120), { type: ['numeric', 'numeric'] });
    for (const c of tables.flatMap((t) => t.columns)) Object.assign(c, { nativeType: 'DECIMAL(18,0)' });
    const { proof } = await prove(tables);
    expect(outcome(proof)).toEqual(['inconclusive', 'dense_integer_keys']);
  });

  it('passes sparse codes and reads no range of a column that does not defeat them', async () => {
    const { proof, calls } = await prove(pair(range(100, (i) => i * 1009), range(200, (i) => i * 1009), { type: ['integer', 'integer'] }));
    expect(outcome(proof)).toEqual(['passed', null]);
    expect(proof.evidence.denseIntegers.status).toBe('not_dense');
    expect(requestsOf(calls, 'integer_range').map((q) => q.column)).toEqual(['customer_code']);
  });

  /** `code` is every third number; `id` beside it is 1 to 1000 and so holds every code of the sample. */
  const besideSerialId = () =>
    pair(range(300, (i) => i * 3), range(1000, (i) => i * 3), { type: ['integer', 'integer'], other: range(1000) });

  it('leaves a serial id column out of the decoys', async () => {
    const { proof } = await prove(besideSerialId());
    expect(outcome(proof)).toEqual(['passed', null]);
    expect(proof.evidence.decoys).toMatchObject({ status: 'skipped', reason: 'no_decoy_columns', denseLeftOut: 1 });
  });

  it('then needs the names or a person to say so', async () => {
    const { proof } = await prove(besideSerialId(), join({ nameEvidence: false }));
    expect(outcome(proof)).toEqual(['inconclusive', 'no_decoy_columns']);
  });
});

describe('a target column that repeats the key (#758)', () => {
  const oneDifferent = () => codes(60).map((c, i) => (i === 59 ? 'x-1' : c));

  it('is left out: the join passes with name evidence, and is inconclusive without', async () => {
    const tables = pair(codes(40), codes(60), { other: oneDifferent() });
    const { proof, calls } = await prove(tables);
    expect(outcome(proof)).toEqual(['passed', null]);
    expect(proof.evidence.decoys).toMatchObject({ status: 'skipped', reason: 'no_decoy_columns', copiesLeftOut: 1 });
    expect(calls.filter((c) => (c.request as any)?.kind === 'key_copy').map((c) => c.connectionId)).toEqual(['conn-b']);
    expect(outcome((await prove(tables, join({ nameEvidence: false }))).proof)).toEqual(['inconclusive', 'no_decoy_columns']);
  });

  it('gives its place to the next column, whose chance match still fails the join', async () => {
    const tables = pair(codes(40), codes(60), { other: oneDifferent() });
    tables[1].columns.push(column('shuffled', 'text', codes(60).reverse()));
    const { proof } = await prove(tables);
    expect(outcome(proof)).toEqual(['failed', 'no_better_than_chance']);
    expect(proof.evidence.decoys).toMatchObject({ status: 'failed', count: 1, copiesLeftOut: 1 });
  });

  it('is inconclusive when the copies cannot be counted', async () => {
    const tables = pair(codes(40), codes(60), { other: codes(60) });
    const warehouse = await duckWarehouse(tables);
    const counts = warehouse.runner.runRelationshipProof;
    warehouse.runner.runRelationshipProof = (c, d, request) =>
      request.kind === 'key_copy' ? Promise.reject(Object.assign(new Error('canceling statement'), { code: '57014' })) : counts(c, d, request);
    const proof = await proveAcrossSources(join(), AT, { datasets: tables.map(datasetOf), profiles: [], sampleKeys: 5000 }, warehouse.runner);
    expect(outcome(proof)).toEqual(['inconclusive', 'timeout']);
    await warehouse.close();
  });
});

describe('a composite key', () => {
  const tables = (): Table[] => [
    { side: 'a', name: 'orders', columns: [column('region', 'text', range(40, () => 'n')), column('code', 'integer', range(40, (i) => i * 11))] },
    {
      side: 'b',
      name: 'customers',
      columns: [
        column('region', 'text', range(60, () => 'N'), { isKey: true }),
        column('code', 'integer', range(60, (i) => i * 11), { isKey: true }),
      ],
    },
  ];
  const composite = (extra: Partial<ProposedRelationship> = {}) =>
    relationship('orders', ['region', 'code'], 'customers', ['region', 'code'], extra);

  it.each([
    ['with name evidence', {}, ['passed', null]],
    ['without', { nameEvidence: false }, ['inconclusive', 'no_decoy_columns']],
  ])('%s', async (_name, extra, expected) => {
    const { proof } = await prove(tables(), composite(extra));
    expect(outcome(proof)).toEqual(expected);
    expect(proof.evidence.coercions).toContain('composite_key');
  });
});

describe('a check that cannot run', () => {
  const tables = pair(codes(40), codes(60));
  const run = async (fail: Error | undefined, options: Partial<CrossSourceProofOptions> = {}) => {
    const warehouse = await duckWarehouse(tables);
    if (fail) warehouse.runner.readKeys = async () => Promise.reject(fail);
    try {
      return await proveAcrossSources(join(), AT, { datasets: tables.map(datasetOf), profiles: [], sampleKeys: 5000, ...options }, warehouse.runner);
    } finally {
      await warehouse.close();
    }
  };

  let logs: unknown[][];
  beforeEach(() => {
    logs = [];
    for (const method of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logs.push(args));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  const error = (message: string, extra: object = {}) => Object.assign(new Error(`${message} (${PLANTED})`), extra);

  it.each([
    ['permission_denied', error('permission denied for table orders', { code: '42501' })],
    ['timeout', error('canceling statement', { code: '57014' })],
    ['unsupported_engine', error('not supported for mysql', { name: 'ProofNotSupportedError' })],
    ['query_failed', error('invalid input')],
  ])('is inconclusive with %s, and the error text goes nowhere', async (reason, thrown) => {
    const proof = await run(thrown);
    expect(outcome(proof)).toEqual(['inconclusive', reason]);
    expect(JSON.stringify([proof, logs])).not.toContain(PLANTED);
  });

  it('is inconclusive with duckdb_failed when the comparison fails', async () => {
    const proof = await run(undefined, {
      openSession: async () => ({
        exec: async () => Promise.reject(error('Conversion Error')),
        query: jest.fn(),
        queryCapped: jest.fn(),
        lockDown: jest.fn(),
        close: jest.fn(async () => {}),
      }),
    });
    expect(outcome(proof)).toEqual(['inconclusive', 'duckdb_failed']);
    expect(JSON.stringify([proof, logs])).not.toContain(PLANTED);
  });

  it('is inconclusive with timeout when the comparison passes its time limit', async () => {
    const proof = await run(undefined, {
      openSession: async () => ({
        exec: async () => Promise.reject(new StatementTimeoutError()),
        query: jest.fn(),
        queryCapped: jest.fn(),
        lockDown: jest.fn(),
        close: jest.fn(async () => {}),
      }),
    });
    expect(outcome(proof)).toEqual(['inconclusive', 'timeout']);
  });

  it('is inconclusive with timeout when a read takes too long', async () => {
    const warehouse = await duckWarehouse(tables);
    warehouse.runner.readKeys = () => new Promise(() => {});
    const proof = await proveAcrossSources(join(), AT, { datasets: tables.map(datasetOf), profiles: [], sampleKeys: 5000, timeoutMs: 20 }, warehouse.runner);
    expect(outcome(proof)).toEqual(['inconclusive', 'timeout']);
    await warehouse.close();
  });

  it('throws instead of answering when the run is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(run(undefined, { signal: controller.signal })).rejects.toThrow(/abort/i);
  });
});

describe('proveBetween', () => {
  const tables = pair(codes(40), codes(60));
  const datasets = tables.map(datasetOf);
  const options = { datasets, profiles: [], sampleKeys: 5000 };

  it('proves across when the sources differ, and inside one source otherwise', async () => {
    const warehouse = await duckWarehouse(tables);
    const across = await proveBetween(join(), SOURCES, options, warehouse.runner);
    expect(across.evidence).toMatchObject({ kind: 'cross_source' });
    await warehouse.close();

    const runner = { readKeys: jest.fn(), listColumns: jest.fn(), runRelationshipProof: jest.fn(async () => Promise.reject(new Error('down'))) };
    const oneSource = { ...options, datasets: tables.map((t) => datasetOf({ ...t, side: 'a' })) };
    const inside = await proveBetween(join(), [SOURCES[0]], oneSource, runner);
    expect(inside.evidence).not.toHaveProperty('kind');
    expect(runner.readKeys).not.toHaveBeenCalled();
  });

  it('proves across two databases that one source covers', async () => {
    const warehouse = await duckWarehouse(tables);
    const whole = [{ ...SOURCES[0], databaseName: null }];
    const twoDatabases = tables.map((t, i) => ({ ...datasetOf({ ...t, side: 'a' }), source: `db${i}.public.${t.name}` }));
    const readKeys = jest.fn(async (_c: string, database: string) => Promise.reject(new Error(database)));
    const proof = await proveBetween(join(), whole, { ...options, datasets: twoDatabases }, { ...warehouse.runner, readKeys });
    expect(proof.evidence).toMatchObject({ kind: 'cross_source' });
    expect(readKeys.mock.calls[0][1]).toBe('db0');
    await warehouse.close();
  });

  it('is inconclusive with unknown_source when a dataset does not tell its connection', async () => {
    const runner = { readKeys: jest.fn(), listColumns: jest.fn(), runRelationshipProof: jest.fn() };
    const unknown = tables.map((t, i) => datasetOf({ ...t, side: i === 0 ? 'a' : ('gone' as 'b') }));
    const proof = await proveBetween(join(), SOURCES, { ...options, datasets: unknown }, runner);
    expect([proof.checkStatus, proof.reasonCode]).toEqual(['inconclusive', 'unknown_source']);
    expect(runner.readKeys).not.toHaveBeenCalled();
    expect(runner.runRelationshipProof).not.toHaveBeenCalled();
  });
});
