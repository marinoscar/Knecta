import type { CatalogTableItem } from './catalog.service';

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** By name without letter case, then by what makes a table unique: a total order, so pages neither repeat nor skip a table. */
function byName(a: CatalogTableItem, b: CatalogTableItem): number {
  return (
    compare(a.name.toLowerCase(), b.name.toLowerCase()) ||
    compare(a.name, b.name) ||
    compare(a.connectionName, b.connectionName) ||
    compare(a.connectionId, b.connectionId) ||
    compare(a.database, b.database) ||
    compare(a.schema, b.schema)
  );
}

/** Most rows first; a table without an estimate comes last. Equal estimates go by name. */
function byRows(a: CatalogTableItem, b: CatalogTableItem): number {
  return (b.rowCountEstimate ?? -1) - (a.rowCountEstimate ?? -1) || byName(a, b);
}

/** The order of `sort`. Plain comparisons, not locale-aware: the same on every server. */
export function comparatorFor(sort: 'name' | 'rows'): (a: CatalogTableItem, b: CatalogTableItem) => number {
  return sort === 'rows' ? byRows : byName;
}
