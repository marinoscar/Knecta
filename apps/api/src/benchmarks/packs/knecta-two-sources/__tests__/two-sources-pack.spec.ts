/**
 * The two-source suite (#649): its data lives in two databases, its reference
 * SQL runs over both in DuckDB, and the figures equal those computed here
 * from the seed rows, without SQL.
 */
import { proveBetween } from '../../../../semantic-models/agent/relationships/cross-source/prove-between';
import { proposalFromFragment, fragmentAfterProof } from '../../../../semantic-models/elements/relationship-recheck';
import { statedSourceKey } from '../../../../semantic-models/sources/dataset-source';
import { buildSchemaDump } from '../../../control/schema-dump';
import { suiteSchemaTypes } from '../../../generated/suite-column-types';
import { runReferenceAcrossSources, type ReadSource } from '../../../grading/across-sources';
import { packParts, schemaStatements } from '../../../suites/pack-sources';
import { loadPack } from '../../../suites/suite-registry';
import { KNECTA_FIXTURE_PACK } from '../../knecta-fixture/pack';
import { KNECTA_TWO_SOURCES_PACK as PACK } from '../pack';
import { MODEL_SOURCES, openDatabases } from './two-databases';

type Row = Record<string, any>;
const round = (n: number) => Math.round(n * 100) / 100;

describe('the two-source suite', () => {
  let world: Awaited<ReturnType<typeof openDatabases>>;
  let read: ReadSource;
  let t: Record<string, Row[]>;
  beforeAll(async () => {
    world = await openDatabases();
    read = async (key, sql, cap) => (await world.executeQuery(`conn-${key}`, sql, cap)).data;
    t = Object.fromEntries(Object.values(world.data).map((d) => [d.name, d.rows.map((r) => Object.fromEntries(d.columns.map((c, i) => [c, r[i]])))]));
  });
  afterAll(() => world.close());

  const reference = (id: string, reader = read, cap = 10_000) =>
    runReferenceAcrossSources(world.suite.referenceSql[id], { sources: PACK.sources!.list, types: suiteSchemaTypes(PACK)! }, reader, cap);
  const rowsOf = async (id: string) => {
    const { result, error } = await reference(id);
    expect(error).toBeNull();
    return result!.rows.map((r) => r.map((v) => (typeof v === 'bigint' || typeof v === 'number' ? round(Number(v)) : v)));
  };
  const sorted = (rows: unknown[][]) => [...rows].sort((a, b) => String(a).localeCompare(String(b)));
  const customer = (code: string) => t.customers.find((c) => c.customer_code === code)!;
  const order = (id: number) => t.orders.find((o) => o.order_id === id)!;
  const sumBy = (rows: Row[], key: (r: Row) => string, value: (r: Row) => number) => {
    const out: Record<string, number> = {};
    for (const r of rows) out[key(r)] = round((out[key(r)] ?? 0) + value(r));
    return out;
  };

  it('splits the DDL and the tables by database; a usual pack stays as it is', () => {
    const [erp, support] = packParts(world.suite);
    expect(erp).toMatchObject({ key: 'erp', suffix: null, manifest: { schemaName: 'bench_erp', tableOrder: ['customers', 'products', 'orders', 'order_items'] } });
    expect(support).toMatchObject({ key: 'support', suffix: 'support', manifest: { schemaName: 'bench_support' } });
    expect(erp.schemaSql).not.toContain('bench_support');
    expect(support.schemaSql).not.toContain('bench_erp');
    const statements = (sql: string) => sql.split(';').filter((s) => s.trim()).length;
    expect(statements(erp.schemaSql) + statements(support.schemaSql)).toBe(statements(world.suite.schemaSql.replace(/--[^\n]*/g, '')));
    expect(schemaStatements('CREATE TABLE a.t (x INT); CREATE TABLE ab.t (x INT);', 'a')).toBe('CREATE TABLE a.t (x INT);\n');

    const fixture = loadPack(KNECTA_FIXTURE_PACK);
    expect(packParts(fixture)).toEqual([{ key: null, title: null, suffix: null, manifest: fixture.manifest, schemaSql: fixture.schemaSql }]);
  });

  it('the gold model names the connection of every dataset, and its schema dump is current', () => {
    const { datasets } = PACK.buildSemanticModel().semantic_model[0];
    for (const { key, schemaName, tables } of PACK.sources!.list) {
      const own = datasets.filter((d) => statedSourceKey(d) === key);
      expect(own.map((d) => d.source).sort()).toEqual(tables.map((name) => `${schemaName}.${name}`).sort());
    }
    expect(world.suite.schemaDump).toBe(buildSchemaDump(world.suite.schemaSql));
  });

  it('has at least 8 questions whose reference reads both connections; verified queries read one', () => {
    const both = (sql: string) => sql.includes('bench_erp.') && sql.includes('bench_support.');
    expect(Object.values(world.suite.referenceSql).filter(both).length).toBeGreaterThanOrEqual(8);
    expect(world.suite.verifiedQueries.filter((v) => both(v.sql))).toEqual([]);
  });

  it.each(Object.keys(loadPack(PACK).referenceSql))('%s: the reference runs over both databases and returns rows', async (id) => {
    expect((await rowsOf(id)).length).toBeGreaterThan(0);
  });

  it('figures equal those computed from the seed rows', async () => {
    const tickets = sumBy(t.tickets, (x) => customer(x.customer_ref).segment, () => 1);
    expect(sorted(await rowsOf('ts_x_tickets_by_segment'))).toEqual(sorted(Object.entries(tickets)));
    expect(sorted(await rowsOf('ts_x_hours_by_region'))).toEqual(
      sorted(Object.entries(sumBy(t.tickets, (x) => customer(x.customer_ref).region, (x) => Number(x.hours_spent)))),
    );
    // Fan-out: neither figure is multiplied by the rows of the other
    const net = sumBy(
      t.order_items.filter((i) => order(i.order_id).status !== 'Cancelled'),
      (i) => customer(order(i.order_id).customer_code).segment,
      (i) => Number(i.line_total),
    );
    expect(sorted(await rowsOf('ts_x_revenue_and_tickets_by_segment'))).toEqual(sorted(Object.keys(net).map((s) => [s, net[s], tickets[s]])));
    const withTicket = new Set(t.tickets.map((x) => x.customer_ref));
    expect(await rowsOf('ts_x_customers_without_tickets')).toEqual([[t.customers.filter((c) => !withTicket.has(c.customer_code)).length]]);
    const revenue = t.order_items.filter((i) => withTicket.has(order(i.order_id).customer_code)).reduce((n, i) => n + Number(i.line_total), 0);
    expect(await rowsOf('ts_x_revenue_of_ticket_customers')).toEqual([[round(revenue)]]);
    const in2024 = t.tickets.filter((x) => String(x.opened_on).startsWith('2024'));
    expect(sorted(await rowsOf('ts_x_tickets_2024_by_region'))).toEqual(sorted(Object.entries(sumBy(in2024, (x) => customer(x.customer_ref).region, () => 1))));
  });

  it('the ranked question has no tie at its limit', async () => {
    const byCustomer = Object.values(
      sumBy(t.order_items.filter((i) => order(i.order_id).status !== 'Cancelled'), (i) => order(i.order_id).customer_code, (i) => Number(i.line_total)),
    ).sort((a, b) => b - a);
    expect(new Set(byCustomer.slice(0, 6)).size).toBe(6);
    expect((await rowsOf('ts_x_top_customers_with_tickets')).map((r) => r[1])).toEqual(byCustomer.slice(0, 5));
  });

  it('a cut table or a failing connection is an error, never a partial reference', async () => {
    const cut: ReadSource = async (key, sql, cap) => ({ ...(await read(key, sql, cap)), truncated: sql.includes('bench_support.tickets') });
    expect(await reference('ts_x_tickets_by_segment', cut)).toEqual({ result: null, error: expect.stringContaining('bench_support.tickets has more than') });
    const down: ReadSource = async () => {
      throw new Error('connection refused');
    };
    expect(await reference('ts_x_tickets_by_segment', down)).toEqual({ result: null, error: 'connection refused' });
    expect((await reference('ts_x_team_by_segment', read, 2)).error).toContain('more than 2 rows');
  });

  it.each([...PACK.sources!.crossingRelationships])('the proof confirms %s and leaves the gold model as it is', async (name) => {
    const model = PACK.buildSemanticModel().semantic_model[0];
    const fragment = model.relationships!.find((r) => r.name === name) as any;
    const proof = await proveBetween(
      proposalFromFragment(name, 'imported', fragment, model.datasets),
      MODEL_SOURCES,
      { datasets: model.datasets, profiles: [], sampleKeys: 5000 },
      world.proofRunner,
    );
    expect([proof.checkStatus, proof.reasonCode ?? null, proof.cardinality]).toEqual(['passed', null, 'many_to_one']);
    // The factory comparison would see a change
    expect(fragmentAfterProof(fragment, proof)).toBeNull();
  });
});
