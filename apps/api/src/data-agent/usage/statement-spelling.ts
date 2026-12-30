import { Parser } from 'node-sql-parser';
import { STANDARD_RULES, tokenizeSql } from '../../connections/drivers/read-only-sql';
import { ident, isColumnRef, isSelect, subqueryAst } from '../../common/sql/sql-analysis';
import { aliasRefs, isWordIn } from './read-grouping';
import { fromItems, isWritten, nodesOf } from '../../common/sql/sql-nodes';

/**
 * A statement written without the names its author chose (#1094): the alias
 * of a table, of a derived table and of a result column, and the name of a
 * CTE. `product AS p`, `product p` and `product` are one statement, and so are
 * `p.color`, `product.color` and, with one table to read, `color`.
 *
 * The parsed statement is renamed and written again by the parser. What the
 * calculation is does not change: no expression is reordered or rewritten, so
 * `COUNT(*)` and `COUNT(id)` stay two statements. Null when the statement
 * cannot be read, or cannot be renamed one way only: its fingerprint is then
 * that of its text. Pure, for the fingerprint only; it never throws.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "The SQL fingerprint".
 */
export interface StatementSpelling {
  /** The statement with its names replaced, as the parser writes it. */
  sql: string;
  /** Quoted names that are not their unquoted form (`"Color"`), sorted: the parser does not keep the quotes of every name. */
  quoted: string[];
  /** Which use of each such name is the quoted one: `Color#2`, in reading order. */
  places: string[];
}

export function withoutChosenNames(sql: string): StatementSpelling | null {
  try {
    return rename(sql);
  } catch {
    return null;
  }
}

/** Grammars in a fixed order: the fingerprint of a statement must not depend on who asks for it. */
const GRAMMARS = ['postgresql', 'snowflake', 'mysql', 'transactsql', 'hive', 'bigquery'];
const TABLE = 'u_t';
const CTE = 'u_w';
/** A statement that already holds such a name is left as written. */
const OURS = /\bu_[tw]\d/i;

let parser: Parser | null = null;
const getParser = (): Parser => (parser ??= new Parser());

function rename(sql: string): StatementSpelling | null {
  if (typeof sql !== 'string' || !sql.trim() || OURS.test(sql)) return null;
  const before = wordsOf(sql);
  if (!before) return null;
  for (const database of GRAMMARS) {
    let root: any;
    try {
      const ast: any = getParser().astify(sql, { database });
      const statements = (Array.isArray(ast) ? ast : [ast]).filter((s) => s && typeof s === 'object');
      if (statements.length !== 1 || !isSelect(statements[0])) return null;
      root = statements[0];
    } catch {
      continue;
    }
    const renamer = new Renamer();
    renamer.select(root, null, new Map(), true);
    if (readsAWordAsAName(sql, renamer)) return null;
    const written = getParser().sqlify(root, { database });
    const after = wordsOf(written);
    if (!after || !keepsEveryWord(before, after, renamer.left)) return null;
    return { sql: written, ...quotedNames(sql, renamer) };
  }
  return null;
}

class CannotRename extends Error {}
const stop = (): never => {
  throw new CannotRename();
};

const lower = (name: string | null | undefined): string | null => (typeof name === 'string' ? name.toLowerCase() : null);
const list = (value: any): any[] => (Array.isArray(value) ? value : []);
/** A total or a window: what is calculated over rows. */
const overRows = (node: any): boolean => node?.type === 'aggr_func' || node?.type === 'window_func' || isWritten(node?.over);
const columnOf = (ref: any): string | null => lower(ident(ref.column));

interface Scope {
  /** The name each FROM item is called by, to the name it gets. */
  items: Map<string, string>;
  parent: Scope | null;
}

class Renamer {
  /** Names a person chose, as written: they are not in the fingerprint. */
  readonly chosen = new Set<string>();
  /** Words the renamed statement may lack, in lower case. */
  readonly left = new Set<string>();
  /** The names given to FROM items and to result columns, once each time, in lower case. */
  readonly itemNames: string[] = [];
  readonly outputNames: string[] = [];
  /** Result names that something read. */
  readonly referenced = new Set<string>();
  private count = 0;

  /** `ctes` holds the CTEs the SELECT can read, by name in lower case. */
  select(select: any, parent: Scope | null, ctes: ReadonlyMap<string, string>, top: boolean): void {
    const visible = new Map(ctes);
    const bodies = new Set<any>();
    for (const cte of Array.isArray(select.with) ? select.with : []) {
      const name = ident(cte.name) || stop();
      const body = subqueryAst(cte.stmt) ?? subqueryAst(cte) ?? stop();
      if (!cte.name || typeof cte.name !== 'object') stop();
      const given = `${CTE}${++this.count}`;
      // Only a recursive CTE reads itself: in any other, its name is a table
      if (isWritten(cte.recursive) || isWritten(select.with[0]?.recursive)) visible.set(lower(name)!, given);
      this.select(body, null, visible, false);
      visible.set(lower(name)!, given);
      bodies.add(body);
      this.forget(name);
      cte.name.value = given;
    }

    const scope: Scope = { items: new Map(), parent };
    for (const item of fromItems(select)) {
      const table = typeof item.table === 'string' && !item.expr ? item.table : null;
      // Brackets around joins are no item, and neither is DUAL
      if (item.expr?.type === 'tables' || (!table && !item.expr)) continue;
      const alias = ident(item.as);
      const called = lower(alias ?? table);
      const given = `${TABLE}${++this.count}`;
      if (called) {
        if (scope.items.has(called)) stop();
        scope.items.set(called, given);
      }
      if (alias) {
        this.forget(alias);
        this.itemNames.push(alias.toLowerCase());
      }
      if (table) {
        // `product.color` loses the word `product`
        this.left.add(table.toLowerCase());
        const cte = !isWritten(item.db) && !isWritten(item.schema) ? visible.get(table.toLowerCase()) : undefined;
        if (cte) item.table = cte;
      }
      item.as = given;
    }

    this.outputs(select, top && !select._next && !isWritten(select.set_op));

    const isWord = isWordIn(select);
    for (const ref of nodesOf(Object.values(select), isColumnRef, true)) {
      if (isWritten(ref.schema) || isWritten(ref.db) || isWritten(ref.catalog)) stop();
      const qualifier = lower(ident(ref.table));
      if (qualifier) {
        const given = find(scope, qualifier);
        if (given) ref.table = given;
      } else if (scope.items.size === 1 && fromItems(select).length === 1 && columnOf(ref) !== '*' && !isWord(ref)) {
        // One item to read: the column can only be its own, or the statement would not run without the qualifier
        ref.table = [...scope.items.values()][0];
      }
    }

    for (const inner of selectsBelow(select)) if (!bodies.has(inner)) this.select(inner, scope, visible, false);
  }

  /**
   * The names of the result columns. A reference to one (`ORDER BY total`) is
   * replaced by what it names, and so is its number; the names of the final result
   * are then left out.
   */
  private outputs(select: any, final: boolean): void {
    const columns: any[] = Array.isArray(select.columns) ? select.columns : [];
    const named = columns.filter((c) => c && typeof c === 'object' && ident(c.as));
    const own = nodesOf(Object.values(select), isColumnRef, true);
    const references = new Set(aliasRefs(select));
    const inOrder = new Set(nodesOf([select.orderby], isColumnRef, true));
    const groupKeys = list(select.groupby?.columns ?? select.groupby);
    const orderKeys = new Set(list(select.orderby).map((o) => o?.expr));
    /** References inside a calculation over rows: such a name can also be a column of a table. */
    const calculated = new Set(nodesOf(nodesOf([select.having, select.qualify, select.orderby], overRows, true), isColumnRef, true));
    const inQualify = new Set(nodesOf([select.qualify], isColumnRef, true));
    const inGroupBy = new Set(nodesOf([select.groupby], isColumnRef, true));
    const inHaving = new Set(nodesOf([select.having], isColumnRef, true));
    const exprOf = new Map(named.map((c) => [lower(ident(c.as))!, c.expr]));
    const namesIn = (nodes: any[]): Set<string | null> => new Set(nodesOf(nodes, isColumnRef, true).map(columnOf));

    for (const column of named) {
      const name = lower(ident(column.as))!;
      this.outputNames.push(name);
      const inside = new Set(nodesOf([column.expr], isColumnRef, true));
      // `color AS color`: the name and the column are one thing
      const itself = isColumnRef(column.expr) && columnOf(column.expr) === name;
      const real = own.filter((ref) => !references.has(ref) && columnOf(ref) === name);
      const mine = [...references].filter((ref) => columnOf(ref) === name);
      if (named.filter((c) => lower(ident(c.as)) === name).length > 1 && (mine.length > 0 || final)) stop();
      // A column of that name too: GROUP BY reads the column in one engine and the result in another
      if (!itself && real.length > 0 && mine.some((ref) => !inOrder.has(ref))) stop();
      // Another item may read the name (`a + 1 AS b, b * 2`): without it, `b` would be a column
      if (final && !itself && real.some((ref) => !inside.has(ref) && !ident(ref.table))) stop();
      if (!itself) {
        for (const ref of mine) {
          // Without the tables, a name can be a column of one. It is the result column only where a column could not stand:
          if (calculated.has(ref) || inQualify.has(ref)) stop();
          // ORDER BY reads a name alone as the result, and a name in an expression as a column
          if (inOrder.has(ref) && !orderKeys.has(ref)) stop();
          if (inGroupBy.has(ref)) {
            // No one groups by a total: the name is a column of the table
            if (!groupKeys.includes(ref) || nodesOf([column.expr], overRows).length > 0 || inside.size === 0) stop();
            // Grouped by a column of that name, the result expression would need another key to stand on
            const others = groupKeys.filter((key) => key !== ref).map((key) => (references.has(key) ? exprOf.get(columnOf(key)!) : key));
            const covered = namesIn(others);
            if ([...namesIn([column.expr])].some((n) => covered.has(n))) stop();
          }
          // HAVING: a column would have to be a key, and a key of that name is the case above
          if (inHaving.has(ref) && real.length > 0) stop();
        }
      }
      for (const ref of mine) {
        for (const key of Object.keys(ref)) delete ref[key];
        Object.assign(ref, structuredClone(column.expr));
      }
      if (mine.length > 0) {
        this.left.add(name);
        this.referenced.add(name);
      }
    }
    // `GROUP BY 1` names a result column too; after a set operation the number is of the whole result
    if (!select._next && !isWritten(select.set_op)) {
      const keys = [...list(select.groupby?.columns ?? select.groupby), ...list(select.orderby)];
      for (const holder of keys) {
        const key = holder?.type === 'number' ? holder : holder?.expr;
        const at = key?.type === 'number' && Number.isInteger(key.value) ? columns[key.value - 1] : undefined;
        if (!at?.expr || nodesOf([at.expr], (n) => n.type === 'star' || n.column === '*').length > 0) continue;
        this.left.add(` ${key.value}`);
        for (const part of Object.keys(key)) delete key[part];
        Object.assign(key, structuredClone(at.expr));
      }
    }
    if (!final) return;
    for (const column of named) {
      this.forget(ident(column.as)!);
      column.as = null;
    }
  }

  private forget(name: string): void {
    this.chosen.add(name);
    this.left.add(name.toLowerCase());
  }
}

function find(scope: Scope | null, called: string): string | null {
  for (let at = scope; at; at = at.parent) {
    const given = at.items.get(called);
    if (given) return given;
  }
  return null;
}

/** The SELECTs directly below one: those of its subqueries, derived tables, CTEs and set operations. */
function selectsBelow(select: any): any[] {
  const out: any[] = [];
  const seen = new Set<any>();
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (isSelect(node)) {
      out.push(node);
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  for (const value of Object.values(select)) walk(value);
  return out;
}

// ─── What the parser wrote ───

const RULES = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };
/** Words the parser leaves out or writes otherwise, none of which says what is computed. */
const SAID_OTHERWISE = new Set(['as', 'outer', 'inner', 'asc']);

/** How often each word, name and literal occurs; null when the text has no one reading. */
function wordsOf(sql: string): Map<string, number> | null {
  let tokens;
  try {
    tokens = tokenizeSql(sql, RULES);
  } catch {
    return null;
  }
  const counts = new Map<string, number>();
  const add = (word: string) => counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const token of tokens) {
    if (token.type === 'word') add(token.value.toLowerCase());
    else if (token.type === 'quoted_identifier') add(token.value.slice(1, -1).toLowerCase());
    else if (token.type === 'string' || token.type === 'number') add(` ${token.value}`);
  }
  return counts;
}

/**
 * The parser is not trusted to keep everything it reads: a word, a name or a
 * literal of the statement that the written one has less often means
 * something was lost, and the statement keeps the fingerprint of its text.
 */
function keepsEveryWord(before: Map<string, number>, after: Map<string, number>, left: ReadonlySet<string>): boolean {
  for (const [word, count] of before) {
    if (!left.has(word) && !SAID_OTHERWISE.has(word) && (after.get(word) ?? 0) < count) return false;
  }
  return true;
}

/**
 * Words of SQL that a grammar which does not know them reads as the name of
 * what stands before them: `product CROSS JOIN …` as a table called `cross`,
 * `color ISNULL` as a column called `isnull`. The list cannot be whole, so it
 * is only one of the checks of `readsAWordAsAName`.
 */
const WORDS = new Set(
  (
    'cross natural semi anti asof positional inner left right full outer lateral join straight_join apply global any all ' +
    'on using where group having qualify window order limit offset fetch union intersect except minus for with ' +
    'tablesample sample pivot unpivot match_recognize final only partition connect start prior at before changes ' +
    'isnull notnull is not null and or in like ilike rlike regexp between similar escape collate over filter within ' +
    'ignore respect nulls first last asc desc rows range groups preceding following unbounded current row ' +
    'select from as by case when then else end distinct exists true false unknown into values table set'
  ).split(' '),
);

/**
 * Whether a name the grammar read may be a word of the statement instead (#1094).
 * A name given with `AS` is a name. One given without it is trusted only for a
 * FROM item, when it is no word of SQL, and when it either qualifies a column
 * or is not followed by `JOIN` or a bracket: `product p JOIN …`.
 */
function readsAWordAsAName(sql: string, renamer: Renamer): boolean {
  const tokens = tokenizeSql(sql, RULES).filter((t) => t.type !== 'comment');
  const nameAt = (i: number): string | null => {
    const t = tokens[i];
    return t?.type === 'word' ? t.value.toLowerCase() : t?.type === 'quoted_identifier' ? t.value.slice(1, -1).toLowerCase() : null;
  };
  const isWord = (i: number, word: string): boolean => tokens[i]?.type === 'word' && tokens[i].value.toUpperCase() === word;
  const places = (name: string): number[] => tokens.flatMap((_t, i) => (nameAt(i) === name ? [i] : []));
  const given = (name: string): number => places(name).filter((i) => isWord(i - 1, 'AS')).length;
  const times = (names: string[], name: string): number => names.filter((n) => n === name).length;

  for (const name of new Set([...renamer.outputNames, ...renamer.itemNames])) {
    const outputs = times(renamer.outputNames, name);
    if (given(name) >= outputs + times(renamer.itemNames, name)) continue;
    // A result column named without AS: `color isnull`, or whatever else may follow an expression
    if (outputs > 0) return true;
    const bare = places(name).filter((i) => tokens[i].type === 'word' && !isWord(i - 1, 'AS') && tokens[i + 1]?.type !== 'dot');
    if (bare.length > 0 && WORDS.has(name)) return true;
    const qualifies = places(name).some((i) => tokens[i + 1]?.type === 'dot');
    if (!qualifies && bare.some((i) => isWord(i + 1, 'JOIN') || tokens[i + 1]?.type === 'open_paren')) return true;
  }
  return false;
}

/**
 * A name in double quotes with an upper-case letter is another name than the
 * same without quotes. `places` says which use of the name is quoted (`Color#2`:
 * the second), since `"Color" … color` and `color … "Color"` are two statements.
 * Not counted: a name where it is given with AS or qualifies a column, and a
 * result name that is read again, whose uses cannot be told from a column's.
 */
function quotedNames(sql: string, renamer: Renamer): Pick<StatementSpelling, 'quoted' | 'places'> {
  const tokens = tokenizeSql(sql, RULES).filter((t) => t.type !== 'comment');
  const chosen = new Set([...renamer.chosen].map((name) => name.toLowerCase()));
  const seen = new Map<string, number>();
  const quoted = new Set<string>();
  const places: string[] = [];
  tokens.forEach((token, i) => {
    if (token.type !== 'word' && token.type !== 'quoted_identifier') return;
    const text = token.type === 'word' ? token.value : token.value.slice(1, -1);
    const name = text.toLowerCase();
    if (renamer.referenced.has(name)) return;
    const before = tokens[i - 1];
    if (chosen.has(name) && ((before?.type === 'word' && before.value.toUpperCase() === 'AS') || tokens[i + 1]?.type === 'dot')) return;
    const at = (seen.get(name) ?? 0) + 1;
    seen.set(name, at);
    if (token.type !== 'quoted_identifier' || !token.value.startsWith('"') || text === name) return;
    quoted.add(text);
    places.push(`${text}#${at}`);
  });
  return { quoted: [...quoted].sort(), places };
}
