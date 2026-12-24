/**
 * #676 (adversarial review): a dataset `source` a person writes is the name of
 * a table or a query. `DELETE FROM shop.decoy`, unmarked, split at its dot
 * into two "names", was stored with 201 and reported valid.
 */
import { tableSourceProblem } from '../dataset-source';

describe('tableSourceProblem', () => {
  it.each([
    'shop.public.orders',
    'public.orders',
    'orders',
    'Sales.Order Lines',
    '"my.db".Sales.Order Lines',
    '"update log".items',
    '"DELETE FROM x".t',
    'public."a;b"',
    'public."select"',
    'updates.daily',
    'set_a.table_b',
  ])('%s is the name of a table', (source) => {
    expect(tableSourceProblem(source)).toBeNull();
  });

  it.each([
    'DELETE FROM shop.decoy',
    'delete from shop.decoy',
    'DROP TABLE public.orders',
    'UPDATE public.orders SET a = 1',
    'TRUNCATE public.orders',
    'update log.items',
    'public.orders; DROP TABLE x',
    'public.orders -- x',
    'public.orders /* x */',
    'read_csv(x).y',
    "public.orders WHERE a = 'b'",
    'public.*',
  ])('%s is refused', (source) => {
    expect(tableSourceProblem(source)).toEqual(expect.any(String));
  });

  it('says nothing of an empty source, which other rules judge', () => {
    expect(tableSourceProblem('')).toBeNull();
    expect(tableSourceProblem(undefined)).toBeNull();
  });
});
