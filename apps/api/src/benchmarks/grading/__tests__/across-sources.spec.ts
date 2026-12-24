/** #686: reference SQL over several connections has a time limit, and past it there is no result to grade against. */
import { runReferenceAcrossSources, type ReadSource } from '../across-sources';

const suite = { sources: [{ key: 'erp', title: 'ERP', schemaName: 'erp', tables: ['t'] }], types: new Map([['t.n', 'INTEGER']]) };
const read: ReadSource = async () => ({ columns: ['n'], rows: [['1'], ['2']], truncated: false });

describe('runReferenceAcrossSources', () => {
  it('runs a statement within its limit', async () => {
    expect(await runReferenceAcrossSources('SELECT n FROM erp.t ORDER BY n', suite, read, 10)).toEqual({ result: { columns: ['n'], rows: [[1], [2]] }, error: null });
  });

  it('past the limit gives an error without the statement', async () => {
    const long = 'SELECT SUM(t.n * a.range * b.range) AS s FROM erp.t, range(10000000) a, range(10000000) b';
    const { result, error } = await runReferenceAcrossSources(long, suite, read, 10, 1_000);
    expect(result).toBeNull();
    expect(error).toBe('the reference statement passed its time limit');
  });
});
