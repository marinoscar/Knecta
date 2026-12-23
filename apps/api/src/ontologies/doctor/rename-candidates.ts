/**
 * OD.4 (#572), design record 6.6: which live columns may be a removed column
 * under a new name. Pure; names and types only. Always a suggestion.
 */
import type { ColumnInfo } from '../../connections/drivers/driver.interface';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { fieldColumn } from '../../semantic-models/regeneration/merge-regeneration';
import { modelTables } from '../../semantic-models/regeneration/schema-drift';
import { classifyTypeChange } from '../../semantic-models/catalog/type-compatibility';
import { rankByCloseness } from '../business/business-validator';

/**
 * Per `schema.table` (lower case), the columns the model's fields read, in lower
 * case. Two datasets on one table share a set. A computed field names no single
 * column and adds nothing, nor does a dataset in `notRead` (another source).
 */
export function modelColumnsByTable(doc: unknown, notRead?: ReadonlySet<string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!definitionOf(doc)) return out;
  for (const t of modelTables(doc, notRead)) {
    const columns = out.get(t.table) ?? new Set<string>();
    for (const f of t.fields) {
      const column = fieldColumn(f);
      if (column) columns.add(column);
    }
    out.set(t.table, columns);
  }
  return out;
}

/**
 * Columns of the same table that no field uses and whose type is compatible
 * with the removed column's stored type, closest name first (then by name).
 * No stored type: no candidates, since compatibility cannot be shown.
 */
export function renameCandidates(
  removed: { column: string; dataType: string | null | undefined },
  liveColumns: readonly ColumnInfo[],
  modelColumns: ReadonlySet<string>,
): string[] {
  const free = liveColumns
    .filter((c) => !modelColumns.has(c.name.toLowerCase()) && classifyTypeChange(removed.dataType, c) === 'compatible')
    .map((c) => c.name)
    .sort();
  return rankByCloseness(removed.column, free).map((c) => c.name);
}
