/** Relationship candidates from the joins in SQL that people wrote (#1348). Pure, and the discovery node without a warehouse. */
import { statement } from '../../../evidence/__tests__/fixtures';
import { SHOP_SOURCES, buyers, inView, purchases, shopDataset, usageOf } from '../../../evidence/__tests__/usage-fixtures';
import { joinsToTry } from '../../../evidence/observed-usage';
import { createDiscoverRelationshipsNode } from '../../nodes/discover-relationships';
import type { TableProfile } from '../../profile/table-profile';
import { hasNameEvidence, numberCandidates } from '../../relationships/relationship-proposals';
import type { RelationshipCandidate } from '../../types/relationship-candidate';
import { MAX_QUERY_JOIN_CANDIDATES_PER_TABLE, withQueryJoins } from '../query-join-candidates';

const JOIN = 'SELECT o.order_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id';
const joinsOf = async (...sql: string[]) => joinsToTry(await usageOf(...sql.map((s) => inView(s))), 3);

const profile = (table: string, rows: number, columns: string[] = [], more: Partial<TableProfile> = {}) =>
  ({
    table: `sales.${table}`, schema: 'sales', name: table, rowCountEstimate: rows, declaredUniqueKeys: [],
    columns: columns.map((name) => ({ name, isPrimaryKey: false, isUnique: false })), ...more,
  }) as unknown as TableProfile;

const ends = (c: RelationshipCandidate) => `${c.fromTable}.${c.fromColumns.join('+')} -> ${c.toTable}.${c.toColumns.join('+')}`;
const model = (tableProfiles: TableProfile[] = [profile('orders', 10), profile('customers', 1000)]) => ({ datasets: [purchases(), buyers()], tableProfiles, sources: SHOP_SOURCES });

describe('withQueryJoins (#1348)', () => {
  it('adds a candidate with the field names of the columns and how often SQL joins them', async () => {
    const [added, ...rest] = withQueryJoins([], await joinsOf(JOIN), model());

    expect(rest).toEqual([]);
    expect(added).toEqual({
      fromSchema: 'sales', fromTable: 'orders', fromColumns: ['buyer'], toSchema: 'sales', toTable: 'customers', toColumns: ['id'],
      source: 'query_join', confidence: 'medium', usage: { statements: 1, fingerprints: 1 },
    });
  });

  it('refers to the side that identifies a row, and else to the larger table', async () => {
    const joins = await joinsOf(JOIN);
    const key = (table: string, column: string) => profile(table, 5, [], { provenUniqueColumns: [column] });

    // The unique side wins over the row counts
    expect(withQueryJoins([], joins, model([key('orders', 'customer_id'), profile('customers', 1_000_000)])).map(ends)).toEqual(['customers.id -> orders.buyer']);
    // Neither unique: the larger table is referred to
    expect(withQueryJoins([], joins, model([profile('orders', 10), profile('customers', 1000)])).map(ends)).toEqual(['orders.buyer -> customers.id']);
    expect(withQueryJoins([], joins, model([profile('orders', 1000), profile('customers', 10)])).map(ends)).toEqual(['customers.id -> orders.buyer']);
  });

  it('only notes the use of a join that was found already, in either direction and order of columns', async () => {
    const found: RelationshipCandidate[] = [
      { fromSchema: 'sales', fromTable: 'customers', fromColumns: ['region', 'id'], toSchema: 'sales', toTable: 'orders', toColumns: ['status', 'buyer'], source: 'database_constraint', confidence: 'high' },
    ];
    const joins = await joinsOf(`${JOIN} AND c.region = o.status`);

    const out = withQueryJoins(found, joins, model());

    expect(out).toEqual([{ ...found[0], usage: { statements: 1, fingerprints: 1 } }]);
    // What was given stays as it was
    expect(found[0].usage).toBeUndefined();
  });

  it('takes the most used joins of one table only', async () => {
    const columns = Array.from({ length: MAX_QUERY_JOIN_CANDIDATES_PER_TABLE + 5 }, (_, i) => `c${i}`);
    const wide = shopDataset('wide', 'orders', columns);
    const looked = shopDataset('looked', 'customers', ['customer_id']);
    const joins = columns.map((c, i) => ({
      kind: 'join' as const,
      subject: { tables: [{ sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders', columns: [c] }, { sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'customers', columns: ['customer_id'] }] },
      subjectHash: c, expression: null, alias: null, filters: [], statements: 100 - i, fingerprints: 100 - i, sources: [],
    }));

    const out = withQueryJoins([], joins, { datasets: [wide, looked], sources: SHOP_SOURCES, tableProfiles: [profile('orders', 1), profile('customers', 2, ['customer_id'], { provenUniqueColumns: ['customer_id'] })] });

    expect(out.map((c) => c.fromColumns[0])).toEqual(columns.slice(0, MAX_QUERY_JOIN_CANDIDATES_PER_TABLE));
  });

  it('adds nothing for a table without a dataset, a column without a field, or two connections', async () => {
    const joins = await joinsOf(JOIN);
    expect(withQueryJoins([], joins, { ...model(), datasets: [purchases()] })).toEqual([]);
    expect(withQueryJoins([], joins, { ...model(), datasets: [shopDataset('purchases', 'orders', ['order_id']), buyers()] })).toEqual([]);
    const apart = joins.map((j) => ({ ...j, subject: { tables: [j.subject.tables[0], { ...j.subject.tables[1], sourceKey: 'crm' }] } }));
    expect(withQueryJoins([], apart, model())).toEqual([]);
  });
});

describe('the order and the name evidence of candidates (#1348)', () => {
  const candidate = (column: string, usage?: { statements: number; fingerprints: number }): RelationshipCandidate => ({
    fromSchema: 'sales', fromTable: 'orders', fromColumns: [column], toSchema: 'sales', toTable: 'customers', toColumns: ['id'], source: 'query_join', confidence: 'medium', ...(usage ? { usage } : {}),
  });

  it('numbers the most used joins first and keeps the order of the others', () => {
    const given = [candidate('number'), candidate('status', { statements: 9, fingerprints: 1 }), candidate('channel'), candidate('buyer', { statements: 2, fingerprints: 2 })];

    expect(numberCandidates(given, [purchases(), buyers()]).map((n) => `${n.id} ${n.candidate.fromColumns[0]}`)).toEqual(['c1 buyer', 'c2 status', 'c3 number', 'c4 channel']);
    expect(given.map((c) => c.fromColumns[0])).toEqual(['number', 'status', 'channel', 'buyer']);
  });

  it('gives a join found in SQL no name evidence, so the proof is as strict with it as without', () => {
    expect(hasNameEvidence({ origin: 'inferred', candidateSource: 'query_join', fromColumns: ['status'], toColumns: ['id'], toTable: 'customers' })).toBe(false);
  });
});

describe('discover_relationships with joins from SQL (#1348)', () => {
  const run = async (usage: Awaited<ReturnType<typeof usageOf>>, minFingerprints?: number, datasets = [purchases(), buyers()]) =>
    (
      await createDiscoverRelationshipsNode({} as never, () => undefined, { proveRelationships: true, minFingerprints })({
        datasets, tableProfiles: [profile('orders', 10), profile('customers', 1000)], sources: SHOP_SOURCES, foreignKeys: [], usage,
      } as never)
    ).relationshipCandidates as RelationshipCandidate[];
  const history = (n: number) => Array.from({ length: n }, (_, i) => statement(`SELECT ${['o.order_id', 'o.amount', 'o.status'][i]} FROM orders o JOIN customers c ON c.customer_id = o.status`));

  it('proposes nothing below the threshold, and the join from it on', async () => {
    const fromSql = async (usage: Awaited<ReturnType<typeof usageOf>>, min?: number) => (await run(usage, min)).filter((c) => c.source === 'query_join').map(ends);

    // The default is 3
    expect(await fromSql(await usageOf(...history(2)))).toEqual([]);
    expect(await fromSql(await usageOf(...history(3)))).toEqual(['orders.status -> customers.id']);
    expect(await fromSql(await usageOf(...history(2)), 2)).toEqual(['orders.status -> customers.id']);
  });

  it('keeps a candidate by types alone, onto no declared key, when SQL joins it', async () => {
    // `zone_id` names no table: a naming candidate of this kind is dropped without SQL
    const zones = () => {
      const target = buyers();
      (target.fields![0] as any).custom_extensions = [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: 'integer', is_primary_key: true } }) }];
      return [shopDataset('purchases', 'orders', ['number=order_id', 'zone_id=customer_id']), target];
    };
    const zone = async (usage: Awaited<ReturnType<typeof usageOf>>) => (await run(usage, 3, zones())).filter((c) => c.fromColumns[0] === 'zone_id');

    expect(await zone([])).toEqual([]);
    expect(await zone(await usageOf(inView(JOIN)))).toEqual([expect.objectContaining({ source: 'naming_pattern', typeOnly: true, usage: { statements: 1, fingerprints: 1 } })]);
  });
});
