/** #775: the unique keys of a dataset from a query, checked over the whole result of the query. */
import { validateReadOnly } from '../../../../connections/drivers/read-only-sql';
import { setDatasetQuery } from '../../../sources/dataset-source';
import { profileQueryDataset } from '../relation-profile';

const SQL = "SELECT o.id, o.ticket_no, o.amount FROM public.orders o WHERE o.status = 'open'";
const dataset = () => {
  const d: any = { name: 'open_orders', source: 'placeholder', primary_key: ['id'], fields: [] };
  setDatasetQuery(d, SQL, ['shop']);
  return d;
};

/** A session over a result with 100 distinct values per column in the sample. */
function sessionWith(unique: unknown[] | Error) {
  const statements: string[] = [];
  const session = {
    readOnlySession: true,
    describe: async () => [
      { name: 'id', dataType: 'integer' },
      { name: 'ticket_no', dataType: 'integer' },
      { name: 'amount', dataType: 'integer' },
    ],
    query: async (sql: string) => {
      statements.push(sql);
      const isCheck = !sql.includes('"knecta_sample"');
      if (isCheck && unique instanceof Error) throw unique;
      const column = [100, 0, '1', '100'];
      const row = isCheck ? (unique as unknown[]) : [100, ...column, ...column, ...column];
      return { columns: [], rows: [row], rowCount: 1, truncated: false };
    },
    close: async () => undefined,
  };
  return { statements, discovery: { openReadOnlySession: async () => session } as any };
}

const profile = (discovery: any, sampleRows = 100) =>
  profileQueryDataset(discovery, {
    dataset: dataset(),
    sources: [{ key: 'shop', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' }] as any,
    tableName: '(query).open_orders',
    settings: { sampleRows, maxSampleValues: 5, denyPatterns: [] },
    statementTimeoutMs: 30_000,
  });

describe('unique keys of a query dataset (#775)', () => {
  it('sends one read-only statement over the relation, with the query in front', async () => {
    const { discovery, statements } = sessionWith(['250', '250', '250']);
    const p = await profile(discovery);
    expect(statements).toHaveLength(2);
    expect(statements[1]).toContain(SQL);
    expect(statements[1]).toMatch(/SELECT COUNT\(\*\) AS "n", COUNT\(DISTINCT "ticket_no"\) AS "d0", COUNT\("ticket_no"\) AS "k0" FROM \(\n/);
    expect(() => validateReadOnly(statements[1], { dialect: 'postgresql' })).not.toThrow();
    // Not the primary key of the dataset, and not the amount
    expect(p).toMatchObject({ uniqueKeyBasis: 'full', uniqueKeyCandidates: ['ticket_no'], warehouseQueries: 5 });
  });

  it.each([
    ['not_unique', ['250', '249', '250']],
    ['timeout', Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })],
    ['check_failed', new Error('division by zero')],
  ])('%s leaves the column out and the dataset profiled', async (reason, unique) => {
    const p = await profile(sessionWith(unique).discovery);
    expect(p).toMatchObject({ status: 'profiled', uniqueKeyCandidates: [], uniqueKeysLeftOut: [{ column: 'ticket_no', reason }] });
  });

  it('sends none when the sample held the whole result', async () => {
    const { discovery, statements } = sessionWith([]);
    expect(await profile(discovery, 101)).toMatchObject({ uniqueKeyBasis: 'sample', uniqueKeyCandidates: ['ticket_no'] });
    expect(statements).toHaveLength(1);
  });
});

describe('the sample of a query dataset (#1345)', () => {
  it('is always the first rows of the query, whatever the setting says', async () => {
    const { discovery, statements } = sessionWith([]);
    const p = await profile(discovery, 101);
    expect(statements.join(' ')).not.toMatch(/SAMPLE|reservoir/);
    expect(p.sampleKind).toBe('first_rows');
  });
});
