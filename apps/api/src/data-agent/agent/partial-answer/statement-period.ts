/**
 * Whether the SQL keeps to a period the question asks for (BF.6, mode `on`).
 * The models may mark a period as not essential and leave it out, and no
 * sentence would say so: the question is then refused. Pure.
 *
 * It does not check that the period is the right one: when something else is
 * left out, `filtersOnlyWhatIsKnown` does.
 */
import { load } from 'js-yaml';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { tokenize } from '../../../ontologies/grounding/lexical';
import { readStatement, type SqlDialect } from '../../../common/sql/sql-analysis';
import { groupedBy } from './calculations';
import { conditionsOf, STEP_VALUE } from './left-out-filter';
import { isUnitOfTime } from './partial-answer';
import { readRelations } from './statement-nodes';

const DATE_NAMES = new Set(
  tokenize('date day week month quarter year time timestamp datetime fecha dia semana mes trimestre ano anio').filter((w) => w.length > 1),
);
const DATE_TYPE = /\b(?:small)?(?:date|time|datetime|timestamp)/i;

/** "order_date", "placedAt" */
const saysDate = (column: string): boolean => {
  const own = tokenize(column);
  return own.some((w) => DATE_NAMES.has(w)) || (own.length > 1 && ['at', 'on'].includes(own[own.length - 1]));
};

/** The columns the semantic model calls a time. */
function timeFields(pack: Pick<ContextPack, 'datasets'> | null | undefined): Set<string> {
  const names = (pack?.datasets ?? []).flatMap((d) => {
    try {
      const doc = load(d.yaml) as any;
      const fields: any[] = Array.isArray(doc?.fields) ? doc.fields : [];
      return fields.filter((f) => typeof f?.name === 'string' && (f.dimension?.is_time === true || DATE_TYPE.test(String(f.ai_context?.data_type ?? '')))).map((f) => f.name.toLowerCase() as string);
    } catch {
      return [];
    }
  });
  return new Set(names);
}

/**
 * True when one of the statements has a date in a condition for each period,
 * or, for a unit of time alone ("by month"), groups by a date. A statement
 * that cannot be read has none.
 */
export function keepsToAPeriod(
  statements: ReadonlyArray<{ sql: string; dialect: SqlDialect | null }>,
  periods: readonly string[],
  { pack, today }: { pack: Pick<ContextPack, 'datasets'> | null | undefined; today?: string },
): boolean {
  const times = timeFields(pack);
  const isDate = (column: string) => times.has(column.toLowerCase()) || saysDate(column);
  const filters = statements.some(({ sql, dialect }) =>
    (conditionsOf(sql, dialect, { today }) ?? []).some((c) => ['text', 'number', 'day', 'interval'].includes(c.kind) && (c.part !== undefined || c.columns.some(isDate))),
  );
  if (filters) return true;
  return periods.every(isUnitOfTime) && statements.some(({ sql, dialect }) => {
    const read = dialect ? readStatement(sql.replace(STEP_VALUE, 'NULL'), dialect) : null;
    return read?.state === 'agreed' && groupedBy(read.root, readRelations(read.root)).some(isDate);
  });
}
