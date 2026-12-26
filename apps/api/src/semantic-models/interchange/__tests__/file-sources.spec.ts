import { placeSources, planSources, suggestedNameOf, type SourceChoices } from '../file-sources';
import { checkImportQueries } from '../import-queries';
import { statedSourceKey, statedSourceKeys } from '../../sources/dataset-source';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-22222222222a';
const CONNECTIONS = new Map([
  [A, { name: 'Ventas México', dbType: 'postgresql' }],
  [B, { name: 'Soporte', dbType: 'postgresql' }],
]);

const extension = (values: object) => ({ custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }] });
const table = (name: string, source: string, key?: string) => ({ name, source, ...(key ? extension({ source_key: key }) : {}) });
const query = (name: string, sql: string, keys?: string[]) => ({
  name,
  source: sql,
  primary_key: ['id'],
  ...extension({ source_kind: 'query', ...(keys ? { source_keys: keys } : {}) }),
});
const doc = (...datasets: object[]): any => ({ version: '0.1.1', semantic_model: [{ name: ' shop ', datasets }] });
const place = (document: any, choices: SourceChoices) => {
  const plan = planSources(document, choices);
  expect(plan.unmapped).toEqual([]);
  return placeSources(document, plan, CONNECTIONS);
};
const sourcesOf = (document: any) => document.semantic_model[0].datasets.map((d: any) => d.source);

describe('planSources', () => {
  it('lists every name without a connection, in document order, and never the text of a query', () => {
    const plan = planSources(
      doc(
        table('orders', 'shop.public.orders'),
        table('lines', 'SHOP.public.lines'),
        table('tickets', 'desk.public.tickets', 'support'),
        table('agents', 'crew.public.agents', 'support'),
        query('open', 'SELECT id FROM public.secret', ['support', 'extra']),
        table('loose', 'public.loose'),
        query('nowhere', 'SELECT id FROM public.secret'),
      ),
      {},
    );
    expect(plan.names).toEqual([
      { name: 'shop', databases: ['shop'], datasets: ['orders', 'lines'] },
      { name: 'support', databases: ['desk', 'crew'], datasets: ['tickets', 'agents', 'open'] },
      { name: 'extra', databases: [], datasets: ['open'] },
    ]);
    expect(plan.unnamed).toEqual(['loose', 'nowhere']);
    expect(plan.unmapped.map((u) => u.dataset)).toEqual(['orders', 'lines', 'tickets', 'agents', 'open', 'loose', 'nowhere']);
    expect(plan.unmapped[2]).toEqual({ dataset: 'tickets', source: 'desk.public.tickets' });
    expect(plan.unmapped[4].source).toBe('');
    expect(JSON.stringify(plan)).not.toContain('secret');
  });

  it('a mapped name is not listed again; a key goes first, then the database', () => {
    const document = doc(table('orders', 'shop.public.orders', 'main'), table('tickets', 'desk.public.tickets'));
    const byKey = planSources(document, { sourceMap: { MAIN: { connectionId: A, database: 'shop' }, shop: { connectionId: B, database: 'shop' } } });
    expect(byKey.names).toEqual([{ name: 'desk', databases: ['desk'], datasets: ['tickets'] }]);
    expect(byKey.targets).toEqual([{ connectionId: A, database: 'shop' }]);
    const byDatabase = planSources(document, { sourceMap: { shop: { connectionId: B, database: 'shop' } } });
    expect(byDatabase.targets).toEqual([{ connectionId: B, database: 'shop' }]);
    expect(byDatabase.names.map((n) => n.name)).toEqual(['desk']);
  });

  it('a dataset that names nothing goes to the default, or to the only source once every name is mapped', () => {
    const document = doc(table('orders', 'shop.public.orders'), table('tickets', 'desk.public.tickets'), table('loose', 'public.loose'));
    const shop = { connectionId: A, database: 'shop' };
    const desk = { connectionId: B, database: 'desk' };
    expect(planSources(document, { sourceMap: { shop } }).unnamed).toEqual(['loose']);
    expect(planSources(document, { sourceMap: { shop, desk } }).unmapped).toEqual([{ dataset: 'loose', source: 'public.loose' }]);
    expect(planSources(document, { sourceMap: { shop, desk }, defaultSource: desk }).datasets).toEqual([[0], [1], [1]]);
    // A name the document does not use is ignored, also when the only source is looked for
    const one = doc(table('orders', 'shop.public.orders'), table('loose', 'public.loose'));
    expect(planSources(one, { sourceMap: { shop, other: desk } })).toMatchObject({ targets: [shop], datasets: [[0], [0]], unmapped: [] });
    expect(planSources(doc(table('loose', 'public.loose')), { sourceMap: { other: desk } }).unnamed).toEqual(['loose']);
  });

  it('the default does not take a dataset that names a source', () => {
    const plan = planSources(doc(table('orders', 'shop.public.orders')), { defaultSource: { connectionId: A, database: 'shop' } });
    expect(plan.names).toHaveLength(1);
    expect(plan.unnamed).toEqual([]);
  });

  it('one name over several databases cannot become one database', () => {
    const document = doc(table('tickets', 'desk.public.tickets', 'support'), table('agents', 'crew.public.agents', 'support'));
    const at = (database: string | null) => planSources(document, { sourceMap: { support: { connectionId: B, database } } }).severalDatabases;
    expect(at('desk')).toEqual([{ name: 'support', databases: ['desk', 'crew'] }]);
    expect(at(null)).toEqual([]);
  });
});

describe('placeSources', () => {
  it('equal targets are one source, a connection id in capitals too, and the sources come in document order', () => {
    const { sources, mapping, databasesChanged, document } = place(
      doc(table('tickets', 'desk.public.tickets'), table('orders', 'shop.public.orders'), table('lines', 'old.public.lines'), table('more', 'OLD.public.more')),
      {
        sourceMap: {
          shop: { connectionId: B.toUpperCase(), database: 'shop' },
          old: { connectionId: B, database: 'shop' },
          desk: { connectionId: A, database: null },
        },
      },
    );
    expect(sources).toEqual([
      { key: 'ventas-mexico', connectionId: A, connectionName: 'Ventas México', dbType: 'postgresql', databaseName: null },
      { key: 'soporte', connectionId: B, connectionName: 'Soporte', dbType: 'postgresql', databaseName: 'shop' },
    ]);
    expect(mapping.map((m) => m.sourceKey)).toEqual(['ventas-mexico', 'soporte', 'soporte', 'soporte']);
    expect(databasesChanged).toEqual([{ from: 'old', to: 'shop', datasets: 2 }]);
    expect(sourcesOf(document)).toEqual(['desk.public.tickets', 'shop.public.orders', 'shop.public.lines', 'shop.public.more']);
    expect(document.semantic_model[0].datasets.map(statedSourceKey)).toEqual(['ventas-mexico', 'soporte', 'soporte', 'soporte']);
  });

  it('keeps the keys of the document, and a made key takes none of them', () => {
    const { sources, document } = place(
      doc(table('tickets', 'desk.public.tickets'), table('orders', 'shop.public.orders', 'soporte'), table('users', 'hr.public.users', 'No Slug')),
      {
        sourceMap: {
          desk: { connectionId: B, database: 'desk' },
          soporte: { connectionId: A, database: 'shop' },
          'no slug': { connectionId: A, database: 'hr' },
        },
      },
    );
    expect(sources.map((s) => s.key)).toEqual(['soporte-desk', 'soporte', 'ventas-mexico']);
    expect(document.semantic_model[0].datasets.map(statedSourceKey)).toEqual(['soporte-desk', 'soporte', 'ventas-mexico']);
  });

  it('a file over one source comes back as it was, whether it states the key or not', () => {
    const plain = doc(table('orders', 'shop.public.orders'), table('loose', 'public.loose'));
    expect(place(plain, { sourceMap: { shop: { connectionId: A, database: 'Shop' } } }).document).toEqual(plain);
    const keyed = doc(table('orders', 'shop.public.orders', 'main'), query('open', 'SELECT id FROM public.orders', ['main']));
    const placed = place(keyed, { sourceMap: { main: { connectionId: A, database: 'shop' } } });
    expect(placed.document).toEqual(keyed);
    expect(placed.databasesChanged).toEqual([]);
  });

  it('a query is never rewritten; it names the sources of the model', () => {
    const sql = 'SELECT o.id FROM old.public.orders o';
    const { document, databasesChanged } = place(doc(query('open', sql, ['Main', 'extra']), query('own', sql)), {
      sourceMap: { main: { connectionId: A, database: 'shop' }, extra: { connectionId: B, database: 'desk' } },
      defaultSource: { connectionId: B, database: 'desk' },
    });
    const [open, own] = document.semantic_model[0].datasets;
    expect([open.source, own.source]).toEqual([sql, sql]);
    expect(statedSourceKeys(open)).toEqual(['ventas-mexico', 'extra']);
    expect(statedSourceKeys(own)).toEqual(['extra']);
    expect(databasesChanged).toEqual([]);
  });

  it('quotes a table name with a space, and leaves a statement to be refused', () => {
    const { document, sources } = place(
      doc(table('details', 'old.dbo.Order Details'), table('quoted', '"old"."my.schema".t'), table('bad', 'DELETE FROM old.public.orders')),
      {
        sourceMap: { old: { connectionId: A, database: 'shop' }, 'delete from old': { connectionId: A, database: 'shop' } },
      },
    );
    expect(sourcesOf(document)).toEqual(['shop.dbo."Order Details"', 'shop."my.schema".t', 'DELETE FROM old.public.orders']);
    const { problems } = checkImportQueries(document, { sources, enabled: true, maxQueryLength: 1000 });
    expect(problems.map((p) => [p.element?.key, p.code])).toEqual([['bad', 'QUERY_NOT_READ_ONLY']]);
  });
});

describe('suggestedNameOf', () => {
  it('is the name inside the document, or null', () => {
    expect(suggestedNameOf(doc())).toBe('shop');
    expect(suggestedNameOf({ semantic_model: [{ name: ' ' }] })).toBeNull();
    expect(suggestedNameOf(null)).toBeNull();
  });
});
