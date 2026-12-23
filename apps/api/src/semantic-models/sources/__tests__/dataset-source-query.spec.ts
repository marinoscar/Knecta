/** #668: the one parser tells a table from a query (docs/research/datasets-from-a-query.md, section 6.1). */
import { hashSemanticModel } from '../../utils/semantic-model-hash';
import { inlineKnectaDocument, readKnectaExtension, withKnectaInline } from '../../agent/osi/knecta-extensions';
import { validateOssieDocument } from '../../agent/osi/ossie-schema-validator';
import {
  SourceRef,
  TableKeys,
  datasetTable,
  datasetsNotRead,
  isQueryDataset,
  parseDatasetSource,
  setQuerySources,
  setSourceKey,
  sourceNames,
  sourceOfDataset,
  statedSourceKey,
  statedSourceKeys,
} from '../dataset-source';

const QUERY = 'SELECT c.customer_id, a.b.c AS nested\nFROM shop.public.customers c\nJOIN shop.public.customer_details d ON d.customer_id = c.customer_id';
const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const ref = (key: string, databaseName: string | null): SourceRef => ({ key, connectionId: `conn-${key}`, databaseName });
const SHOP = ref('shop-warehouse', 'shop');
const OPS = ref('ops', 'ops');

describe('parseDatasetSource: a tagged result', () => {
  it('a table is `table`, with what it was before', () => {
    expect(parseDatasetSource({ name: 'orders', source: 'shop.public.orders' }, [SHOP])).toEqual({
      kind: 'table',
      sourceKey: 'shop-warehouse',
      connectionId: 'conn-shop-warehouse',
      database: 'shop',
      schema: 'public',
      table: 'orders',
    });
    expect(datasetTable({ name: 'orders', source: 'shop.public.orders' }, [SHOP])).toEqual({
      sourceKey: 'shop-warehouse',
      connectionId: 'conn-shop-warehouse',
      database: 'shop',
      schema: 'public',
      table: 'orders',
    });
  });

  it('a query with the extension is `query`, never split at its dots', () => {
    const dataset = { name: 'customers', source: QUERY, custom_extensions: ext({ source_kind: 'query', source_keys: ['shop-warehouse'] }) };
    expect(parseDatasetSource(dataset, [SHOP, OPS])).toEqual({ kind: 'query', sourceKeys: ['shop-warehouse'], engine: 'connection', sql: QUERY });
    expect(datasetTable(dataset, [SHOP, OPS])).toBeNull();
  });

  it('a query without the extension is `query` too', () => {
    const dataset = { name: 'customers', source: QUERY };
    expect(parseDatasetSource(dataset, [SHOP])).toEqual({ kind: 'query', sourceKeys: ['shop-warehouse'], engine: 'connection', sql: QUERY });
    expect(parseDatasetSource(dataset)).toEqual({ kind: 'query', sourceKeys: [], engine: 'connection', sql: QUERY });
    // Several sources and none stated: which ones it reads is not guessed
    expect(parseDatasetSource(dataset, [SHOP, OPS])).toMatchObject({ kind: 'query', sourceKeys: [] });
    expect(datasetTable(dataset, [SHOP])).toBeNull();
    expect(sourceNames(QUERY)).toBeNull();
  });

  it.each([
    ['a short query with dots', 'SELECT a.b FROM s.t'],
    ['WITH', 'WITH x AS (SELECT 1) SELECT * FROM x'],
    ['lower case', 'select * from public.orders'],
    ['in parentheses', '((SELECT a.b.c FROM s.t))'],
    ['after a line comment', '-- customers.v2\nSELECT * FROM public.orders'],
    ['after a block comment', '/* a.b.c */ SELECT * FROM public.orders'],
    ['SELECT*', 'SELECT*FROM public.orders'],
    ['on several lines', '\n  SELECT\n  1'],
    ['mixed case and a bracket', 'sElEcT(a.b.c)'],
    ['after a byte order mark', '\uFEFFSELECT a.b.c'],
    ['after a non-breaking space', 'SELECT\u00a0a.b.c'],
  ])('reads %s as a query', (_what, source) => {
    expect(parseDatasetSource({ name: 'x', source }, [SHOP])).toMatchObject({ kind: 'query', sql: source });
    expect(datasetTable({ name: 'x', source })).toBeNull();
  });

  it('a query over several sources runs in DuckDB', () => {
    const dataset = { name: 'x', source: QUERY, custom_extensions: ext({ source_kind: 'query', source_keys: ['shop-warehouse', 'ops', 'ops'] }) };
    expect(parseDatasetSource(dataset, [SHOP, OPS])).toMatchObject({ kind: 'query', sourceKeys: ['shop-warehouse', 'ops'], engine: 'duckdb' });
  });

  it('the extension makes any text a query: it is refused by the query rules, never read as a table', () => {
    const dataset = { name: 'x', source: 'shop.public.orders', custom_extensions: ext({ source_kind: 'query', source_keys: ['shop-warehouse'] }) };
    expect(parseDatasetSource(dataset, [SHOP])).toMatchObject({ kind: 'query', sql: 'shop.public.orders' });
  });

  it.each([
    ['one name', 'orders'],
    ['an empty part', 'public..orders'],
    ['an unclosed quote', 'public."orders'],
    ['parentheses around no query', '(public.orders)'],
    ['a comment that never ends', '/* SELECT 1'],
    ['nothing', ''],
    ['no text', 42],
  ])('%s is `none`: no table and no query', (_what, source) => {
    expect(parseDatasetSource({ name: 'x', source }, [SHOP])).toEqual({ kind: 'none' });
    expect(datasetTable({ name: 'x', source }, [SHOP])).toBeNull();
  });

  it('a name that only starts like the word is a table', () => {
    expect(parseDatasetSource({ name: 'x', source: 'selections.public.orders' })).toMatchObject({ kind: 'table', database: 'selections' });
    expect(parseDatasetSource({ name: 'x', source: 'with.public.orders' })).toMatchObject({ kind: 'table', database: 'with' });
    expect(parseDatasetSource({ name: 'x', source: 'select.orders' })).toMatchObject({ kind: 'table', schema: 'select' });
  });

  it.each([
    ['a database named select', 'select.public.t', { database: 'select', schema: 'public', table: 't' }],
    ['a quoted database named select', '"select".public.t', { database: 'select', schema: 'public', table: 't' }],
    ['a schema named select', 'shop.select.with', { database: 'shop', schema: 'select', table: 'with' }],
    ['a table named select', 'public.select', { database: 'shop', schema: 'public', table: 'select' }],
    ['a name that only starts like select', 'select_x.a.b', { database: 'select_x', schema: 'a', table: 'b' }],
    ['a dollar sign after the word', 'select$.a', { database: 'shop', schema: 'select$', table: 'a' }],
  ])('%s stays a table', (_what, source, table) => {
    expect(parseDatasetSource({ name: 'x', source }, [SHOP])).toMatchObject({ kind: 'table', ...table });
  });

  it('`database.schema.table` of a database of the model stays a table, unless the extension says query', () => {
    const odd = ref('odd', 'Select Sales');
    expect(parseDatasetSource({ name: 'x', source: 'Select Sales.dbo.t' }, [odd])).toMatchObject({ kind: 'table', database: 'Select Sales', schema: 'dbo', table: 't' });
    expect(parseDatasetSource({ name: 'x', source: 'Select Sales.dbo.t' })).toMatchObject({ kind: 'query' });
    expect(parseDatasetSource({ name: 'x', source: 'Select Sales.dbo.t', custom_extensions: ext({ source_kind: 'query' }) }, [odd])).toMatchObject({ kind: 'query' });
  });
});

describe('the source of a query dataset', () => {
  const query = (keys?: string[]) => ({ name: 'q', source: QUERY, ...(keys ? { custom_extensions: ext({ source_kind: 'query', source_keys: keys }) } : {}) });

  it('is the one it states; over several, or none stated, it belongs to none alone', () => {
    expect(sourceOfDataset(query(['ops']), [SHOP, OPS])).toBe(OPS);
    expect(sourceOfDataset(query(['shop-warehouse', 'ops']), [SHOP, OPS])).toBeNull();
    expect(sourceOfDataset(query(), [SHOP, OPS])).toBeNull();
    expect(sourceOfDataset(query(), [SHOP])).toBe(SHOP);
  });

  it('has no table key, so it is never taken for a table of a profile or a catalog read', () => {
    const datasets = [query(['shop-warehouse']), { name: 'orders', source: 'shop.public.orders' }];
    const keys = new TableKeys(datasets, [SHOP]);
    expect(keys.ofDataset(datasets[0])).toBe('');
    expect(keys.ofDataset(datasets[1])).toBe('public.orders');
    expect(keys.labelOf(datasets[0])).toBeUndefined();
    expect([...datasetsNotRead([query(['ops']), datasets[1]], [SHOP, OPS])]).toEqual(['q']);
  });
});

describe('source_kind and source_keys', () => {
  it('setQuerySources writes both, and no source_key', () => {
    const dataset: Record<string, unknown> = { name: 'q', source: QUERY, custom_extensions: ext({ source_key: 'ops', label: 'Customers' }) };
    setQuerySources(dataset, ['shop-warehouse']);
    expect(readKnectaExtension(dataset)).toEqual({ label: 'Customers', source_kind: 'query', source_keys: ['shop-warehouse'] });
    expect(statedSourceKey(dataset)).toBeNull();
    expect(statedSourceKeys(dataset)).toEqual(['shop-warehouse']);
    expect(dataset.source).toBe(QUERY);
    expect(JSON.stringify(dataset.custom_extensions)).not.toContain('SELECT');
  });

  it('a writer of source_key skips a query dataset, with or without the extension', () => {
    for (const dataset of [
      { name: 'q', source: QUERY, custom_extensions: ext({ source_kind: 'query', source_keys: ['shop-warehouse'] }) },
      { name: 'q', source: QUERY } as Record<string, unknown>,
    ]) {
      const before = JSON.stringify(dataset);
      setSourceKey(dataset, 'ops');
      expect(JSON.stringify(dataset)).toBe(before);
      expect(statedSourceKey(dataset)).toBeNull();
    }
    const table = { name: 'orders', source: 'shop.public.orders' };
    setSourceKey(table, 'ops');
    expect(statedSourceKey(table)).toBe('ops');
  });

  it('isQueryDataset is false for what is no dataset', () => {
    expect(isQueryDataset(null)).toBe(false);
    expect(isQueryDataset({ name: 'x' })).toBe(false);
    expect(isQueryDataset({ name: 'x', source: 'public.orders' })).toBe(false);
  });

  it('they are identity values: in the model hash, never in ai_context', () => {
    const model = (keys: string[]) => ({
      version: '0.1.1',
      semantic_model: [{ name: 'm', datasets: [{ name: 'q', source: QUERY, custom_extensions: ext({ source_kind: 'query', source_keys: keys }) }] }],
    });
    expect(hashSemanticModel(model(['shop-warehouse']))).not.toBe(hashSemanticModel(model(['ops'])));
    expect(hashSemanticModel(model(['ops']))).toBe(hashSemanticModel(model(['ops'])));
    const inline = withKnectaInline(model(['ops']).semantic_model[0].datasets[0], 'dataset') as Record<string, unknown>;
    expect(inline.ai_context).toBeUndefined();
    expect(inline.custom_extensions).toBeUndefined();
    const kept = (inlineKnectaDocument(model(['ops'])) as any).semantic_model[0].datasets[0];
    expect(readKnectaExtension(kept)).toEqual({ source_kind: 'query', source_keys: ['ops'] });
  });
});

describe('the stored document', () => {
  const document = (extensions?: unknown[]) => ({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'customers',
            source: QUERY,
            primary_key: ['customer_id'],
            ...(extensions ? { custom_extensions: extensions } : {}),
            fields: [{ name: 'customer_id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'customer_id' }] } }],
          },
        ],
      },
    ],
  });

  it('validates against the 0.1.1 schema with the extension', () => {
    expect(validateOssieDocument(document(ext({ source_kind: 'query', source_keys: ['shop-warehouse'] })))).toMatchObject({ valid: true });
  });

  it('validates without it, and still reads as a query', () => {
    expect(validateOssieDocument(document())).toMatchObject({ valid: true });
    expect(parseDatasetSource(document().semantic_model[0].datasets[0], [SHOP])).toMatchObject({ kind: 'query', sourceKeys: ['shop-warehouse'] });
  });
});
