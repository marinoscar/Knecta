/**
 * Whether a finding's statement sorts its rows (#960;
 * docs/specs/DATA_AGENT_RESEARCH.md section 2, "Report as built").
 *
 * The report may call the first row of a result "largest" or "top" only when
 * the statement that returned the rows has an ORDER BY of its own. Read from
 * the parsed statement, never from its text; a statement no grammar reads is
 * not ordered. Pure: no I/O, no logging (the SQL can hold filter literals).
 */
import { parseSelect, SQL_PARSER_GRAMMARS, type SqlDialect } from '../../../../common/sql/sql-analysis';

const hasItems = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

/** The outermost statement of a parsed SELECT has an ORDER BY. */
function rootIsOrdered(root: any): boolean {
  if (!root || typeof root !== 'object') return false;
  if (!root._next) return hasItems(root.orderby);
  // A set operation (UNION ...): only an ORDER BY of the whole statement counts, never one of a branch in
  // parentheses. The parser puts it on the root (`_orderby`) when the branches are in parentheses, else on
  // the last branch, whose own ORDER BY would need parentheses.
  if (hasItems(root._orderby)) return true;
  let last = root;
  for (let i = 0; last._next && i < 1000; i++) last = last._next;
  return !last.parentheses_symbol && hasItems(last.orderby);
}

/**
 * True when the outermost statement of `sql` has an ORDER BY. An ORDER BY
 * inside a CTE, a derived table or a window does not count. With no known
 * dialect every grammar is tried: one that reads the statement is enough.
 * False when the statement cannot be parsed.
 */
export function statementIsOrdered(sql: string | null | undefined, dialect: SqlDialect | null | undefined): boolean {
  if (typeof sql !== 'string' || !sql.trim()) return false;
  const dialects = dialect && SQL_PARSER_GRAMMARS[dialect] ? [dialect] : (Object.keys(SQL_PARSER_GRAMMARS) as SqlDialect[]);
  for (const d of dialects) {
    try {
      const statement = parseSelect(sql, d);
      if (statement.parsed) return rootIsOrdered(statement.root);
    } catch {
      // Not read by this grammar
    }
  }
  return false;
}
