/**
 * SMQ.7 (#315): each proof step on fake driver results (in-memory tables),
 * no database. Covers uniqueness, probe and text cast, containment and
 * orphans, decoys, the dense integer guard, composite keys, timeouts and
 * permission errors, and that evidence holds numbers only.
 */
import { PROOF_STATEMENT_TIMEOUT_MS } from '../../../../discovery/relationship-proof-sql';
import {
  DECOY_MARGIN,
  DEFAULT_PROOF_TIMEOUT_MS,
  MAX_DECOYS,
  MAX_DECOY_TRIES,
  isKeyCopy,
  proofErrorReason,
  proveRelationship,
  ProveContext,
  pickDecoys,
  typeFamily,
} from '../prove-relationship';
import type { ProposedRelationship } from '../relationship-proposals';
import { inMemoryProofRunner, Rows } from '../../__tests__/helpers/in-memory-proof-runner';

const SENTINEL = 'VALUE-SENTINEL-41c7';

type Col = { name: string; dataType: string; pk?: boolean };

const SCHEMA: Record<string, Col[]> = {
  customers: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'age', dataType: 'integer' },
    { name: 'name', dataType: 'character varying' },
  ],
  orders: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'customer_id', dataType: 'integer' },
    { name: 'quantity', dataType: 'integer' },
    { name: 'customer_ref', dataType: 'character varying' },
    { name: 'note', dataType: 'character varying' },
  ],
  clones: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'legacy_id', dataType: 'integer' },
  ],
  tags: [
    { name: 'label', dataType: 'character varying' },
  ],
  lines: [
    { name: 'order_id', dataType: 'integer' },
    { name: 'line_no', dataType: 'integer' },
    { name: 'qty', dataType: 'integer' },
  ],
  line_notes: [
    { name: 'order_id', dataType: 'integer' },
    { name: 'line_no', dataType: 'integer' },
  ],
  sparse: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'ref', dataType: 'integer' },
  ],
  far: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'ref', dataType: 'integer' },
  ],
  empty: [
    { name: 'id', dataType: 'integer', pk: true },
    { name: 'customer_id', dataType: 'integer' },
  ],
};

const ROWS: Rows = {
  customers: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, age: 20 + i, name: `${SENTINEL}-${i}` })),
  orders: Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    customer_id: i === 49 ? 99 : (i % 20) + 1, // one orphan row
    quantity: (i % 5) + 1,
    customer_ref: String((i % 20) + 1),
    note: SENTINEL,
  })),
  // The same numbers in other rows: a chance match, not a copy of the key (#758)
  clones: Array.from({ length: 20 }, (_, i) => ({ id: i + 1, legacy_id: 20 - i })),
  tags: [{ label: 'a' }, { label: 'a' }, { label: 'b' }],
  lines: [
    { order_id: 1, line_no: 1, qty: 1 },
    { order_id: 1, line_no: 2, qty: 1 },
    { order_id: 2, line_no: 1, qty: 1 },
  ],
  line_notes: [
    { order_id: 1, line_no: 1 },
    { order_id: 2, line_no: 1 },
    { order_id: 2, line_no: 7 },
    { order_id: 3, line_no: 9 },
  ],
  sparse: [
    { id: 1, ref: 1 },
    { id: 2, ref: 1000 },
    { id: 3, ref: 2000 },
  ],
  far: [
    { id: 1, ref: 1000 },
    { id: 2, ref: 2000 },
  ],
  empty: [],
};

const field = (name: string, dataType: string, pk?: boolean) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType, is_primary_key: !!pk } }) }],
});

function ctx(over: Partial<ProveContext> = {}, schema = SCHEMA): ProveContext {
  return {
    connectionId: 'conn-1',
    database: 'db',
    datasets: Object.entries(schema).map(([t, cols]) => ({
      name: t,
      source: `db.public.${t}`,
      fields: cols.map((c) => field(c.name, c.dataType, c.pk)),
    })) as any,
    profiles: Object.entries(schema).map(([t, cols]) => ({
      table: `public.${t}`,
      schema: 'public',
      name: t,
      status: 'profiled',
      columns: cols.map((c) => ({
        name: c.name,
        dataType: c.dataType,
        isPrimaryKey: !!c.pk,
        distinctCount: new Set((ROWS[t] ?? []).map((r) => r[c.name])).size,
        allEmpty: false,
      })),
      declaredUniqueKeys: t === 'lines' ? [['order_id', 'line_no']] : [],
    })) as any,
    ...over,
  };
}

function rel(from: string, fromColumns: string[], to: string, toColumns: string[], over: Partial<ProposedRelationship> = {}): ProposedRelationship {
  return {
    id: 'c1',
    name: `${from}_to_${to}`,
    from,
    to,
    fromColumns,
    toColumns,
    fromSchema: 'public',
    fromTable: from,
    toSchema: 'public',
    toTable: to,
    origin: 'inferred',
    candidateSource: 'naming_pattern',
    nameEvidence: false,
    ...over,
  };
}

const runner = () => inMemoryProofRunner(ROWS);

describe('proveRelationship (SMQ.7)', () => {
  it('passes a declared key, reports orphans and cardinality, never accepted-level full match with an orphan', async () => {
    const r = runner();
    const proof = await proveRelationship(rel('orders', ['customer_id'], 'customers', ['id'], { origin: 'declared', candidateSource: 'database_constraint', nameEvidence: true }), ctx(), r);
    expect(proof.checkStatus).toBe('passed');
    expect(proof.cardinality).toBe('many_to_one');
    expect(proof.evidence.uniqueness).toEqual({ status: 'declared' });
    expect(proof.evidence.probe).toEqual({ status: 'hit', castToText: false });
    expect(proof.evidence.containment).toEqual({ ratio: 0.9524, fromRows: 50, fromDistinct: 21, matchedDistinct: 20 });
    expect(proof.evidence.orphanRows).toBe(1);
    // age 20..39 against customer ids 1..20: one value in common
    expect(proof.evidence.decoys).toMatchObject({ status: 'passed', count: 1, bestContainment: 0.0476, requiredMargin: DECOY_MARGIN });
    // Both sides are dense small integer ranges, but a declared key supports the join
    expect(proof.evidence.denseIntegers.status).toBe('not_dense'); // 99 stretches the from range
    expect(proof.fullyMatching).toBe(false);
    // No uniqueness query: the profile declares the key
    expect(r.calls.some((c) => c.kind === 'uniqueness')).toBe(false);
  });

  it('dense integer keys without declared or name evidence are inconclusive', async () => {
    const proof = await proveRelationship(rel('orders', ['quantity'], 'customers', ['id'], { candidateSource: 'naming_pattern', namingScore: 0.3 }), ctx(), runner());
    expect(proof.evidence.containment?.ratio).toBe(1);
    expect(proof.evidence.decoys.status).toBe('passed');
    expect(proof.evidence.denseIntegers).toEqual({ status: 'dense', fromDensity: 1, toDensity: 1 });
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'dense_integer_keys' });
  });

  it('the same dense keys pass with name evidence', async () => {
    const proof = await proveRelationship(rel('orders', ['quantity'], 'customers', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(proof.checkStatus).toBe('passed');
  });

  it('fails when a decoy column matches as well (no better than chance)', async () => {
    const proof = await proveRelationship(rel('orders', ['quantity'], 'clones', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(proof.evidence.decoys).toMatchObject({ status: 'failed', bestContainment: 1, margin: 0 });
    expect(proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
  });

  it('fails on low containment and on an empty join', async () => {
    const low = await proveRelationship(rel('sparse', ['ref'], 'customers', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(low.evidence.containment?.ratio).toBe(0.3333);
    expect(low).toMatchObject({ checkStatus: 'failed', reasonCode: 'low_containment' });

    const empty = await proveRelationship(rel('far', ['ref'], 'customers', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(empty.evidence.probe.status).toBe('empty');
    expect(empty).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty' });
  });

  it('is inconclusive when the target is not unique (count query)', async () => {
    // A model proposal into a non-unique target whose labels do not match: failed outranks the uniqueness reason
    const proof = await proveRelationship(rel('customers', ['name'], 'tags', ['label'], { origin: 'model_suggested' }), ctx(), runner());
    expect(proof.evidence.uniqueness).toEqual({ status: 'not_unique', keyRows: 3, keyDistinct: 2 });
    expect(proof.checkStatus).toBe('failed');

    const self = await proveRelationship(rel('tags', ['label'], 'tags', ['label'], { nameEvidence: true }), ctx(), runner());
    expect(self).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'target_not_unique' });
  });

  it('proves a composite key on all its columns', async () => {
    const r = runner();
    const proof = await proveRelationship(rel('line_notes', ['order_id', 'line_no'], 'lines', ['order_id', 'line_no'], { origin: 'declared', nameEvidence: true }), ctx(), r);
    // (1,1) and (2,1) match; (2,7) and (3,9) do not: the second column counts
    expect(proof.evidence.containment).toEqual({ ratio: 0.5, fromRows: 4, fromDistinct: 4, matchedDistinct: 2 });
    expect(proof.evidence.columns).toBe(2);
    expect(proof.evidence.uniqueness.status).toBe('declared');
    expect(proof.evidence.decoys).toMatchObject({ status: 'skipped', reason: 'composite_key' });
    const containment = r.calls.find((c) => c.kind === 'containment') as any;
    expect(containment.from.columns).toEqual(['order_id', 'line_no']);
    expect(containment.to.columns).toEqual(['order_id', 'line_no']);
    expect(proof.checkStatus).toBe('passed');
  });

  it('a composite key matching on the first column only fails', async () => {
    const proof = await proveRelationship(
      rel('line_notes', ['order_id', 'line_no'], 'lines', ['order_id', 'line_no'], { origin: 'declared', nameEvidence: true }),
      ctx(),
      inMemoryProofRunner({ ...ROWS, line_notes: [{ order_id: 1, line_no: 5 }, { order_id: 2, line_no: 6 }] }),
    );
    expect(proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'join_empty' });
  });

  it('retries the probe with both sides cast to text when the types differ', async () => {
    const proof = await proveRelationship(rel('orders', ['customer_ref'], 'customers', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(proof.evidence.castUsed).toBe(true);
    expect(proof.evidence.probe).toEqual({ status: 'hit', castToText: true });
    expect(proof.evidence.containment?.ratio).toBe(1);
    expect(proof.checkStatus).toBe('passed');
  });

  it('one-to-one when the from side is unique; a relationship without decoys or evidence is inconclusive', async () => {
    const proof = await proveRelationship(rel('clones', ['legacy_id'], 'customers', ['id'], { nameEvidence: true }), ctx(), runner());
    expect(proof.cardinality).toBe('one_to_one');
    expect(proof.evidence.fromUnique).toBe(true);
    expect(proof.fullyMatching).toBe(true);

    const noDecoy = await proveRelationship(
      rel('orders', ['note'], 'tags', ['label'], { origin: 'model_suggested' }),
      ctx({}, { ...SCHEMA, tags: [{ name: 'label', dataType: 'character varying', pk: true }] }),
      inMemoryProofRunner({ ...ROWS, tags: [{ label: SENTINEL }] }),
    );
    expect(noDecoy.evidence.decoys).toMatchObject({ status: 'skipped', reason: 'no_decoy_columns' });
    expect(noDecoy).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'no_decoy_columns' });
  });

  it('a timed-out statement is inconclusive, never passed', async () => {
    const slow = inMemoryProofRunner(ROWS, { delayMs: (req) => (req.kind === 'containment' ? 200 : 0) });
    const proof = await proveRelationship(
      rel('orders', ['customer_id'], 'customers', ['id'], { origin: 'declared', nameEvidence: true }),
      ctx({ timeoutMs: 20 }),
      slow,
    );
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'timeout' });
    expect(proof.fullyMatching).toBe(false);
  });

  it('a permission error is inconclusive with its reason', async () => {
    const denied = inMemoryProofRunner(ROWS, {
      fail: (req) => (req.kind === 'probe' ? Object.assign(new Error('permission denied for table customers'), { code: '42501' }) : null),
    });
    const proof = await proveRelationship(rel('orders', ['customer_id'], 'customers', ['id'], { origin: 'declared', nameEvidence: true }), ctx(), denied);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'permission_denied' });
  });

  it('no rows, or a missing column, are not passed', async () => {
    const none = await proveRelationship(rel('empty', ['customer_id'], 'customers', ['id'], { origin: 'declared', nameEvidence: true }), ctx(), runner());
    expect(none).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'no_rows' });
    const r = runner();
    const missing = await proveRelationship(rel('orders', ['nope'], 'customers', ['id']), ctx(), r);
    expect(missing).toMatchObject({ checkStatus: 'failed', reasonCode: 'column_missing' });
    expect(r.calls).toHaveLength(0);
  });

  it('evidence holds numbers and outcomes, never a warehouse value', async () => {
    const proofs = await Promise.all([
      proveRelationship(rel('orders', ['customer_id'], 'customers', ['id'], { origin: 'declared', nameEvidence: true }), ctx(), runner()),
      proveRelationship(rel('orders', ['note'], 'customers', ['name']), ctx(), runner()),
    ]);
    expect(JSON.stringify(proofs)).not.toContain(SENTINEL);
  });
});

describe('a target column that repeats the key (#758)', () => {
  type Target = Record<string, unknown>[];
  const code = (i: number) => `K-${i * 7}`;

  /** `sales.store_code` against `stores.code`, whose other columns are those of `target`. */
  async function prove(target: Target, over: Partial<ProposedRelationship> = {}, opts: Parameters<typeof inMemoryProofRunner>[1] = {}, context: Partial<ProveContext> = {}) {
    const columns = Object.keys(target[0]);
    const rows: Rows = { stores: target, sales: target.map((r) => ({ store_code: r.code })) };
    const base = ctx(context, {
      sales: [{ name: 'store_code', dataType: 'character varying' }],
      stores: columns.map((name) => ({ name, dataType: 'character varying', pk: name === 'code' })),
    });
    for (const p of base.profiles) for (const c of p.columns) c.distinctCount = new Set((rows[p.name] ?? []).map((r) => r[c.name])).size;
    const r = inMemoryProofRunner(rows, opts);
    const proof = await proveRelationship(rel('sales', ['store_code'], 'stores', ['code'], { nameEvidence: true, ...over }), base, r);
    return { proof, calls: r.calls, copies: r.calls.filter((c) => c.kind === 'key_copy') };
  }
  /** `n` stores; the natural key repeats the key except in the first `different` rows. */
  const stores = (n: number, different: number, extra: (i: number) => Record<string, unknown> = () => ({})): Target =>
    Array.from({ length: n }, (_, i) => ({ code: code(i), natural_key: i < different ? `other-${i}` : code(i), ...extra(i) }));

  it.each([
    [8, 1],
    [853, 1],
    [100, 5],
  ])('a copy in a target of %i rows, %i of them different, is left out and the join passes', async (n, different) => {
    const { proof, copies } = await prove(stores(n, different, (i) => ({ label: `L-${i}` })));
    expect(proof.checkStatus).toBe('passed');
    expect(proof.evidence.decoys).toMatchObject({ status: 'passed', count: 1, bestContainment: 0, copiesLeftOut: 1 });
    expect(copies).toEqual([{ kind: 'key_copy', schema: 'public', table: 'stores', column: 'code', other: 'natural_key', castToText: true }]);
  });

  it.each([
    [30, 3],
    [100, 6],
  ])('a column that differs in more rows (%i rows, %i different) is no copy: the join fails', async (n, different) => {
    const { proof } = await prove(stores(n, different, (i) => ({ label: `L-${i}` })));
    expect(proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
    expect(proof.evidence.decoys).not.toHaveProperty('copiesLeftOut');
  });

  it('a real chance match behind a copy still fails', async () => {
    const { proof } = await prove(stores(40, 0, (i) => ({ shuffled: code((i + 1) % 40) })));
    expect(proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
    expect(proof.evidence.decoys).toMatchObject({ status: 'failed', count: 1, bestContainment: 1, copiesLeftOut: 1 });
  });

  it('only copies: passes with name evidence, inconclusive without', async () => {
    const skipped = { status: 'skipped', reason: 'no_decoy_columns', count: 0, copiesLeftOut: 1 };
    const named = await prove(stores(20, 1));
    expect(named.proof.checkStatus).toBe('passed');
    expect(named.proof.evidence.decoys).toMatchObject(skipped);
    const unnamed = await prove(stores(20, 1), { nameEvidence: false });
    expect(unnamed.proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'no_decoy_columns' });
    expect(unnamed.proof.evidence.decoys).toMatchObject(skipped);
  });

  it('a target of two rows: a copy needs both rows to be equal', async () => {
    expect((await prove(stores(2, 0))).proof.checkStatus).toBe('passed');
    // One row equal, the other holding the first key: every key is found, and one equal row says nothing
    const { proof } = await prove([{ code: 'a', other: 'a' }, { code: 'b', other: 'c' }, { code: null, other: 'b' }]);
    expect(proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
  });

  it('an empty value differs from the key', async () => {
    const withNulls = (nulls: number) => stores(20, 0).map((r, i) => (i < nulls ? { ...r, natural_key: null } : r));
    expect((await prove(withNulls(1))).proof.evidence.decoys).toMatchObject({ copiesLeftOut: 1 });
    expect((await prove(withNulls(3))).proof).toMatchObject({ checkStatus: 'failed', reasonCode: 'no_better_than_chance' });
  });

  it.each([
    ['timeout', { delayMs: (q: { kind: string }) => (q.kind === 'key_copy' ? 200 : 0) }, { timeoutMs: 30 }],
    ['permission_denied', { fail: (q: { kind: string }) => (q.kind === 'key_copy' ? Object.assign(new Error('permission denied'), { code: '42501' }) : null) }, {}],
    ['query_failed', { fail: (q: { kind: string }) => (q.kind === 'key_copy' ? new Error('broken') : null) }, {}],
  ])('a copy count that cannot run (%s) is inconclusive, neither passed nor failed', async (reasonCode, opts, context) => {
    const { proof } = await prove(stores(20, 0), { origin: 'declared' }, opts, context);
    expect(proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode, fullyMatching: false });
    expect(proof.evidence.decoys.status).toBe('not_run');
  });

  it('counts copies only for a column that would fail the join', async () => {
    const { proof, copies } = await prove(Array.from({ length: 20 }, (_, i) => ({ code: code(i), label: `L-${i}` })));
    expect(proof.checkStatus).toBe('passed');
    expect(copies).toHaveLength(0);
    expect(proof.evidence.decoys).not.toHaveProperty('copiesLeftOut');
  });

  it('compares with two columns that are no copies, and tries a bounded number', async () => {
    const wide = (copies: number) =>
      stores(20, 0, (i) => ({
        ...Object.fromEntries(Array.from({ length: copies - 1 }, (_, n) => [`copy_${n}`, code(i)])),
        x: `X-${i}`, y: `Y-${i}`, z: `Z-${i}`,
      }));
    const decoyReads = (calls: { kind: string }[]) => calls.filter((c) => c.kind === 'containment').length - 1;
    const some = await prove(wide(3));
    expect(some.proof.evidence.decoys).toMatchObject({ status: 'passed', count: MAX_DECOYS, copiesLeftOut: 3 });
    expect(decoyReads(some.calls)).toBe(3 + MAX_DECOYS);
    const many = await prove(wide(MAX_DECOY_TRIES + 2), { nameEvidence: false });
    expect(many.proof).toMatchObject({ checkStatus: 'inconclusive', reasonCode: 'no_decoy_columns' });
    expect(decoyReads(many.calls)).toBe(MAX_DECOY_TRIES);
  });

  it.each([
    [853, 852, true],
    [498, 497, true],
    [120, 119, true],
    [8, 7, true],
    [100, 95, true],
    [100, 94, false],
    [2, 2, true],
    [2, 1, false],
    [1, 1, false],
    [0, 0, false],
  ])('isKeyCopy: %i rows, %i equal: %s', (rows, same, expected) => {
    expect(isKeyCopy({ rows, same })).toBe(expected);
  });
});

describe('proof helpers', () => {
  it('typeFamily', () => {
    expect(typeFamily('integer')).toBe('integer');
    expect(typeFamily('NUMBER(38,0)')).toBe('integer');
    expect(typeFamily('numeric(10, 2)')).toBe('decimal');
    expect(typeFamily('character varying')).toBe('text');
    expect(typeFamily('date')).toBe('temporal');
    expect(typeFamily('jsonb')).toBe('other');
  });

  it('pickDecoys takes the columns of the same family, most distinct first', () => {
    const c = ctx();
    const orders = c.datasets.find((d) => d.name === 'orders');
    const profile = c.profiles.find((p) => p.name === 'orders');
    expect(pickDecoys(orders, profile, 'id', 'integer')).toEqual(['customer_id', 'quantity']);
    expect(pickDecoys(orders, profile, 'customer_ref', 'text')).toEqual(['note']);
    expect(pickDecoys(orders, profile, 'id', 'boolean')).toEqual([]);
  });

  it('waits longer than the time limit of the engine, connecting included, so the engine stops the statement (#759)', () => {
    expect(PROOF_STATEMENT_TIMEOUT_MS).toBe(60_000);
    // Snowflake connects for at most 15 s
    expect(DEFAULT_PROOF_TIMEOUT_MS - PROOF_STATEMENT_TIMEOUT_MS).toBeGreaterThan(15_000);
  });

  it('proofErrorReason', () => {
    expect(proofErrorReason(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))).toBe('timeout');
    // Snowflake's own time limit
    expect(
      proofErrorReason(Object.assign(new Error('Statement reached its statement or warehouse timeout of 60 second(s) and was canceled.'), { code: '000630' })),
    ).toBe('timeout');
    expect(proofErrorReason(new Error('permission denied for schema x'))).toBe('permission_denied');
    expect(proofErrorReason(Object.assign(new Error('Relationship proof is not supported for mysql'), { name: 'ProofNotSupportedError' }))).toBe('unsupported_engine');
    expect(proofErrorReason(new Error('syntax error'))).toBe('query_failed');
  });
});
