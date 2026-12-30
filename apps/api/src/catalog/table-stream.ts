import type { CatalogTableItem } from './catalog.service';

export interface TableChunk {
  /** In the order the streams are merged in. */
  items: CatalogTableItem[];
  /** Nothing comes after these. */
  last: boolean;
  /** All tables of the stream, when known. */
  total?: number;
}

/**
 * The tables one database (or a whole account) gives to a search, read a chunk
 * at a time (#1342). `next` never rejects: a chunk that
 * could not be read is an empty last one, and its reader keeps the reason.
 */
export class TableStream {
  private readonly tables: CatalogTableItem[] = [];
  private at = 0;
  private ended = false;
  private known: number | undefined;

  constructor(private readonly next: () => Promise<TableChunk>) {}

  /** Reads chunks until there are `count` tables, or all of them; at least one. */
  async readTo(count: number): Promise<void> {
    do {
      const { items, last, total } = await this.next();
      this.tables.push(...items);
      this.ended = last;
      this.known = total;
    } while (!this.ended && this.tables.length < count);
  }

  peek(): CatalogTableItem | undefined {
    return this.tables[this.at];
  }

  shift(): void {
    this.at += 1;
  }

  /** Tables read so far. */
  get read(): number {
    return this.tables.length;
  }

  /** All tables of the stream; null while that is not known. */
  get total(): number | null {
    return this.known ?? (this.ended ? this.tables.length : null);
  }
}

/** The tables of all streams; null while one of them does not know. */
export function totalOf(streams: readonly TableStream[]): number | null {
  return streams.reduce<number | null>((sum, { total }) => (sum === null || total === null ? null : sum + total), 0);
}

/**
 * The tables `from` to `to` (not included) of the streams merged in the order
 * of `compare`, each stream being in that order and read to `to`: that many
 * could all come from one of them.
 */
export function mergeStreams(
  streams: readonly TableStream[],
  compare: (a: CatalogTableItem, b: CatalogTableItem) => number,
  from: number,
  to: number,
): CatalogTableItem[] {
  const out: CatalogTableItem[] = [];
  for (let at = 0; at < to; at++) {
    let first: TableStream | undefined;
    for (const stream of streams) {
      const table = stream.peek();
      if (table && (!first || compare(table, first.peek()!) < 0)) first = stream;
    }
    if (!first) break;
    if (at >= from) out.push(first.peek()!);
    first.shift();
  }
  return out;
}
