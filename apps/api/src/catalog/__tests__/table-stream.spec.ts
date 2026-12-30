import type { CatalogTableItem } from '../catalog.service';
import { comparatorFor } from '../sort-tables';
import { mergeStreams, TableStream, totalOf, type TableChunk } from '../table-stream';

const item = (name: string, connectionId = 'a'): CatalogTableItem => ({
  connectionId,
  connectionName: connectionId,
  dbType: 'postgresql',
  database: 'db',
  schema: 'public',
  name,
  type: 'table',
});

/** A stream that gives these chunks in order; `reads` counts the calls. */
function streamOf(chunks: TableChunk[]) {
  let next = 0;
  const reads = jest.fn(async () => chunks[next++]);
  return { stream: new TableStream(reads), reads };
}

const chunk = (names: string[], last: boolean, total?: number, connectionId = 'a'): TableChunk => ({
  items: names.map((n) => item(n, connectionId)),
  last,
  ...(total === undefined ? {} : { total }),
});

const names = (items: CatalogTableItem[]) => items.map((t) => t.name);

describe('TableStream (#1342)', () => {
  it('reads chunks only until it has enough tables', async () => {
    const { stream, reads } = streamOf([chunk(['a', 'b'], false), chunk(['c', 'd'], false), chunk(['e'], true)]);

    await stream.readTo(3);

    expect(reads).toHaveBeenCalledTimes(2);
    expect(stream.total).toBeNull();
  });

  it('knows its total from the data source before it has ended, and by counting once it has', async () => {
    const told = streamOf([chunk(['a'], false, 40)]);
    const counted = streamOf([chunk(['a'], false), chunk(['b'], true)]);

    await told.stream.readTo(1);
    await counted.stream.readTo(10);

    expect(told.stream.total).toBe(40);
    expect(counted.stream.total).toBe(2);
    expect(totalOf([told.stream, counted.stream])).toBe(42);
  });

  it('has no total over streams while one of them does not know', async () => {
    const known = streamOf([chunk(['a'], true)]);
    const open = streamOf([chunk(['b'], false)]);

    await known.stream.readTo(1);
    await open.stream.readTo(1);

    expect(totalOf([known.stream, open.stream])).toBeNull();
    expect(totalOf([])).toBe(0);
  });

  it('merges streams by name into one window', async () => {
    const one = streamOf([chunk(['alpha', 'delta'], false), chunk(['echo'], true)]);
    const two = streamOf([chunk(['bravo', 'charlie', 'foxtrot'], true, 3, 'b')]);
    await Promise.all([one.stream.readTo(5), two.stream.readTo(5)]);

    expect(names(mergeStreams([one.stream, two.stream], comparatorFor('name'), 1, 4))).toEqual(['bravo', 'charlie', 'delta']);
  });

  it('stops where every stream is used up', async () => {
    const one = streamOf([chunk(['a'], true)]);
    const none = streamOf([chunk([], true)]);
    await Promise.all([one.stream.readTo(100), none.stream.readTo(100)]);

    expect(names(mergeStreams([one.stream, none.stream], comparatorFor('name'), 0, 100))).toEqual(['a']);
  });
});
