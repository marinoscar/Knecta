/**
 * #674/#676 on the batched build path (epic #690): `graphRows` and
 * `loadGraph`, which the service uses, not only `buildGraphPayload`. A query
 * dataset is written with its kind and tables and never with its query: in no
 * row, statement, parameter, embedding text, progress report or log line.
 */
import { Logger } from '@nestjs/common';
import * as yaml from 'js-yaml';
import { NeoOntologyService } from './neo-ontology.service';
import { graphEmbeddingInput, graphRows } from './utils/graph-payload.util';
import { runYielding } from '../common/utils/yield-to-event-loop';
import { setDatasetQuery } from '../semantic-models/sources/dataset-source';
import { fakeGraphStore } from '../../test/helpers/neo-graph-load.fake';

/** In a literal and in a comment of the query, and nowhere else in the model. */
const MARKER = 'zz_marker_7f3';
/** A table only the query reads: it may appear in `sourceTables` and nowhere else. */
const TABLE = 'zz_tbl_9d1';
const ONE_QUERY = `SELECT c.id -- ${MARKER}\nFROM sales.${TABLE} c WHERE c.note <> '${MARKER}'`;
const CROSS_QUERY = `SELECT c.id /* ${MARKER} */ FROM main.sales.${TABLE} c JOIN crm.public.accounts a ON a.id = c.id WHERE a.note <> '${MARKER}'`;

const SOURCES = [
  { key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' },
  { key: 'crm', connectionId: 'c2', databaseName: 'crm', dbType: 'snowflake' },
];

const expression = (sql: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: sql }] });
const field = (name: string) => ({ name, expression: expression(name) });
const join = (name: string, from: string, to: string) => ({ name, from, to, from_columns: ['id'], to_columns: ['id'] });

function model(sql: string, keys: string[]) {
  const big: Record<string, unknown> = { name: 'big_customers', primary_key: ['id'], description: 'Big ones', fields: [field('id')] };
  setDatasetQuery(big, sql, keys);
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          big,
          { name: 'orders', source: 'shop.public.orders', fields: [field('id')] },
          { name: 'lines', source: 'shop.public.lines', fields: [field('id')] },
        ],
        relationships: [join('orders_big', 'orders', 'big_customers'), join('lines_orders', 'lines', 'orders')],
        metrics: [{ name: 'big_count', expression: expression('COUNT(big_customers.id)') }],
      },
    ],
  };
}

describe.each([
  ['one source', ONE_QUERY, ['main'], `shop.sales.${TABLE}`, null],
  ['two sources', CROSS_QUERY, ['main', 'crm'], `shop.sales.${TABLE}`, ['main', 'crm']],
] as const)('the batched build of a query dataset over %s', (_case, sql, keys, table, sourceKeys) => {
  const MODEL = model(sql, [...keys]);
  /** The sources of the model: as many as the query names. */
  const OWN = SOURCES.slice(0, keys.length);

  afterEach(() => jest.restoreAllMocks());

  it('yields a dataset row with the kind and tables and no query; a table dataset is unchanged', () => {
    const [big, orders] = [...graphRows(MODEL, OWN).datasets()];

    expect(big).toMatchObject({ source: '', sourceKind: 'query', sourceKeys });
    expect(big.sourceTables).toContain(table);
    expect(yaml.load(big.yaml)).not.toHaveProperty('source');
    expect(big.yaml).not.toContain(TABLE);
    expect(orders).toMatchObject({
      source: 'shop.public.orders',
      sourceKey: 'main',
      sourceKind: null,
      sourceTables: null,
      sourceKeys: null,
    });
    expect(yaml.load(orders.yaml)).toMatchObject({ source: 'shop.public.orders' });
  });

  it('no row of any kind and no embedding input holds the query', async () => {
    const rows = graphRows(MODEL, OWN);
    const everything = {
      datasets: [...rows.datasets()],
      fields: [...rows.fields()],
      relationships: [...rows.relationships()],
      metrics: [...rows.metrics()],
      meta: rows.meta,
      embedding: await runYielding(graphEmbeddingInput(MODEL)),
    };

    expect(everything.fields.length + everything.relationships.length + everything.metrics.length).toBe(6);
    expect(JSON.stringify(everything)).not.toContain(MARKER);
    // The table name is stated once, as a table read
    const { datasets, ...rest } = everything;
    expect(JSON.stringify(rest)).not.toContain(TABLE);
    expect(JSON.stringify(datasets.map(({ sourceTables: _tables, ...row }) => row))).not.toContain(TABLE);
  });

  it('writes the query in no statement, parameter, embedding text, progress report or log line', async () => {
    const logs = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(),
    );
    const store = fakeGraphStore();
    const texts: string[] = [];
    const provider = {
      getDimensions: () => 2,
      generateEmbeddings: jest.fn(async (batch: string[]) => (texts.push(...batch), batch.map(() => [0, 1]))),
    };
    const vectors = {
      updateNodeEmbeddings: jest.fn(),
      updateFieldEmbeddings: jest.fn(),
      ensureVectorIndex: jest.fn(),
    };
    const service = new NeoOntologyService(store.neoGraph as any, { getProvider: () => provider } as any, vectors as any);
    const progress: number[][] = [];

    const counts = await service.loadGraph('ont-1', MODEL, {
      sources: OWN,
      onProgress: (done, total) => progress.push([done, total]),
    });
    const outcome = await service.embedGraph('ont-1', MODEL, { onProgress: (done, total) => progress.push([done, total]) });

    const sent = store.transactions.flat();
    const datasetStatement = sent.find((s) => s.params?.datasets)!;
    for (const property of ['sourceKind', 'sourceTables', 'sourceKeys', 'sourceKey', 'source']) {
      expect(datasetStatement.query).toMatch(new RegExp(`\\b${property}: d\\.${property}\\b`));
    }
    expect(datasetStatement.params.datasets[0]).toMatchObject({ source: '', sourceKind: 'query', sourceKeys });
    expect(outcome).toMatchObject({ failed: 0, stored: outcome.total });
    expect(texts).toHaveLength(7);
    const out = JSON.stringify([sent, texts, progress, counts, outcome, vectors, logs.flatMap((s) => s.mock.calls)]);
    expect(out).toContain('big_customers');
    expect(out).not.toContain(MARKER);
  });
});

describe('crossSource of the batched relationship rows (#648, #676)', () => {
  const byName = (rows: ReturnType<typeof graphRows>) =>
    Object.fromEntries([...rows.relationships()].map((r) => [r.name, r.crossSource]));

  it('a query dataset over several connections is apart from a table dataset; two tables of one source are not', () => {
    expect(byName(graphRows(model(CROSS_QUERY, ['main', 'crm']), SOURCES))).toEqual({ orders_big: true, lines_orders: false });
  });

  it('a query dataset of one connection is on that source', () => {
    expect(byName(graphRows(model(ONE_QUERY, ['main']), SOURCES))).toEqual({ orders_big: false, lines_orders: false });
  });

  it('without sources, what cannot be told is no property', () => {
    expect(byName(graphRows(model(ONE_QUERY, ['main'])))).toEqual({ orders_big: null, lines_orders: null });
  });
});

describe('sourceTables of a one-connection query dataset in a model with several sources (#676)', () => {
  // Every other reader of such a query resolves its `schema.table` names within the dataset's own `source_keys`
  it('lists the tables the query reads', () => {
    const [big] = [...graphRows(model(ONE_QUERY, ['main']), SOURCES).datasets()];
    expect(big.sourceTables).toEqual([`shop.sales.${TABLE}`]);
  });
});
