/**
 * Renames the tables (and types) a pack's gold SQL reads when the loader gave
 * them a prefix (BM.21, #258). LiveSQLBench ships 18 databases whose names
 * collide (`users`, `enum_definitions`, ...); they share one schema, each
 * with its own prefix, and each question's gold SQL is rewritten to the
 * prefixed names of its database.
 *
 * Token based, never inside string literals or comments: an identifier is
 * renamed when it names an object of the question's database and stands
 * where a table stands (after FROM, JOIN, a comma of a FROM list, or as the
 * qualifier before `.column`) or where a type stands (after `::`). Common
 * table expression names are never renamed. A query the rewrite cannot make
 * run is found when the install runs every gold SQL once.
 */

type Token = { kind: 'ws' | 'comment' | 'string' | 'ident' | 'qident' | 'punct' | 'other'; text: string };

const KEYWORDS_ENDING_FROM = new Set([
  'select', 'where', 'group', 'order', 'having', 'limit', 'offset', 'on', 'using', 'union', 'intersect', 'except', 'window', 'returning', 'set', 'values', 'fetch',
]);

export function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const rest = sql.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^\s+/.exec(rest))) tokens.push({ kind: 'ws', text: m[0] });
    else if ((m = /^--[^\n]*/.exec(rest)) || (m = /^\/\*[\s\S]*?\*\//.exec(rest))) tokens.push({ kind: 'comment', text: m[0] });
    else if ((m = /^[Ee]?'(?:[^']|'')*'/.exec(rest))) tokens.push({ kind: 'string', text: m[0] });
    else if ((m = /^\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/.exec(rest))) tokens.push({ kind: 'string', text: m[0] });
    else if ((m = /^"(?:[^"]|"")*"/.exec(rest))) tokens.push({ kind: 'qident', text: m[0] });
    else if ((m = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(rest))) tokens.push({ kind: 'ident', text: m[0] });
    else if ((m = /^::/.exec(rest))) tokens.push({ kind: 'punct', text: m[0] });
    else if ('(),.;'.includes(ch)) tokens.push({ kind: 'punct', text: ch });
    else tokens.push({ kind: 'other', text: ch });
    i += tokens[tokens.length - 1].text.length;
  }
  return tokens;
}

const nameOf = (t: Token) => (t.kind === 'qident' ? t.text.slice(1, -1).replace(/""/g, '"') : t.text.toLowerCase());

/**
 * Rewrite `sql`, renaming objects by `renames` (source name, lower case for
 * unquoted names, → new name). Returns the SQL unchanged when nothing matches.
 */
export function renameObjectsInSql(sql: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return sql;
  const tokens = tokenizeSql(sql);
  const sig = tokens.map((t, i) => i).filter((i) => tokens[i].kind !== 'ws' && tokens[i].kind !== 'comment');
  const prevSig = (k: number) => (k > 0 ? tokens[sig[k - 1]] : undefined);
  const nextSig = (k: number, n = 1) => (k + n < sig.length ? tokens[sig[k + n]] : undefined);

  // CTE names: `<name> AS (` (also `<name> AS MATERIALIZED (`)
  const ctes = new Set<string>();
  sig.forEach((idx, k) => {
    const t = tokens[idx];
    if (t.kind !== 'ident' && t.kind !== 'qident') return;
    const a = nextSig(k);
    const b = nextSig(k, 2);
    const c = nextSig(k, 3);
    if (a?.kind === 'ident' && a.text.toLowerCase() === 'as' && (b?.text === '(' || (b?.text.toLowerCase().endsWith('materialized') && c?.text === '('))) {
      ctes.add(nameOf(t));
    }
  });

  const clause: string[] = [''];
  const out = tokens.map((t) => t.text);
  sig.forEach((idx, k) => {
    const t = tokens[idx];
    if (t.text === '(') clause.push('');
    else if (t.text === ')') clause.length > 1 && clause.pop();
    if (t.kind === 'ident') {
      const kw = t.text.toLowerCase();
      if (kw === 'from' || kw === 'join') clause[clause.length - 1] = 'from';
      else if (KEYWORDS_ENDING_FROM.has(kw)) clause[clause.length - 1] = kw;
    }
    if (t.kind !== 'ident' && t.kind !== 'qident') return;
    const name = nameOf(t);
    const target = renames.get(name);
    if (target === undefined || ctes.has(name)) return;
    const prev = prevSig(k);
    const next = nextSig(k);
    if (prev?.text === '.') return; // a column or a schema-qualified name
    const prevWord = prev?.kind === 'ident' ? prev.text.toLowerCase() : prev?.text;
    const tableSpot =
      prevWord === 'from' ||
      prevWord === 'join' ||
      (prevWord === ',' && clause[clause.length - 1] === 'from') ||
      prevWord === '::' ||
      next?.text === '.';
    if (tableSpot) out[idx] = `"${target.replace(/"/g, '""')}"`;
  });
  return out.join('');
}
