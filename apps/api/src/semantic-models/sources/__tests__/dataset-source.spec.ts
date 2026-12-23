/** #639: the one parser of a dataset `source` (design record, section 7). */
import {
  SourceRef,
  TableKeys,
  byDataset,
  databaseOfSource,
  datasetKey,
  datasetNameFor,
  datasetsNotRead,
  formatDatasetSource,
  parseDatasetSource,
  sameSourceText,
  sameTable,
  setSourceKey,
  sourceCovering,
  sourceNames,
  sourceOfDataset,
  sourceParts,
  statedSourceKey,
  tableKey,
} from '../dataset-source';

const knecta = (sourceKey: string) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: sourceKey } }) }];
const ds = (name: string, source: unknown, sourceKey?: string) => ({
  name,
  source,
  ...(sourceKey ? { custom_extensions: knecta(sourceKey) } : {}),
});
const ref = (key: string, databaseName: string | null): SourceRef => ({ key, connectionId: `conn-${key}`, databaseName });
const VENTAS = ref('ventas', 'erp');
const OPS = ref('ops', 'ops');

describe('reading `source`', () => {
  it.each([
    ['shop.public.orders', ['shop', 'public', 'orders']],
    ['public.orders', ['public', 'orders']],
    ['orders', ['orders']],
    [' shop . public . orders ', ['shop', 'public', 'orders']],
    ['shop.public."order.items"', ['shop', 'public', 'order.items']],
    ['"my.db".Sales.Order Lines', ['my.db', 'Sales', 'Order Lines']],
    ['shop.public."say""hi"', ['shop', 'public', 'say"hi']],
    ['`shop`.`public`.`a``b`', ['shop', 'public', 'a`b']],
    ['[shop].[dbo].[a]]b]', ['shop', 'dbo', 'a]b']],
    ['[sh.op].`pu.blic`."t.t"', ['sh.op', 'pu.blic', 't.t']],
    // A quote inside a bare part is literal
    ['shop.public.say"hi', ['shop', 'public', 'say"hi']],
    ['shop.public.a[0]', ['shop', 'public', 'a[0]']],
    ['shop."  padded  ".t', ['shop', '  padded  ', 't']],
  ])('%s', (text, names) => {
    expect(sourceNames(text)).toEqual(names);
  });

  it('says which parts were quoted', () => {
    expect(sourceParts('shop."public".[t]')).toEqual([
      { name: 'shop', quoted: false },
      { name: 'public', quoted: true },
      { name: 't', quoted: true },
    ]);
  });

  it.each([
    ['an empty part', 'shop..orders'],
    ['a trailing dot', 'shop.public.'],
    ['a leading dot', '.public.orders'],
    ['an empty quoted part', 'shop."".orders'],
    ['an unclosed double quote', 'shop.public."orders'],
    ['an unclosed backtick', 'shop.`public.orders'],
    ['an unclosed bracket', 'shop.[public.orders'],
    ['text after a closed quote', 'shop."public"x.orders'],
    ['a select', 'SELECT * FROM shop.public.orders'],
    ['a CTE', 'with x as (select 1) select * from x'],
    ['a subquery', '(select 1) t'],
    ['nothing', '   '],
    ['four bare parts and no database to go by', 'a.b.c.d'],
    ['four parts, one quoted', 'a."b".c.d'],
  ])('%s names no table', (_case, text) => {
    expect(sourceNames(text, ['other'])).toBeNull();
    expect(parseDatasetSource(ds('x', text))).toBeNull();
  });

  it.each([undefined, null, 5, {}])('a source that is not text (%p) names no table', (source) => {
    expect(sourceNames(source)).toBeNull();
    expect(parseDatasetSource({ source })).toBeNull();
  });

  it('one part names no table of a dataset', () => {
    expect(parseDatasetSource(ds('x', 'orders'))).toBeNull();
  });

  describe('old unquoted names with dots', () => {
    it('are read by the database they start with', () => {
      expect(sourceNames('erp.public.order.items', ['erp'])).toEqual(['erp', 'public', 'order.items']);
      expect(sourceNames('ERP.public.order.items', ['erp'])).toEqual(['ERP', 'public', 'order.items']);
      expect(sourceNames('my.db.public.orders', ['my.db'])).toEqual(['my.db', 'public', 'orders']);
    });

    it('take the longest database first', () => {
      expect(sourceNames('db.x.public.a.b', ['db', null, 'db.x'])).toEqual(['db.x', 'public', 'a.b']);
      expect(sourceNames('db.x.public.a.b', ['db'])).toEqual(['db', 'x', 'public.a.b']);
    });

    it('name no table when no schema and table are left after the database', () => {
      expect(sourceNames('a.b.c.d', ['a.b.c'])).toBeNull();
    });

    it('give the source of a dataset its schema and table', () => {
      expect(parseDatasetSource(ds('x', 'erp.public.order.items'), [VENTAS])).toEqual({
        sourceKey: 'ventas',
        connectionId: 'conn-ventas',
        database: 'erp',
        schema: 'public',
        table: 'order.items',
      });
    });
  });
});

describe('formatDatasetSource', () => {
  it.each([
    [{ database: 'shop', schema: 'public', table: 'orders' }, 'shop.public.orders'],
    [{ database: 'shop', schema: 'public', table: 'order.items' }, 'shop.public."order.items"'],
    [{ database: 'my.db', schema: 'Sales', table: 'Order Lines' }, '"my.db".Sales.Order Lines'],
    [{ database: 'shop', schema: 'public', table: 'say"hi' }, 'shop.public."say""hi"'],
    [{ database: null, schema: 'public', table: 'orders' }, 'public.orders'],
    [{ schema: 'public', table: '`t' }, 'public."`t"'],
    [{ schema: 'public', table: '[t' }, 'public."[t"'],
    [{ schema: ' s', table: 't ' }, '" s"."t "'],
  ])('%j is %s', (table, text) => {
    expect(formatDatasetSource(table)).toBe(text);
  });

  const NAMES = ['plain', 'Mixed Case', 'a.b', 'a..b', '.a', 'a.', 'say"hi', '""', '"q"', 'a`b', '`a`', '[a]', 'a]b', ' lead', 'trail ', 'é ñ', "o'brien", '(x)', 'select x'];

  it.each(NAMES)('round trip of %j as a table', (name) => {
    const text = formatDatasetSource({ database: 'db', schema: 'public', table: name });
    expect(sourceNames(text)).toEqual(['db', 'public', name]);
  });

  it.each(NAMES)('round trip of %j as a schema', (name) => {
    const text = formatDatasetSource({ database: 'db', schema: name, table: 't' });
    expect(sourceNames(text)).toEqual(['db', name, 't']);
  });

  it.each(['plain', 'a.b', 'say"hi', ' lead', 'My Database'])('round trip of %j as a database', (name) => {
    const text = formatDatasetSource({ database: name, schema: 'public', table: 't' });
    expect(sourceNames(text)).toEqual([name, 'public', 't']);
  });

  // The first name of a source may look like the start of a query
  it.each(['Select Sales', 'with data', '(old)'])('round trip of a database called %j', (name) => {
    const text = formatDatasetSource({ database: name, schema: 'public', table: 't' });
    expect(sourceNames(text)).toEqual([name, 'public', 't']);
  });
});

describe('the source of a dataset', () => {
  it('is the only one, whatever the dataset says', () => {
    expect(sourceOfDataset(ds('a', 'elsewhere.public.t', 'nope'), [VENTAS])).toBe(VENTAS);
    expect(sourceOfDataset(ds('a', 'junk'), [VENTAS])).toBe(VENTAS);
    expect(sourceOfDataset(ds('a', 'erp.public.t'), [])).toBeNull();
  });

  it('with several, is the one the source key names, over the database', () => {
    expect(sourceOfDataset(ds('a', 'erp.public.t', 'ops'), [VENTAS, OPS])).toBe(OPS);
  });

  it('with a key no source has, is unknown: never guessed from the database', () => {
    expect(sourceOfDataset(ds('a', 'erp.public.t', 'gone'), [VENTAS, OPS])).toBeNull();
  });

  it('without a key, is the one that has the database of `source`, letter case aside', () => {
    expect(sourceOfDataset(ds('a', 'OPS.public.t'), [VENTAS, OPS])).toBe(OPS);
  });

  it('is unknown when no source, or more than one, covers the database', () => {
    expect(sourceOfDataset(ds('a', 'crm.public.t'), [VENTAS, OPS])).toBeNull();
    expect(sourceOfDataset(ds('a', 'erp.public.t'), [VENTAS, ref('copy', 'ERP')])).toBeNull();
    expect(sourceOfDataset(ds('a', 'crm.public.t'), [ref('a', null), ref('b', null)])).toBeNull();
    expect(sourceOfDataset(ds('a', 'public.t'), [VENTAS, OPS])).toBeNull();
    expect(sourceOfDataset(ds('a', 'junk'), [VENTAS, OPS])).toBeNull();
  });

  it('prefers the source with exactly that database over one that covers every database', () => {
    const any = ref('lake', null);
    expect(sourceCovering('erp', [any, VENTAS])).toBe(VENTAS);
    expect(sourceCovering('crm', [any, VENTAS])).toBe(any);
    expect(sourceCovering(null, [any])).toBeNull();
  });

  it('parseDatasetSource takes the database of the source when `source` has none', () => {
    expect(parseDatasetSource(ds('a', 'public.t', 'ops'), [VENTAS, OPS])).toEqual({
      sourceKey: 'ops',
      connectionId: 'conn-ops',
      database: 'ops',
      schema: 'public',
      table: 't',
    });
  });

  it('parseDatasetSource without sources knows only what the document says', () => {
    expect(parseDatasetSource(ds('a', 'x.public.t', 'ops'))).toEqual({
      sourceKey: 'ops',
      connectionId: null,
      database: 'x',
      schema: 'public',
      table: 't',
    });
    expect(parseDatasetSource(ds('a', 'public.t'))).toMatchObject({ sourceKey: null, database: null });
  });

  it('an unknown source gives a table with no source and no connection', () => {
    expect(parseDatasetSource(ds('a', 'crm.public.t'), [VENTAS, OPS])).toEqual({
      sourceKey: null,
      connectionId: null,
      database: 'crm',
      schema: 'public',
      table: 't',
    });
  });

  it('databaseOfSource is the database a three part source names', () => {
    expect(databaseOfSource('erp.public.t')).toBe('erp');
    expect(databaseOfSource('public.t')).toBeNull();
    expect(databaseOfSource('junk..x')).toBeNull();
  });
});

describe('the source key value', () => {
  it('is written in the Knecta extension, vendor COMMON, and removed again', () => {
    const dataset: Record<string, unknown> = { name: 'a', source: 'x.y.z', ai_context: { synonyms: ['s'] } };
    setSourceKey(dataset, 'ops');
    expect(statedSourceKey(dataset)).toBe('ops');
    expect(dataset.custom_extensions).toEqual(knecta('ops'));
    expect(dataset.ai_context).toEqual({ synonyms: ['s'] });
    setSourceKey(dataset, null);
    expect(statedSourceKey(dataset)).toBeNull();
  });

  it('removing a key that is not there leaves the dataset as it was', () => {
    const dataset = { name: 'a' };
    setSourceKey(dataset, null);
    expect(dataset).toEqual({ name: 'a' });
  });

  it.each(['', '  '])('a blank key (%j) is no key', (key) => {
    expect(statedSourceKey(ds('a', 'x.y.z', key))).toBeNull();
  });
});

describe('comparing tables', () => {
  const table = { sourceKey: 'ventas', database: 'erp', schema: 'public', table: 'orders' };

  it('datasetKey and sameTable ignore letter case and nothing else', () => {
    expect(sameTable(table, { sourceKey: 'VENTAS', database: 'ERP', schema: 'Public', table: 'Orders' })).toBe(true);
    for (const other of [{ sourceKey: 'ops' }, { database: 'crm' }, { schema: 'x' }, { table: 'x' }]) {
      expect(sameTable(table, { ...table, ...other })).toBe(false);
    }
    expect(datasetKey({ schema: 'a', table: 'b.c' })).not.toBe(datasetKey({ schema: 'a.b', table: 'c' }));
  });

  it('sameSourceText tells apart two stated keys only', () => {
    expect(sameSourceText(ds('a', 'erp.public.t'), ds('b', 'ERP.public.T'))).toBe(true);
    expect(sameSourceText(ds('a', 'erp.public.t', 'ventas'), ds('b', 'erp.public.t'))).toBe(true);
    expect(sameSourceText(ds('a', 'erp.public.t', 'ventas'), ds('b', 'erp.public.t', 'ops'))).toBe(false);
    expect(sameSourceText(ds('a', 'erp.public.t'), ds('b', 'erp.public.u'))).toBe(false);
  });
});

describe('TableKeys and byDataset', () => {
  it('with one source the key is schema.table, whatever database a source names', () => {
    const datasets = [ds('a', 'erp.public.orders'), ds('b', 'other.public.lines')];
    const keys = new TableKeys(datasets, [VENTAS]);
    expect(keys.severalSources).toBe(false);
    expect(datasets.map((d) => keys.ofDataset(d))).toEqual(['public.orders', 'public.lines']);
    expect(keys.of({ schema: 'Public', table: 'Orders' })).toBe('public.orders');
    expect(keys.labelOf(datasets[0])).toBeUndefined();
  });

  const twins = [ds('a', 'erp.public.orders', 'ventas'), ds('b', 'ops.public.orders', 'ops'), ds('c', 'crm.public.orders', 'gone'), ds('d', 'junk')];

  it('with several sources the same schema.table has a key per source', () => {
    const keys = new TableKeys(twins, [VENTAS, OPS]);
    const [a, b, c, d] = twins.map((x) => keys.ofDataset(x));
    expect(keys.severalSources).toBe(true);
    expect(a).not.toBe(b);
    expect(a).not.toBe('');
    expect(b).not.toBe('');
    // Unknown source, and no table: they have no key
    expect([c, d]).toEqual(['', '']);
    // What does not say its source is none of them
    expect(keys.of({ schema: 'public', table: 'orders' })).toBe('');
    expect(keys.ofName('public.orders', { sourceKey: 'ops' })).toBe(b);
    expect(keys.labelOf(twins[1])).toEqual({ sourceKey: 'ops', database: 'ops' });
  });

  it('works from the stated keys when the sources are not given', () => {
    const keys = new TableKeys(twins.slice(0, 2));
    expect(keys.severalSources).toBe(true);
    expect(keys.ofDataset(twins[0])).not.toBe(keys.ofDataset(twins[1]));
  });

  it('with one source of every database, tells the databases apart when a table is in several', () => {
    const datasets = [ds('a', 'erp.public.orders'), ds('b', 'crm.public.orders'), ds('c', 'crm.public.lines')];
    const keys = new TableKeys(datasets, [ref('lake', null)]);
    expect(keys.ofDataset(datasets[0])).not.toBe(keys.ofDataset(datasets[1]));
    expect(keys.of({ schema: 'public', table: 'orders' })).toBe('');
    expect(keys.of({ schema: 'public', table: 'lines' })).toBe('public.lines');
    expect(keys.inSeveralDatabases({ sourceKey: 'lake', schema: 'public', table: 'orders' })).toBe(true);
  });

  it('byDataset gives each dataset the item of its own table, and none that cannot be told apart', () => {
    const items = [
      { table: 'public.orders', sourceKey: 'ventas', rows: 1 },
      { table: 'public.orders', sourceKey: 'ops', rows: 2 },
      { table: 'public.orders', rows: 3 },
    ];
    const keys = new TableKeys(twins, [VENTAS, OPS]);
    const find = byDataset(twins, items, keys);
    expect(twins.map((d) => find(d)?.rows)).toEqual([1, 2, undefined, undefined]);
  });

  it('tableKey is schema.table in lower case', () => {
    expect(tableKey({ schema: 'Public', table: 'Order.Items' })).toBe('public.order.items');
  });
});

describe('datasetsNotRead', () => {
  const datasets = [
    ds('mine', 'erp.public.orders', 'ventas'),
    ds('theirs', 'ops.public.orders', 'ops'),
    ds('unknown', 'crm.public.other'),
    ds('query', 'select 1'),
  ];

  it('is every dataset outside the first source, or of one that cannot be told', () => {
    expect([...datasetsNotRead(datasets, [VENTAS, OPS])].sort()).toEqual(['query', 'theirs', 'unknown']);
  });

  it('is none for a model with one source', () => {
    expect([...datasetsNotRead(datasets, [VENTAS])]).toEqual([]);
    expect([...datasetsNotRead([ds('a', 'x.public.t')])]).toEqual([]);
  });

  it('without sources, is everything once the document names two', () => {
    expect([...datasetsNotRead(datasets)].sort()).toEqual(['mine', 'query', 'theirs', 'unknown']);
  });

  it('is the table of another database than the one read when both hold it', () => {
    const lake = ref('lake', null);
    const two = [ds('a', 'erp.public.orders'), ds('b', 'crm.public.orders')];
    // A source of every database has none to read by name: neither may be looked up as `public.orders`
    expect([...datasetsNotRead(two, [lake])].sort()).toEqual(['a', 'b']);
  });
});

describe('datasetNameFor', () => {
  const table = { sourceKey: 'ops', schema: 'public', table: 'orders' };

  it('is the table name, then schema_table, then source_table, then a number', () => {
    expect(datasetNameFor(table, [])).toBe('orders');
    expect(datasetNameFor(table, ['orders'])).toBe('public_orders');
    expect(datasetNameFor(table, ['orders', 'public_orders'])).toBe('ops_orders');
    expect(datasetNameFor(table, ['orders', 'public_orders', 'ops_orders'])).toBe('public_orders_2');
    expect(datasetNameFor(table, ['orders', 'public_orders', 'ops_orders', 'public_orders_2'])).toBe('public_orders_3');
  });

  it('skips the source key when there is none', () => {
    expect(datasetNameFor({ schema: 'public', table: 'orders' }, ['orders', 'public_orders'])).toBe('public_orders_2');
  });

  it('turns dots into _', () => {
    expect(datasetNameFor({ sourceKey: 'a.b', schema: 's.t', table: 'order.items' }, [])).toBe('order_items');
    expect(datasetNameFor({ schema: 's.t', table: 'order.items' }, ['order_items'])).toBe('s_t_order_items');
    expect(datasetNameFor({ sourceKey: 'a.b', schema: 's', table: 't' }, ['t', 's_t'])).toBe('a_b_t');
  });

  it('ignores letter case when a name is taken', () => {
    expect(datasetNameFor(table, ['ORDERS', 'Public_Orders'])).toBe('ops_orders');
  });
});

describe('a database whose name looks like a query', () => {
  it.each(['Select Sales', 'with data', '(old)', 'with x.y'])('%s is read when the source of the model names it', (db) => {
    const source = `${db}.dbo.t`;
    expect(sourceNames(source, [db])).toEqual([db, 'dbo', 't']);
    expect(sourceNames(source, [db.toUpperCase()])).toEqual([db, 'dbo', 't']);
    expect(sourceNames(source)).toBeNull();
    expect(parseDatasetSource({ source }, [{ key: 'a', connectionId: 'c', databaseName: db }])).toMatchObject({ database: db });
  });

  it('a query over a database of the model stays a query', () => {
    expect(sourceNames('select a from db.s.t', ['db'])).toBeNull();
  });
});
