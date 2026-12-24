/**
 * The relations of a statement by its tokens alone: the second reading of a
 * statement, beside the grammar's (#674 for a statement over a query dataset,
 * #676 for the query of a dataset itself). Pure: no I/O, no logging, and no
 * judgement: `dataset-query.ts` and `dataset-statement.ts` decide what a
 * relation may be.
 */

/** A token of a statement with its place in the text (`end` exclusive): what `statementTokens` returns. */
export interface RelationScanToken {
  type: string;
  value: string;
  start: number;
  end: number;
}
type StatementToken = RelationScanToken;

/** The text inside a quoted identifier. */
export function unquotedName(raw: string): string {
  const close = raw[0] === '[' ? ']' : raw[0];
  return raw.slice(1, -1).split(close + close).join(close);
}

/** One name of a relation as the statement writes it. */
export interface NamePart {
  text: string;
  quoted: boolean;
}

/** A relation the tokens of a statement place after FROM or JOIN. */
export interface RelationToken {
  /** `database.schema.table`, as many parts as are written. */
  parts: NamePart[];
  /** ONLY, LATERAL or TABLE in front of it. */
  modifier: string | null;
  /** Inside brackets that are no subquery: `FROM (a JOIN b …)`, `FROM (a)`. */
  bracketed: boolean;
  /** Followed by an opening bracket: a function after FROM. */
  fn: boolean;
  /** The string that is the first argument of that function: `IDENTIFIER('name')` reads the table it names. */
  argument: string | null;
  /** Where the name starts and ends in the text (`end` exclusive). */
  start: number;
  end: number;
}

/** What the tokens alone say; the second reading of a statement. */
export interface TokenReading {
  relations: RelationToken[];
  /** The names declared as CTEs. */
  ctes: NamePart[];
  leadingWith: { start: number; end: number } | null;
  /** Where the first token starts. */
  start: number;
  /**
   * Where each comma of a FROM list stands that follows a JOIN of that list
   * (`FROM a JOIN b ON … , c`). The grammar reads what follows such a comma
   * as part of the join condition, so its reader is given another text there.
   */
  commasAfterJoin: number[];
}

const isWord = (t: StatementToken | undefined, ...words: string[]): boolean => !!t && t.type === 'word' && words.includes(t.value.toUpperCase());
const isName = (t: StatementToken | undefined): boolean => !!t && (t.type === 'word' || t.type === 'quoted_identifier');

/** Functions whose brackets hold a FROM that is no FROM clause: `EXTRACT(year FROM d)`, `TRIM(BOTH 'x' FROM s)`. */
const FROM_INSIDE = ['EXTRACT', 'SUBSTRING', 'TRIM', 'OVERLAY', 'POSITION', 'DATE_PART'];
/** Words that end the FROM list of their level. */
const AFTER_FROM = ['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'WINDOW', 'UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'OFFSET', 'FETCH', 'FOR', 'QUALIFY', 'RETURNING'];
/** What follows a WITH that declares no CTE: `WITH ORDINALITY`, `WITH TIME ZONE`, `WITH TIES`. */
const WITH_NO_CTE = ['ORDINALITY', 'TIME', 'TIES', 'LOCAL', 'NO', 'DATA', 'CHECK', 'OFFSET'];

/**
 * The relations and the CTE names of a statement, by its tokens: the name
 * that stands where a relation is expected, which is directly after FROM or
 * JOIN, after ONLY, LATERAL or TABLE there, after a comma of a FROM list, or
 * after an opening bracket there that opens no subquery. A FROM list ends at
 * the next clause of its level; the FROM inside EXTRACT and its like, and IS
 * DISTINCT FROM, start none. A name anywhere else (a column, an alias, a
 * type, a function, a literal) is no relation.
 */
export function readRelationTokens(sql: string, all: StatementToken[]): TokenReading {
  interface Level {
    inFrom: boolean;
    expect: boolean;
    bracketed: boolean;
    fromInside: boolean;
    inWith: boolean;
    expectCte: boolean;
    modifier: string | null;
    /** A JOIN was read in the FROM list of this level. */
    joined: boolean;
  }
  const level = (over: Partial<Level> = {}): Level => ({ inFrom: false, expect: false, bracketed: false, fromInside: false, inWith: false, expectCte: false, modifier: null, joined: false, ...over });
  const stack: Level[] = [level()];
  const relations: RelationToken[] = [];
  const ctes: NamePart[] = [];
  const commasAfterJoin: number[] = [];
  const partOf = (t: StatementToken): NamePart => {
    const raw = sql.slice(t.start, t.end);
    return t.type === 'quoted_identifier' ? { text: unquotedName(raw), quoted: true } : { text: raw, quoted: false };
  };
  /** `name [ (columns) ] AS [ [NOT] MATERIALIZED ] (`: a CTE of that name. */
  const declaresCte = (i: number): boolean => {
    let at = i + 1;
    if (all[at]?.type === 'open_paren') {
      let depth = 0;
      for (; at < all.length; at += 1) {
        if (all[at].type === 'open_paren') depth += 1;
        else if (all[at].type === 'close_paren' && (depth -= 1) === 0) break;
      }
      at += 1;
    }
    if (!isWord(all[at], 'AS')) return false;
    at += 1;
    if (isWord(all[at], 'NOT')) at += 1;
    if (isWord(all[at], 'MATERIALIZED')) at += 1;
    return all[at]?.type === 'open_paren';
  };

  for (let i = 0; i < all.length; i += 1) {
    const t = all[i];
    const top = stack[stack.length - 1];
    if (t.type === 'open_paren') {
      if (top.expect) {
        const subquery = isWord(all[i + 1], 'SELECT', 'WITH', 'VALUES', 'TABLE');
        top.expect = false;
        top.modifier = null;
        stack.push(subquery ? level() : level({ inFrom: true, expect: true, bracketed: true }));
      } else {
        stack.push(level({ fromInside: isWord(all[i - 1], ...FROM_INSIDE) }));
      }
      continue;
    }
    if (t.type === 'close_paren') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (t.type === 'comma') {
      if (top.inFrom) {
        top.expect = true;
        top.modifier = null;
        if (top.joined) commasAfterJoin.push(t.start);
      }
      if (top.inWith) top.expectCte = true;
      continue;
    }
    if (!isName(t)) {
      top.expect = false;
      continue;
    }
    const bare = t.type === 'word';
    if (top.inWith && top.expectCte) {
      if (bare && isWord(t, 'RECURSIVE') && isName(all[i + 1])) continue;
      top.expectCte = false;
      if (declaresCte(i)) {
        ctes.push(partOf(t));
        continue;
      }
    }
    if (top.expect) {
      if (bare && isWord(t, 'ONLY', 'LATERAL', 'TABLE')) {
        top.modifier = t.value.toUpperCase();
        continue;
      }
      // Whatever name stands here is the relation, also one that is a clause word elsewhere (`FROM t, qualify x`)
      if (!(bare && isWord(t, 'SELECT', 'WITH', 'VALUES'))) {
        const parts = [partOf(t)];
        let j = i;
        while (all[j + 1]?.type === 'dot' && isName(all[j + 2])) {
          parts.push(partOf(all[j + 2]));
          j += 2;
        }
        const fn = all[j + 1]?.type === 'open_paren';
        const argument = fn && all[j + 2]?.type === 'string' ? sql.slice(all[j + 2].start, all[j + 2].end) : null;
        relations.push({ parts, modifier: top.modifier, bracketed: top.bracketed, fn, argument, start: t.start, end: all[j].end });
        top.expect = false;
        top.modifier = null;
        i = j;
        continue;
      }
      top.expect = false;
      top.modifier = null;
    }
    if (!bare) continue;
    if (isWord(t, 'WITH')) {
      if (isName(all[i + 1]) && !isWord(all[i + 1], ...WITH_NO_CTE)) {
        top.inWith = true;
        top.expectCte = true;
      }
    } else if (isWord(t, 'SELECT', 'VALUES')) {
      top.inWith = false;
      top.expectCte = false;
      top.inFrom = false;
    } else if (isWord(t, 'FROM')) {
      const distinctFrom = isWord(all[i - 1], 'DISTINCT') && isWord(all[i - 2], 'IS', 'NOT');
      if (!top.fromInside && !distinctFrom) {
        top.inFrom = true;
        top.expect = true;
        top.joined = false;
      }
    } else if (isWord(t, 'JOIN')) {
      top.inFrom = true;
      top.expect = true;
      top.joined = true;
    } else if (isWord(t, 'TABLE') && isName(all[i + 1]) && !isWord(all[i - 1], 'CREATE', 'ALTER', 'DROP', 'TRUNCATE')) {
      // `TABLE name` stands for `SELECT * FROM name`
      top.expect = true;
      top.modifier = 'TABLE';
    } else if (isWord(t, ...AFTER_FROM)) {
      top.inFrom = false;
    }
  }
  const first = all[0];
  const second = all[1];
  const leadingWith = isWord(first, 'WITH') ? { start: first.start, end: isWord(second, 'RECURSIVE') ? second.end : first.end } : null;
  return { relations, ctes, leadingWith, start: first ? first.start : sql.length, commasAfterJoin };
}

