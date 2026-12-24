import type { KeyColumn, KeyColumnKind } from '../../../discovery/key-read-sql';
import { sqlIdentifier } from '../../../connections/drivers/duckdb.util';
import type { StepResultData } from '../types';
import { checkCombineJoins } from './check-combine-joins';
import { buildCombinePrompt, inferColumnType, runLockedCombine, uniqueColumnNames, type CombineTable, type LockedCombineDeps, type LockedCombineOutcome } from './locked-combine';
import type { ColumnKind, ShapeTable } from './select-shape';
import { partTable, type CombineLink, type CombineLinkCounts, type StepCombine } from './types';

/**
 * The combine of an answer over several connections (#649): the complete
 * results of one step per connection, joined in DuckDB on the keys of the
 * declared relationships between them, and on nothing else.
 *
 * Keys are compared as the check of the relationship compares them
 * (`discovery/key-read-sql.ts`). Numbers of both sides get one scale first,
 * so 2.5 and 2.50 are one key; what cannot be compared exactly is refused.
 */

export interface CombinePart {
  stepId: number;
  description: string;
  data: StepResultData;
  /** Kind per output column of the query (`checkPart`). */
  kinds: ReadonlyMap<string, ColumnKind>;
  /** Whether the query leaves rows out (`checkPart`). */
  filtered: boolean;
}

export interface LinkedCombineRequest {
  combine: StepCombine;
  parts: CombinePart[];
  question: string;
  queryId: string;
  rowCap: number;
  /** One more check of the statement: the violation in words, or null. */
  check?: (sql: string) => string | null;
}

export type LinkedCombineOutcome = LockedCombineOutcome & {
  /** How the keys matched; absent when the tables were not loaded. */
  links?: CombineLinkCounts[];
};

const RULES = [
  'Read every table. The rows of one table are matched to the other by their join key only; two tables that are not joined may be compared through scalar subqueries that each return one row.',
  'A join repeats the row of a table for every row that matches it. Before a figure of a table is summed, counted or averaged, aggregate the OTHER table to one row per join key in a CTE when it has several rows per key.',
  'Averages and ratios are computed here, from sums and counts. Never sum or average an average, a ratio or a distinct count.',
  'Use explicit JOIN ... ON with table aliases on every column. No CROSS JOIN, comma join, NATURAL JOIN, USING of other columns, GROUP BY ALL, QUALIFY or correlated subquery.',
  'Use LEFT JOIN when rows without a match belong in the answer (a total, a count of all rows), and show them as their own group rather than dropping them.',
];

export async function runLinkedCombine(req: LinkedCombineRequest, deps: LockedCombineDeps): Promise<LinkedCombineOutcome> {
  const tables = new Map<number, CombineTable>(
    req.parts.map((p) => [p.stepId, { name: partTable(p.stepId), text: p.description, data: p.data, keys: [], columnTypes: {} }]),
  );
  // A cut result is reported as such, before its keys are looked at
  if (!req.parts.some((p) => p.data.truncated)) {
    for (const link of req.combine.links) {
      const problem = addLinkKeys(link, tables);
      if (problem) return { data: null, query: null, error: problem };
    }
  }

  let counts: CombineLinkCounts[] | undefined;
  let shapes: ShapeTable[] = [];
  const outcome = await runLockedCombine(
    {
      tables: [...tables.values()],
      rowCap: req.rowCap,
      question: req.question,
      queryId: req.queryId,
      prompt: (described) => buildCombinePrompt(described, RULES),
      inspect: async (session, described) => {
        const read = async (sql: string) => ((await session.query(sql)).rows[0] ?? []).map(Number);
        const found: CombineLinkCounts[] = [];
        for (const link of req.combine.links) {
          const toFiltered = req.parts.find((p) => p.stepId === link.to.stepId)!.filtered;
          found.push({ ...countsOf(link, await read(linkCountsSql(link))), toFiltered });
        }
        // Only when complete: a read that fails leaves no counts behind
        counts = found;
        shapes = [];
        for (const table of described) {
          const kinds = req.parts.find((p) => partTable(p.stepId) === table.name)!.kinds;
          const unique: string[] = [];
          for (const key of table.keys ?? []) {
            const [present, distinct] = await read(`SELECT COUNT(${sqlIdentifier(key.name)}), COUNT(DISTINCT ${sqlIdentifier(key.name)}) FROM ${sqlIdentifier(table.name)}`);
            if (present === distinct) unique.push(key.name);
          }
          shapes.push({ name: table.name, columns: table.columns.map((c) => ({ name: c.name, kind: kinds.get(c.name.toLowerCase()) ?? 'raw' })), unique });
        }
      },
      check: (sql) => checkCombineJoins(sql, shapes, req.combine.links) ?? req.check?.(sql) ?? null,
    },
    deps,
  );
  return { ...outcome, ...(counts ? { links: counts } : {}) };
}

/** Distinct keys per side, those on both, and the rows of the many side without a partner. */
function linkCountsSql(link: CombineLink): string {
  const key = sqlIdentifier(link.name);
  const from = sqlIdentifier(partTable(link.from.stepId));
  const to = sqlIdentifier(partTable(link.to.stepId));
  const matched = `${key} IN (SELECT ${key} FROM ${to} WHERE ${key} IS NOT NULL)`;
  return (
    `SELECT COUNT(DISTINCT ${key}), (SELECT COUNT(DISTINCT ${key}) FROM ${to}), COUNT(DISTINCT CASE WHEN ${matched} THEN ${key} END), ` +
    `COUNT(CASE WHEN ${key} IS NULL OR NOT ${matched} THEN 1 END) FROM ${from}`
  );
}

const countsOf = (link: CombineLink, [fromKeys, toKeys, matchedKeys, unmatchedRows]: number[]): CombineLinkCounts => ({
  relationship: link.relationship,
  from: link.from.dataset,
  to: link.to.dataset,
  fromKeys,
  toKeys,
  matchedKeys,
  unmatchedRows,
});

// ─── Keys ───

const NUMBER_TEXT = /^-?\d+(?:\.(\d+))?$/;
const MAX_SCALE = 18;

/** Adds the key of a link to the tables of its two sides; the reason in words when its columns cannot be compared. */
function addLinkKeys(link: CombineLink, tables: Map<number, CombineTable>): string | null {
  const columns = [link.from, link.to].map((side) => {
    const table = tables.get(side.stepId);
    if (!table) return null;
    const names = uniqueColumnNames(table.data.columns);
    return side.aliases.map((alias, i) => {
      const at = names.findIndex((n) => n.toLowerCase() === alias.toLowerCase());
      return at < 0 ? null : { name: names[at], values: table.data.rows.map((r) => r[at]).filter((v) => v !== null && v !== undefined), kind: side.kinds[i], table };
    });
  });
  const between = `${link.from.dataset} and ${link.to.dataset}`;
  const [from, to] = columns;
  if (!from || !to || from.includes(null) || to.includes(null)) return `a result has no key column for the relationship "${link.relationship}"`;

  const keys: [KeyColumn[], KeyColumn[]] = [[], []];
  for (let i = 0; i < from.length; i++) {
    const pair = [from[i]!, to[i]!];
    const own = pair.map((c) => c.kind ?? kindOf(c.values));
    // A side without a value or a declared type is what the other one is
    const kinds = own.map((k, j) => k ?? own[1 - j] ?? 'text');
    if (kinds.includes('unknown')) return `the key columns of ${between} hold values that are neither numbers nor text, so they cannot be matched`;
    const scales = pair.map((c, j) => (kinds[j] === 'text' ? null : scaleOf(c.values)));
    if (scales.includes(-1)) return `the key columns of ${between} hold numbers that cannot be compared exactly`;
    const scale = Math.max(...scales.map((s) => s ?? 0));
    if (scale > 0 && kinds.includes('text')) return `the keys of ${between} are text on one side and numbers with a fraction on the other, so they cannot be matched exactly`;
    pair.forEach((c, j) => {
      const text = kinds[j] === 'text';
      c.table.columnTypes = { ...c.table.columnTypes, [c.name.toLowerCase()]: text ? 'VARCHAR' : `DECIMAL(38,${scale})` };
      keys[j].push({ name: c.name, kind: text ? 'text' : 'decimal' });
    });
  }
  tables.get(link.from.stepId)!.keys!.push({ name: link.name, columns: keys[0] });
  tables.get(link.to.stepId)!.keys!.push({ name: link.name, columns: keys[1] });
  return null;
}

/** The kind of a key column whose type the model does not declare; null without a value. */
function kindOf(values: unknown[]): KeyColumnKind | 'unknown' | null {
  if (values.length === 0) return null;
  const type = inferColumnType(values);
  if (type === 'VARCHAR') return 'text';
  return type === 'BIGINT' || type === 'DOUBLE' || type.startsWith('DECIMAL') ? 'decimal' : 'unknown';
}

/** Digits after the point that the values need; -1 when one is no exact number. */
function scaleOf(values: unknown[]): number {
  let scale = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v)) return -1;
    const m = typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string' ? NUMBER_TEXT.exec(String(v).trim()) : null;
    if (!m) return -1;
    scale = Math.max(scale, (m[1] ?? '').replace(/0+$/, '').length);
    if (scale > MAX_SCALE || String(v).replace(/\D/g, '').length > 38) return -1;
  }
  // The integer part must fit next to the fraction
  return values.some((v) => String(v).replace('-', '').split('.')[0].length + scale > 38) ? -1 : scale;
}
