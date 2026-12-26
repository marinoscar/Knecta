import { Parser } from 'node-sql-parser';
import { STANDARD_RULES, tokenizeSql } from '../../connections/drivers/read-only-sql';
import { ident, isColumnRef, isSelect, subqueryAst } from '../agent/sql/sql-analysis';
import { aliasRefs, isWordIn } from './read-grouping';
import { fromItems, isWritten, nodesOf } from './sql-nodes';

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
    const written = getParser().sqlify(root, { database });
    const after = wordsOf(written);
    if (!after || !keepsEveryWord(before, after, renamer.left)) return null;
    return { sql: written, quoted: quotedNames(sql, renamer.chosen) };
  }
  return null;
}

class CannotRename extends Error {}
const stop = (): never => {
  throw new CannotRename();
};

const lower = (name: string | null | undefined): string | null => (typeof name === 'string' ? name.toLowerCase() : null);
const list = (value: any): any[] => (Array.isArray(value) ? value : []);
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
      if (alias) this.forget(alias);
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

    for (const column of named) {
      const name = lower(ident(column.as))!;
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
      for (const ref of mine) {
        for (const key of Object.keys(ref)) delete ref[key];
        Object.assign(ref, structuredClone(column.expr));
      }
      if (mine.length > 0) this.left.add(name);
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

/** A name in double quotes with an upper-case letter is another name than the same without quotes. */
function quotedNames(sql: string, chosen: ReadonlySet<string>): string[] {
  const names = tokenizeSql(sql, RULES)
    .filter((t) => t.type === 'quoted_identifier' && t.value.startsWith('"'))
    .map((t) => t.value.slice(1, -1))
    .filter((name) => name !== name.toLowerCase() && !chosen.has(name));
  return [...new Set(names)].sort();
}
