import { describe, expect, it } from 'vitest';
import { formatSql } from '../sqlFormat';
import { sqlTokenAt, sqlTokens } from '../sqlTokens';

describe('sqlTokens', () => {
  it('covers every character and names keywords, strings, numbers and comments', () => {
    const sql = "SELECT a, 'it''s' AS s, 12.5 -- note\nFROM \"My Table\" /* x */";
    const tokens = sqlTokens(sql);
    expect(tokens.map((t) => t.text).join('')).toBe(sql);
    const kinds = (kind: string) => tokens.filter((t) => t.kind === kind).map((t) => t.text);
    expect(kinds('keyword')).toEqual(['SELECT', 'AS', 'FROM']);
    expect(kinds('string')).toEqual(["'it''s'"]);
    expect(kinds('number')).toEqual(['12.5']);
    expect(kinds('comment')).toEqual(['-- note', '/* x */']);
    expect(kinds('word')).toContain('"My Table"');
  });

  it('finds the token at a line and column', () => {
    expect(sqlTokenAt('SELECT 1;\nDELETE FROM t', 2, 1)?.text).toBe('DELETE');
    expect(sqlTokenAt('SELECT 1', 9, 1)).toBeNull();
  });
});

describe('formatSql', () => {
  it('puts each clause on a line and indents the select list and the join condition', () => {
    expect(formatSql('select c.id, d.tier from shop.public.customers as c left join shop.public.details d on d.id = c.id where c.id > 1 and d.tier is not null order by c.id')).toBe(
      ['select', '  c.id,', '  d.tier', 'from shop.public.customers as c', 'left join shop.public.details d', '  on d.id = c.id', 'where c.id > 1', '  and d.tier is not null', 'order by c.id'].join('\n'),
    );
  });

  it('changes white space only, and gives the same text when run again', () => {
    const sql = "SELECT  LEFT(name, 2) AS Short,\n\n 'a  b' AS \"Two  Words\" -- keep me\nFROM   s.t UNION ALL SELECT x, y FROM s.u";
    const once = formatSql(sql);
    expect(once.replace(/\s+/g, '')).toBe(sql.replace(/\s+/g, ''));
    expect(once).toContain("'a  b'");
    expect(once).toContain('-- keep me\n');
    expect(formatSql(once)).toBe(once);
  });
});
