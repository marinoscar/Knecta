/** How large the run of a selection is, as far as the column counts are known (#1340). */
import { useEffect, useRef } from 'react';
import { resolveCatalogTables } from '../../../services/catalog';
import type { MeasureScope } from '../context/useContextMeasure';
import { schemaKey, type SelectedTable, type TableSelection } from './useTableSelection';

/** A draft holds the names of its tables only: at most this many schemas are read again for their column counts. */
const MAX_SCHEMAS_READ = 20;

export interface RunSize {
  tables: number;
  columns: number;
  /** Tables whose columns are not counted. */
  uncounted: number;
  /** For the figures per run of the context; undefined while they would be wrong. */
  scope: MeasureScope | undefined;
}

export function runSizeOf(selection: TableSelection): RunSize {
  const tables = [...selection.tables.values()];
  const columns = tables.reduce((sum, t) => sum + (t.columnCount ?? 0), 0);
  const uncounted = tables.filter((t) => t.columnCount === undefined).length;
  return { tables: tables.length, columns, uncounted, scope: tables.length > 0 && uncounted === 0 ? { tables: tables.length, columns } : undefined };
}

/** Reads the column counts a resumed draft lacks, once. What cannot be read stays "not known". */
export function useColumnCounts(selection: TableSelection): void {
  const { learn } = selection;
  const missing = useRef<SelectedTable[]>([]);
  missing.current = [...selection.tables.values()].filter((t) => t.columnCount === undefined);
  useEffect(() => {
    let live = true;
    const schemas = new Map(missing.current.map((t) => [schemaKey(t.connectionId, t.database, t.schema), t]));
    void (async () => {
      for (const { connectionId, database, schema } of [...schemas.values()].slice(0, MAX_SCHEMAS_READ)) {
        const found = await resolveCatalogTables({ connectionIds: [connectionId], database, schema }).catch(() => null);
        if (!live) return;
        if (found) learn(found.items);
      }
    })();
    return () => {
      live = false;
    };
  }, [learn]);
}
