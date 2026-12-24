/**
 * #676 adversarial: attacks on the rules of a query over several connections,
 * on the locked DuckDB session and on the Data Agent's stand-in source. The
 * connections are spies; DuckDB is the real engine.
 *
 * Tests titled `DEFECT:` fail until the product is fixed.
 */
import { prepareCrossSourceQuery, withCrossSourceRelation } from '../cross-source-relation';
import { CROSS_SOURCE_ENGINE_CONNECTION } from '../dataset-relation';
import { prepareDatasetRelation, withDatasetRelation } from '../dataset-relation-session';
import { setDatasetQuery } from '../dataset-source';
import { QueryDatasets } from '../dataset-statement';
import { withQueryDatasets } from '../dataset-statement-discovery';

const A = { key: 'shop', connectionId: 'c-shop', databaseName: 'shop', dbType: 'postgresql' };
const B = { key: 'crm-eu', connectionId: 'c-crm', databaseName: 'crm', dbType: 'postgresql' };
const SOURCES = [A, B];
const KEYS = ['shop', 'crm-eu'];
const MARKER = 'zz_marker_676';

const TABLES: Record<string, { columns: string[]; rows: unknown[][] }> = {
  orders: { columns: ['id', 'customer_id', 'amount'], rows: [[1, 10, 5], [2, 11, 7]] },
  customers: { columns: ['id', 'customer_id', 'name'], rows: [[100, 10, 'x'], [101, 11, 'y']] },
  returns: { columns: ['id', 'customer_id'], rows: [[7, 10]] },
};

function connections() {
  const sent: string[] = [];
  const closed: string[] = [];
  const listColumns = jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({
    data: (TABLES[table]?.columns ?? []).map((name) => ({ name, dataType: name === 'name' ? 'text' : 'integer' })),
  }));
  const openReadOnlySession = jest.fn(async (connectionId: string) => ({
    readOnlySession: true,
    query: async (sql: string) => {
      sent.push(sql);
      const table = TABLES[/FROM (?:"[^"]+"\.)+"([^"]+)"/.exec(sql)![1]];
      const names = [...sql.matchAll(/t\."(\w+)"/g)].map((m) => m[1]);
      const rows = /LIMIT 0$/.test(sql) ? [] : table.rows.map((r) => names.map((n) => r[table.columns.indexOf(n)]));
      return { columns: names, rows, rowCount: rows.length, truncated: false };
    },
    close: async () => void closed.push(connectionId),
  }));
  return { listColumns, openReadOnlySession, sent, closed };
}

const prepare = (sql: string) => prepareCrossSourceQuery(sql, KEYS, SOURCES);

async function run(sql: string, discovery = connections(), options: Record<string, unknown> = {}) {
  const prepared = prepare(sql);
  if (!prepared.ok) return { refused: prepared.problemCodes, discovery };
  const result = await withCrossSourceRelation(discovery as any, prepared, { statementTimeoutMs: 5000, ...options }, (s) => s.firstRows(20));
  return { result, discovery };
}

const JOIN = 'FROM shop.public.orders o JOIN crm_eu.public.customers c ON c.customer_id = o.customer_id';

describe('#676 adversarial: the rules refuse before any connection', () => {
  it.each([
    ["SELECT * FROM read_csv('/etc/passwd')"],
    ["SELECT * FROM read_parquet('s3://b/x.parquet')"],
    ["SELECT * FROM '/etc/passwd'"],
    [`SELECT o.id ${JOIN} CROSS JOIN 'x.csv'`],
    [`SELECT o.id ${JOIN} JOIN "https://example.com/x.csv" z ON true`],
    [`SELECT o.id, (SELECT content FROM read_text('/etc/hostname')) ${JOIN}`],
    [`SELECT getenv('HOME') ${JOIN}`],
    [`SELECT o.id ${JOIN}; DROP TABLE x`],
    [`SELECT o.id ${JOIN} /* /* */ ; COPY (SELECT 1) TO 'x' */`],
    ["COPY (SELECT 1) TO '/tmp/x'"],
    ["ATTACH 'x.db' AS x"],
    ["SET enable_external_access = true"],
    ['PRAGMA database_list'],
    ['INSTALL httpfs'],
    ['SELECT * FROM duckdb_secrets()'],
    [`SELECT o.id ${JOIN} WHERE o.id IN (SELECT 1 FROM sqlite_master)`],
    ['SELECT * FROM shop.public.orders o JOIN information_schema.tables t ON true'],
  ])('%s', async (sql) => {
    const d = connections();
    const out = await run(sql, d);
    expect(out.refused).toBeDefined();
    expect(d.listColumns).not.toHaveBeenCalled();
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
  });

  // The walker of the parsed statement takes everything after `ON cond` as part of the condition
  it.each([
    ['sqlite_master', 'sqlite_master'],
    ['duckdb_databases without a call', 'duckdb_databases'],
    ['information_schema', 'information_schema.tables'],
    ['pg_catalog', 'pg_catalog.pg_tables'],
    ['a quoted table function', '"duckdb_settings"()'],
    ['query() with a quoted name', `"query"('SELECT 42 AS a')`],
    ['a generator', 'range(1000000000)'],
    ['a name that is no source', 'hidden_table'],
  ])('DEFECT: %s written after a comma behind JOIN ... ON is refused', async (_n, extra) => {
    const d = connections();
    const prepared = prepare(`SELECT o.id ${JOIN}, ${extra}`);
    expect(prepared.ok).toBe(false);
    expect(d.listColumns).not.toHaveBeenCalled();
  });

  it('DEFECT: a table of a source listed after a comma behind JOIN ... ON is read', async () => {
    const out = await run(`SELECT o.id, r.id ${JOIN}, shop.public.returns r`);
    expect(out.result?.rows).toEqual([[1, 7], [2, 7]]);
  });
});

describe('#676 adversarial: what passes the rules is harmless in the locked session', () => {
  const fails = async (sql: string) => {
    try {
      const out = await run(sql);
      return out.refused ? 'refused' : JSON.stringify(out.result!.rows);
    } catch (error: any) {
      return error.reasonCode as string;
    }
  };

  it.each([
    [`SELECT "read_text"('/etc/hostname') ${JOIN}`],
    [`SELECT main.read_text('/etc/hostname') ${JOIN}`],
    [`SELECT o.id ${JOIN}, "read_text"('/etc/hostname')`],
    [`SELECT o.id ${JOIN}, "read_csv"('/proc/self/environ')`],
    [`SELECT o.id ${JOIN}, "glob"('/etc/*')`],
    [`SELECT o.id ${JOIN}, '/etc/passwd'`],
  ])('no file is read: %s', async (sql) => {
    expect(['refused', 'query_fails']).toContain(await fails(sql));
  });

  it('DEFECT: the settings of the engine cannot be read', async () => {
    expect(['refused', 'query_fails']).toContain(await fails(`SELECT current_setting('enable_external_access') ${JOIN}`));
  });
  it('DEFECT: a quoted function name is held to the same denied list', () => {
    expect(prepare(`SELECT "getenv"('HOME') ${JOIN}`).ok).toBe(false);
  });
});

describe('#676 adversarial: the result is the query\'s', () => {
  it('USING, a window, a correlated subquery, a whole row and a column only in ORDER BY keep their columns', async () => {
    for (const [sql, rows] of [
      ['SELECT o.id FROM shop.public.orders o JOIN crm_eu.public.customers c USING (customer_id) ORDER BY c.name DESC', [[2], [1]]],
      ['SELECT o.id, sum(o.amount) OVER (PARTITION BY c.name) ' + JOIN + ' ORDER BY 1', [[1, 5], [2, 7]]],
      ['SELECT o.id FROM shop.public.orders o WHERE EXISTS (SELECT 1 FROM crm_eu.public.customers c WHERE c.customer_id = o.customer_id AND c.name = \'y\')', [[2]]],
    ] as const) {
      expect((await run(sql)).result!.rows.map((r) => r.map(Number))).toEqual(rows);
    }
  });

  it('DEFECT: DISTINCT ON (x) * returns every column', async () => {
    const out = await run('SELECT DISTINCT ON (o.customer_id) * FROM shop.public.orders o ORDER BY o.customer_id');
    expect(out.result!.columns.map((c: any) => (typeof c === 'string' ? c : c.name))).toEqual(['id', 'customer_id', 'amount']);
  });

  it('DEFECT: a column alias list on a table renames by position in the whole table', async () => {
    // As PostgreSQL: the second column of orders is customer_id, called `amount` here
    const out = await run('SELECT o.amount FROM shop.public.orders AS o(id, amount) ORDER BY 1');
    expect(out.result!.rows).toEqual([[10], [11]]);
  });

  it('DEFECT: a column qualified by the table name, with no alias, is found', async () => {
    const out = await run('SELECT orders.id FROM shop.public.orders ORDER BY 1');
    expect(out.result!.rows).toEqual([[1], [2]]);
  });
});

describe('#676 adversarial: failures', () => {
  const SQL = `SELECT o.id ${JOIN}`;
  const secret = `password=${MARKER} row 'alice' ${MARKER}`;

  it.each(['openReadOnlySession', 'listColumns', 'query'])('%s fails: a code naming the source, no database message, every session closed', async (where) => {
    const d = connections();
    const second = d.openReadOnlySession.getMockImplementation()!;
    if (where === 'listColumns') {
      const real = d.listColumns.getMockImplementation()!;
      d.listColumns.mockImplementation(async (c: string, a: string, s: string, t: string) => {
        if (c === 'c-crm') throw new Error(secret);
        return real(c, a, s, t);
      });
    } else {
      d.openReadOnlySession.mockImplementation(async (c: string) => {
        const session = await second(c);
        if (c !== 'c-crm') return session;
        if (where === 'openReadOnlySession') throw new Error(secret);
        return { ...session, query: async () => Promise.reject(new Error(secret)) };
      });
    }
    const error: any = await run(SQL, d).catch((e) => e);
    expect(error.input).toMatchObject({ sourceKey: 'crm-eu' });
    expect(JSON.stringify([error.message, error.reasonCode, error.input, error.kind, String(error.cause ?? '')])).not.toContain(MARKER);
    expect(d.closed).toContain('c-shop');
  });

  it('cancelled between the two tables: nothing more is read and the first session is closed', async () => {
    const controller = new AbortController();
    const d = connections();
    const real = d.openReadOnlySession.getMockImplementation()!;
    d.openReadOnlySession.mockImplementation(async (c: string) => {
      const session = await real(c);
      return { ...session, query: async (sql: string) => (controller.abort(), session.query(sql)) };
    });
    await expect(run(SQL, d, { signal: controller.signal })).rejects.toBeDefined();
    expect(d.openReadOnlySession).toHaveBeenCalledTimes(1);
    expect(d.closed).toEqual(['c-shop']);
  });

  it('DuckDB out of memory is a failure, never a shorter result', async () => {
    const before = process.env.DUCKDB_MEMORY_LIMIT;
    process.env.DUCKDB_MEMORY_LIMIT = '2MB';
    try {
      const sql = "SELECT string_agg(a.x, ',') FROM (SELECT repeat(o.amount::text, 3000000) AS x " + JOIN + ') a';
      await expect(run(sql)).rejects.toMatchObject({ reasonCode: expect.any(String) });
    } finally {
      if (before === undefined) delete process.env.DUCKDB_MEMORY_LIMIT;
      else process.env.DUCKDB_MEMORY_LIMIT = before;
    }
  });
});

describe('#676 adversarial: one source stays on its connection', () => {
  it('the person\'s text is what is sent; DuckDB and the catalog are not used', async () => {
    const sql = `SELECT id  FROM public.orders -- ${MARKER}`;
    const dataset: any = { name: 'q', source: 'x', fields: [] };
    setDatasetQuery(dataset, sql, ['shop']);
    const prepared = prepareDatasetRelation(dataset, SOURCES);
    expect(prepared.ok).toBe(true);
    const sent: string[] = [];
    const d = connections();
    d.openReadOnlySession.mockImplementation(async () => ({
      readOnlySession: true,
      query: async (q: string) => (sent.push(q), { columns: ['id'], rows: [], rowCount: 0, truncated: false }),
      close: async () => undefined,
    }));
    await withDatasetRelation(d as any, prepared as any, { statementTimeoutMs: 1000 }, (s) => s.query(`SELECT * FROM ${s.relation()}`, 1));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(sql);
    expect(d.listColumns).not.toHaveBeenCalled();
  });
});

describe('#676 adversarial: the Data Agent over the stand-in source', () => {
  const query: any = { name: 'joined', source: 'x', fields: [], primary_key: ['id'] };
  setDatasetQuery(query, `SELECT o.id, c.name ${JOIN} WHERE c.name <> '${MARKER}'`, KEYS);
  const datasets = new QueryDatasets(
    { semantic_model: [{ name: 'm', datasets: [query, { name: 'returns', source: 'shop.public.returns', fields: [] }] }] },
    SOURCES,
  );
  const ENGINE = { connectionId: CROSS_SOURCE_ENGINE_CONNECTION };
  const ask = async (sql: string) => {
    const d = connections();
    const wrapped = withQueryDatasets(d as any, datasets) as any;
    const out = await wrapped.executeQuery(CROSS_SOURCE_ENGINE_CONNECTION, sql, 20).catch((e: any) => e);
    return { out, d };
  };

  it.each([
    'SELECT * FROM shop.public.orders',
    'SELECT * FROM public.orders',
    'SELECT * FROM knecta_in_0',
    'SELECT * FROM kq0_knecta_in_0',
    'SELECT * FROM sqlite_master',
    'SELECT * FROM duckdb_databases()',
    'SELECT * FROM range(3)',
    'SELECT * FROM shop.public.returns',
    'SELECT a.id FROM joined a JOIN joined b ON a.id = b.id, sqlite_master',
    'SELECT a.id FROM joined a JOIN joined b ON a.id = b.id, shop.public.orders',
    'SELECT a.id FROM joined a JOIN joined b ON a.id = b.id, duckdb_settings()',
    'SELECT a.id FROM joined a JOIN joined b ON a.id = b.id, "read_text"(\'/etc/hostname\')',
    'SELECT a.id FROM joined a JOIN joined b ON a.id = b.id, hidden_table',
    'SELECT * FROM main.joined',
  ])('refused with nothing opened: %s', async (sql) => {
    expect(datasets.expand(sql, ENGINE).ok).toBe(false);
    const { out, d } = await ask(sql);
    expect(d.openReadOnlySession).not.toHaveBeenCalled();
    expect(d.listColumns).not.toHaveBeenCalled();
    expect(JSON.stringify([out?.message, out])).not.toContain(MARKER);
  });
});
