import { parseSelect } from '../../../common/sql/sql-analysis';
import { ShapeProblem, selectShape, type ShapeTable } from './select-shape';
import type { CombineLink } from './types';

/**
 * The join check of a combine over several connections (#649), the
 * counterpart of `checkAllQueryJoins` for the statement that runs in memory.
 * Every table is read and joined only on the key of a declared, usable
 * relationship, and no figure counts a row twice. Fails closed: a statement
 * that cannot be followed is refused.
 *
 * Returns the violation in words (table and column names only), or null.
 */
export function checkCombineJoins(sql: string, tables: readonly ShapeTable[], links: readonly CombineLink[]): string | null {
  const parsed = parseSelect(sql, 'duckdb');
  if (!parsed.parsed) {
    return 'the joins of the statement could not be checked. Use plain SQL: explicit JOIN ... ON, GROUP BY with its columns, no GROUP BY ALL, no QUALIFY';
  }
  try {
    const { read } = selectShape(parsed.root, tables, { links });
    const unread = tables.filter((t) => !read.has(t.name)).map((t) => t.name);
    return unread.length > 0 ? `the statement does not read ${unread.join(', ')}; the answer needs every table` : null;
  } catch (err) {
    if (err instanceof ShapeProblem) return err.message;
    return 'the joins of the statement could not be checked; write it in plain SQL';
  }
}
