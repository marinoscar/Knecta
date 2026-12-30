/** Where each element of a run comes from (#1348): from what its call was given and the claims that match it, never from what a model says. Pure. */
import { inFile, inView, SHOP_SOURCES, buyers, purchases, usageOf } from '../../evidence/__tests__/usage-fixtures';
import { statement } from '../../evidence/__tests__/fixtures';
import type { ObservedUsage } from '../../evidence/observed-usage';
import type { TableProfile } from '../../agent/profile/table-profile';
import { callTableOf, givenCall, givenSections, isSameTable, type GivenCall, type GivenSection } from '../../context/given-context';
import type { GenerationElementRow } from '../generation-elements';
import { MAX_PROVENANCE_ENTRIES, ProvenanceState, withProvenance } from '../provenance';

const ORDERS = { sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders' };
const CUSTOMERS = { ...ORDERS, table: 'customers' };

const profile = (table: string, columns: Array<Record<string, unknown>>, more: Record<string, unknown> = {}) =>
  ({
    table: `sales.${table}`, schema: 'sales', name: table, comment: null, sampledRows: 100, declaredUniqueKeys: [],
    columns: columns.map((c) => ({ comment: null, status: 'profiled', ...c })), ...more,
  }) as unknown as TableProfile;

const PROFILES = [
  profile('orders', [{ name: 'order_id' }, { name: 'customer_id' }, { name: 'status', comment: 'where the order is' }, { name: 'channel', status: 'inconclusive' }, { name: 'amount' }, { name: 'order_date' }]),
  profile('customers', [{ name: 'customer_id' }, { name: 'region' }, { name: 'email' }], { comment: 'who buys', sampledRows: null }),
];

/** A section of a part, as `givenSections` gives it, with what it names. */
const section = (partId: string, targets: GivenSection['targets'], more: Partial<GivenSection> = {}): GivenSection => ({ kind: 'note', partId, targets, ...more });
const names = (at: typeof ORDERS, column?: string) => ({ sourceKey: at.sourceKey, schema: at.schema, table: at.table, ...(column ? { column } : {}) });
const call = (step: GivenCall['step'], tables: GivenCall['tables'], sections: GivenSection[]): GivenCall => ({ step, tables, sections });

const relationship = { name: 'purchases_to_buyers', from: 'purchases', to: 'buyers', from_columns: ['buyer'], to_columns: ['id'] };
const metric = (name: string, expression: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
const computed = { name: 'net', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'amount * 0.9' }] } };

const document = () => ({
  semantic_model: [
    {
      name: 'shop',
      datasets: [{ ...purchases(), fields: [...purchases().fields!, computed] }, buyers()],
      relationships: [relationship],
      metrics: [metric('revenue', 'SUM(purchases.total)')],
    },
  ],
});

const row = (kind: GenerationElementRow['kind'], key: string, more: Partial<GenerationElementRow> = {}): GenerationElementRow => ({ kind, key, origin: 'generated', evidence: {}, ...more });

const state = (more: Partial<ProvenanceState> = {}): ProvenanceState => ({ usage: [], calls: [], sources: SHOP_SOURCES, tableProfiles: PROFILES, ...more });

const provenance = (rows: GenerationElementRow[], s: ProvenanceState, doc: unknown = document()) =>
  Object.fromEntries(withProvenance(rows, doc, s).map((r) => [r.key, r.provenance]));

describe('withProvenance: datasets and fields (#1348)', () => {
  const rows = [row('dataset', 'purchases'), row('dataset', 'buyers'), row('field', 'purchases.status'), row('field', 'purchases.channel'), row('field', 'purchases.total'), row('field', 'purchases.net'), row('field', 'buyers.region')];

  it('says what the catalog comments and the profile read, per table and column', () => {
    expect(provenance(rows, state())).toEqual({
      purchases: [{ kind: 'profile' }],
      buyers: [{ kind: 'catalog' }],
      'purchases.status': [{ kind: 'catalog' }, { kind: 'profile' }],
      // Not profiled: nothing is known
      'purchases.channel': [],
      'purchases.total': [{ kind: 'profile' }],
      // A computed field reads no column
      'purchases.net': [],
      'buyers.region': [{ kind: 'profile' }],
    });
  });

  it('names the sections that the describe call of the table was given and that name the table, or the column', () => {
    const ofTable = section('p1', [names(ORDERS)], { sectionId: 's1', kind: 'document', pageFrom: 3, pageTo: 4 });
    const ofColumn = section('p2', [names(ORDERS), names(ORDERS, 'STATUS')]);
    const ofOther = section('p3', [names(CUSTOMERS)]);
    const calls = [
      call('describe_datasets', [ORDERS], [ofTable, ofColumn, ofOther]),
      // Given to the call of another table: not a source of this one, even if it names it
      call('describe_datasets', [CUSTOMERS], [section('p4', [names(ORDERS), names(CUSTOMERS)])]),
      // Given to a call of another step
      call('propose_metrics', [ORDERS], [section('p5', [names(ORDERS)])]),
    ];

    const out = provenance(rows, state({ calls }));

    expect(out.purchases).toEqual([{ kind: 'document', partId: 'p1', sectionId: 's1', pageFrom: 3, pageTo: 4 }, { kind: 'note', partId: 'p2' }, { kind: 'profile' }]);
    expect(out['purchases.status']).toEqual([{ kind: 'note', partId: 'p2' }, { kind: 'catalog' }, { kind: 'profile' }]);
    expect(out['purchases.total']).toEqual([{ kind: 'profile' }]);
    expect(out.buyers).toEqual([{ kind: 'note', partId: 'p4' }, { kind: 'catalog' }]);
  });

  it('gives views by name alone, and SQL files and query history with the highest counts of their claims about the element', async () => {
    const usage = await usageOf(
      inView('SELECT status, count(*) FROM orders WHERE status = \'paid\' GROUP BY status'),
      inFile("SELECT order_id FROM orders WHERE status = 'paid'"),
      inFile('SELECT status FROM orders GROUP BY status'),
      inFile('SELECT order_id FROM orders GROUP BY status'),
      statement("SELECT order_id FROM orders WHERE status = 'void'", { at: new Date('2026-01-05T10:00:00Z') }),
      statement('SELECT order_id FROM orders', { at: new Date('2026-02-01T10:00:00Z') }),
    );

    const out = provenance(rows, state({ usage }));

    expect(out['purchases.status']).toHaveLength(5);
    expect(out['purchases.status']).toEqual(
      expect.arrayContaining([
        // Grouped by in two statements of the file, filtered in one: a statement can hold both, so two
        { kind: 'sql_file', partId: 'part-sql', statements: 2, fingerprints: 2 },
        { kind: 'query_history', statements: 1, fingerprints: 1, lastSeen: '2026-01-05T10:00:00.000Z' },
        { kind: 'view', viewName: 'sales.v_orders' },
        { kind: 'catalog' },
        { kind: 'profile' },
      ]),
    );
    expect(out.purchases).toEqual(
      expect.arrayContaining([
        { kind: 'sql_file', partId: 'part-sql', statements: 3, fingerprints: 3 },
        { kind: 'query_history', statements: 2, fingerprints: 2, lastSeen: '2026-02-01T10:00:00.000Z' },
        { kind: 'view', viewName: 'sales.v_orders' },
      ]),
    );
    expect(out['purchases.total']).toEqual([{ kind: 'profile' }]);
    expect(JSON.stringify(out)).not.toMatch(/paid|void|SELECT/i);
  });

  it('leaves out a SQL file without counts when the same file has them, and keeps ten entries at most', async () => {
    const usage = await usageOf(inFile('SELECT order_id FROM orders'));
    const file = section('part-sql', [names(ORDERS)], { kind: 'sql_file' });
    const many = Array.from({ length: 15 }, (_, i) => section(`n${i}`, [names(ORDERS)]));

    const counted = provenance([rows[0]], state({ usage, calls: [call('describe_datasets', [ORDERS], [file, section('n', [names(ORDERS)]), section('n', [names(ORDERS)])])] }));
    expect(counted.purchases).toEqual([{ kind: 'note', partId: 'n' }, { kind: 'sql_file', partId: 'part-sql', statements: 1, fingerprints: 1 }, { kind: 'profile' }]);
    expect(provenance([rows[0]], state({ calls: [call('describe_datasets', [ORDERS], [file])] })).purchases).toEqual([{ kind: 'sql_file', partId: 'part-sql' }, { kind: 'profile' }]);

    const capped = provenance([rows[0]], state({ calls: [call('describe_datasets', [ORDERS], many)] })).purchases!;
    expect(capped).toHaveLength(MAX_PROVENANCE_ENTRIES);
    expect(capped[0]).toEqual({ kind: 'note', partId: 'n0' });
  });
});

describe('withProvenance: relationships and metrics (#1348)', () => {
  const join = () => usageOf(inView('SELECT 1 FROM customers c JOIN orders o ON c.customer_id = o.customer_id', 'sales.v_join'));
  const both = section('p1', [names(ORDERS), names(CUSTOMERS)]);
  const rows = [row('relationship', relationship.name), row('metric', 'revenue', { evidence: { datasetsUsed: ['purchases'] } })];

  it('names for a relationship its declared key, the claims of its columns and the sections that name both tables', async () => {
    const usage = await join();
    const calls = [call('generate_relationships', [ORDERS, CUSTOMERS], [both, section('p2', [names(ORDERS)])]), call('describe_datasets', [ORDERS], [section('p3', [names(ORDERS), names(CUSTOMERS)])])];

    expect(provenance([rows[0]], state({ usage, calls }))[relationship.name]).toEqual([{ kind: 'view', viewName: 'sales.v_join' }, { kind: 'note', partId: 'p1' }]);
    expect(provenance([row('relationship', relationship.name, { origin: 'declared' })], state())[relationship.name]).toEqual([{ kind: 'catalog' }]);
    expect(provenance([row('relationship', relationship.name, { evidence: { candidateSource: 'proven_unique_column' } })], state())[relationship.name]).toEqual([{ kind: 'profile' }]);
    // A call of the step between connections counts as the other one does
    expect(provenance([rows[0]], state({ calls: [call('cross_source_relationships', [ORDERS, CUSTOMERS], [both])] }))[relationship.name]).toEqual([{ kind: 'note', partId: 'p1' }]);
    // A join of other columns is not its source
    const other = await usageOf(inView('SELECT 1 FROM customers c JOIN orders o ON c.customer_id = o.order_id'));
    expect(provenance([rows[0]], state({ usage: other }))[relationship.name]).toEqual([]);
  });

  it('names for a metric the matching formula and the sections about its datasets given to its call', async () => {
    const usage = await usageOf(inView('SELECT sum(amount) AS net FROM orders', 'sales.v_revenue'), inView('SELECT sum(order_id) AS n FROM orders', 'sales.v_other'));
    const calls = [
      call('propose_metrics', [ORDERS, CUSTOMERS], [section('p1', [names(ORDERS)]), section('p2', [names(CUSTOMERS)])]),
      call('generate_relationships', [ORDERS], [section('p3', [names(ORDERS)])]),
    ];

    expect(provenance([rows[1]], state({ usage, calls })).revenue).toEqual([{ kind: 'view', viewName: 'sales.v_revenue' }, { kind: 'note', partId: 'p1' }]);
  });

  it('reads a rejected element from its proposal, and leaves a row without a fragment alone', async () => {
    const usage = await join();
    const rejected = row('relationship', 'gone', { inModel: false, proposal: { kind: 'relationship', fragment: relationship } as never });

    expect(provenance([rejected], state({ usage })).gone).toEqual([{ kind: 'view', viewName: 'sales.v_join' }]);
    const [unknown] = withProvenance([row('relationship', 'nothing')], document(), state({ usage }));
    expect(unknown).not.toHaveProperty('provenance');
  });

  it('takes nothing from what the model wrote', () => {
    const doc = document();
    (doc.semantic_model[0].datasets[0] as any).description = 'From handbook.pdf page 3 and the view sales.v_secret';
    (doc.semantic_model[0].datasets[0] as any).provenance = [{ kind: 'document', partId: 'made-up' }];

    expect(provenance([row('dataset', 'purchases', { evidence: { provenance: ['made-up'] } })], state(), doc).purchases).toEqual([{ kind: 'profile' }]);
  });
});

describe('what a call was given of the context (#1348)', () => {
  const tables = [{ ...ORDERS, columns: ['status'] }, { ...CUSTOMERS, columns: ['region'] }];

  it('gives every part with the tables it names, also a note that names all of them, and no text', async () => {
    const given = await givenSections(
      [
        { id: 'a', kind: 'text', title: 'Note', text: 'sales.orders and sales.customers are what the shop keeps.', fileName: null },
        { id: 'b', kind: 'sql', title: 'x.sql', text: 'SELECT 1;', fileName: null },
      ],
      tables,
    );

    expect(given.map((g) => [g.kind, g.partId, g.targets.map((t) => t.table)])).toEqual([['note', 'a', ['orders', 'customers']], ['sql_file', 'b', []]]);
    expect(JSON.stringify(given)).not.toContain('what the shop keeps');
    expect(await givenSections([], tables)).toEqual([]);
  });

  it('records a call that read the whole context with all parts, and one of a large context with the notes and the sections in its prompt', () => {
    const note = section('note', []);
    const file = section('file', [], { kind: 'document' });
    const [general, sent, heldBack] = ['general', 'sent', 'held-back'].map((sectionId) => section('file', [names(ORDERS)], { kind: 'document', sectionId, pageFrom: 2, pageTo: 3 }));
    const state = { contextGiven: [note, file, general, sent, heldBack] };

    for (const whole of ['the notes', null, { prefix: 'notes and files', targeted: '' }]) {
      expect(givenCall(state, 'propose_metrics', [ORDERS], whole)).toEqual({ step: 'propose_metrics', tables: [ORDERS], sections: [note, file] });
    }
    expect(givenCall(state, 'propose_metrics', [ORDERS], { prefix: 'p', targeted: 't', sections: ['sent', 'general'] }).sections).toEqual([note, sent, general]);
    // Nothing was found about the tables of the call, and nothing is general
    expect(givenCall(state, 'propose_metrics', [ORDERS], { prefix: 'p', targeted: '', sections: [] }).sections).toEqual([note]);
    expect(givenCall({}, 'propose_metrics', [], null).sections).toEqual([]);
  });

  it('matches tables of one source and database only', () => {
    expect(callTableOf(purchases(), SHOP_SOURCES)).toEqual(ORDERS);
    const query = callTableOf({ name: 'open_orders', source: 'SELECT 1', custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query' } }) }] } as never, SHOP_SOURCES);
    expect(query).toMatchObject({ table: 'open_orders' });

    expect(isSameTable({ sourceKey: null, schema: 'SALES', table: 'Orders' }, ORDERS)).toBe(true);
    expect(isSameTable({ ...ORDERS, sourceKey: 'crm' }, ORDERS)).toBe(false);
    expect(isSameTable({ ...ORDERS, database: 'other' }, ORDERS)).toBe(false);
    expect(isSameTable({ ...ORDERS, schema: 'hr' }, ORDERS)).toBe(false);
  });
});

it('keeps an entry of each source when several claims of one element share it', () => {
  const claim = (sourceRef: string, statements: number): ObservedUsage => ({
    kind: 'table_use', subject: { tables: [{ ...ORDERS, columns: [] }] }, subjectHash: sourceRef, expression: null, alias: null, filters: [],
    statements, fingerprints: 1, sources: [{ sourceKind: 'view', sourceRef, statements, fingerprints: 1, lastSeen: null }],
  });

  expect(provenance([row('dataset', 'purchases')], state({ usage: [claim('sales.a', 3), claim('sales.a', 1)] })).purchases).toEqual([{ kind: 'view', viewName: 'sales.a' }, { kind: 'profile' }]);
});
