/**
 * The joins of a statement (#1346): equalities between a column of one
 * selected table and a column of another that stand in an ON or a WHERE and
 * are joined by AND, and the columns of a USING. A correlated subquery
 * (`WHERE o.customer_id = c.customer_id`) relates two tables the same way.
 *
 * Left out: a condition below OR or NOT, another operator than `=`, a column
 * inside a function, a side that is no single table column, a table joined to
 * itself. Pure.
 */
import { claimTable, tableId, byText, type StatementClaim } from '../claims';
import { tracedSide } from '../conditions';
import type { StatementReading, StatementSource, TracedColumn } from '../read-statement';

interface Side {
  source: StatementSource;
  traced: TracedColumn;
}

export function extractJoins(statement: StatementReading): StatementClaim[] {
  const claims: StatementClaim[] = [];
  for (const select of statement.selects) {
    // One join per pair of places in the FROM list: a table joined twice under two names is two joins
    const joins: Array<{ a: Side; b: Side; pairs: Array<[string, string]> }> = [];
    const add = (left: Side | null, right: Side | null) => {
      if (!left || !right || left.source === right.source || left.traced.table === right.traced.table) return;
      const [a, b] = byText(tableId(claimTable(left.traced.table)), tableId(claimTable(right.traced.table))) < 0 ? [left, right] : [right, left];
      const same = (x: Side, y: Side) => x.source === y.source && x.traced.table === y.traced.table;
      let join = joins.find((j) => same(j.a, a) && same(j.b, b));
      if (!join) joins.push((join = { a, b, pairs: [] }));
      const pair: [string, string] = [a.traced.column.name, b.traced.column.name];
      if (!join.pairs.some((p) => p[0] === pair[0] && p[1] === pair[1])) join.pairs.push(pair);
    };

    for (const node of select.conditions) {
      if (node?.type === 'binary_expr' && node.operator === '=') add(tracedSide(node.left, select, statement), tracedSide(node.right, select, statement));
    }
    for (const { column, right, left } of select.usings) add(sideIn(statement, left, column), sideIn(statement, [right], column));

    for (const { a, b, pairs } of joins) {
      pairs.sort((x, y) => byText(JSON.stringify(x), JSON.stringify(y)));
      claims.push({
        kind: 'join',
        subject: { tables: [claimTable(a.traced.table, pairs.map((p) => p[0])), claimTable(b.traced.table, pairs.map((p) => p[1]))] },
        expression: null,
        alias: null,
        filters: [],
      });
    }
  }
  return claims;
}

/** The column in the only one of some sources that has it. */
function sideIn(statement: StatementReading, sources: StatementSource[], column: string): Side | null {
  const found = statement.resolveIn(sources, column);
  return found?.traced ? { source: found.source, traced: found.traced } : null;
}
