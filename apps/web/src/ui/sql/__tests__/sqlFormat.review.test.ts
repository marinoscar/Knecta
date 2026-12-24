/** Review tests of "Format" (#672): it may change white space between tokens, never the meaning. */
import { describe, expect, it } from 'vitest';
import { formatSql } from '../sqlFormat';
import { sqlTokens } from '../sqlTokens';

const solid = (sql: string) => sqlTokens(sql).filter((t) => t.kind !== 'space').map((t) => t.text);

const TRICKY: Record<string, string> = {
  'keywords inside a string': "SELECT 'select a from b where c group by d' AS s FROM public.t",
  'two spaces and a newline inside a string': "SELECT a FROM public.t WHERE b = 'x   y\n  from  z'",
  'doubled quote': "SELECT 'it''s   from' AS s, \"a \"\"from\"\"  b\" FROM public.t",
  'line comment markers inside a string': "SELECT '-- not a comment   where' AS s, x FROM public.t",
  'block comment markers inside a string': "SELECT '/* from   here' AS s FROM public.t WHERE x = '*/'",
  'line comment with keywords': 'SELECT a, -- from  where\n b FROM public.t -- order by a\nWHERE a > 1',
  'line comment inside brackets': 'SELECT a FROM public.t WHERE a IN (1, -- one\n 2)',
  'block comment': 'SELECT /* a   from\n  b */ a FROM public.t',
  'quoted identifiers': 'SELECT "From  Where", `order  by` FROM public."Group By"',
  'quoted identifier holding comment marks': 'SELECT "a--b", c FROM public.t',
  'plain dollar quotes': 'SELECT $$a   from\n  b$$ AS s FROM public.t',
  cast: "SELECT a::text, b - -1, c<>2, d>=3, e || f FROM public.t",
  cte: 'WITH x AS (SELECT a FROM public.t WHERE a > 1 AND b) SELECT * FROM x UNION ALL SELECT 1',
  'window and case': 'SELECT CASE WHEN a THEN 1 ELSE 2 END, sum(b) OVER (PARTITION BY c ORDER BY d) FROM public.t GROUP BY 1 ORDER BY 1 LIMIT 5',
  'unterminated string': "SELECT a FROM public.t WHERE b = 'x   from",
};

describe('formatSql keeps every token', () => {
  it.each(Object.entries(TRICKY))('%s', (_name, sql) => {
    const out = formatSql(sql);
    expect(solid(out)).toEqual(solid(sql.trim()));
    expect(formatSql(out)).toBe(out);
  });

  it.each(Object.entries(TRICKY))('%s: quoted text and comments are kept letter for letter', (_name, sql) => {
    const out = formatSql(sql);
    for (const t of sqlTokens(sql.trim())) {
      if (t.kind === 'string' || t.kind === 'comment' || /^["`]/.test(t.text)) expect(out).toContain(t.text);
    }
    // A line comment still ends its line: nothing after it was drawn up into the comment
    for (const t of sqlTokens(out)) if (t.kind === 'comment' && t.text.startsWith('--')) expect(out.slice(t.to, t.to + 1)).toMatch(/^\n?$/);
  });
});

/** Forms the API's read-only tokenizer accepts for some engine (`connections/drivers/read-only-sql.ts`). */
describe('formatSql on engine-specific text', () => {
  it('DEFECT: changes the value of a string with a backslash-escaped quote (PostgreSQL E-string, Snowflake)', () => {
    const literal = "E'it\\'s   from here'";
    expect(formatSql(`SELECT ${literal} AS v FROM public.t`)).toContain(literal);
  });

  it('DEFECT: changes the value of a tagged dollar-quoted string ($tag$ ... $tag$)', () => {
    const literal = '$q$a   from\nwhere  b$q$';
    expect(formatSql(`SELECT ${literal} AS v FROM public.t`)).toContain(literal);
  });

  it('DEFECT: draws code up into a "//" line comment (Snowflake, Databricks)', () => {
    const out = formatSql('SELECT a FROM public.t WHERE a IN (1, // one\n 2)');
    const commented = out.split('\n').find((line) => line.includes('//')) as string;
    expect(commented).not.toContain('2)');
  });

  it('DEFECT: joins adjacent string literals that are one value only across a line break', () => {
    const out = formatSql("SELECT 'ab'\n'cd' AS v FROM public.t");
    expect(out).toMatch(/'ab'[ \t]*\n\s*'cd'/);
  });
});
