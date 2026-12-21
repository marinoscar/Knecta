/**
 * DA3.3 (#170) — the question's explicit requirements: grounding against the
 * question, and the deterministic, lenient check against the SQL.
 */
import {
  checkRequirements,
  describeUnmetRequirement,
  groundRequirements,
  numberInPhrase,
  prepareSql,
  requirementCaveats,
  requirementsMetadata,
  unmetRequirementViolations,
} from '../question-requirements';
import { buildResultCaveats } from '../result-caveats';
import type { QuestionRequirement, RequirementKind } from '../../types';

const outcomeOf = (req: QuestionRequirement, sql: string | string[], pack?: any) =>
  checkRequirements([req], Array.isArray(sql) ? sql : [sql], pack)[0].outcome;

const req = (kind: RequirementKind, phrase: string, value: string | null = null): QuestionRequirement => ({ kind, phrase, value });

describe('groundRequirements', () => {
  const question = 'Show the Top 5   customers by revenue in 2024, highest first';

  it('keeps requirements whose phrase is in the question (case and whitespace insensitive)', () => {
    const g = groundRequirements(
      [
        { kind: 'top_n', phrase: 'top 5 customers', value: '5' },
        { kind: 'year', phrase: 'in 2024', value: '2024' },
        { kind: 'order', phrase: 'highest first', value: null },
      ],
      question,
    );
    expect(g).toMatchObject({ extracted: 3, dropped: 0 });
    expect(g.requirements).toEqual([
      { kind: 'top_n', phrase: 'top 5 customers', value: '5' },
      { kind: 'year', phrase: 'in 2024', value: '2024' },
      { kind: 'order', phrase: 'highest first', value: 'desc' },
    ]);
  });

  it('drops a requirement whose phrase is not in the question', () => {
    const g = groundRequirements([{ kind: 'year', phrase: 'in 2023', value: '2023' }], question);
    expect(g).toEqual({ requirements: [], extracted: 1, dropped: 1 });
  });

  it('drops a top_n whose number is not in its phrase', () => {
    const g = groundRequirements([{ kind: 'top_n', phrase: 'top 5 customers', value: '10' }], question);
    expect(g.dropped).toBe(1);
    expect(g.requirements).toEqual([]);
  });

  it('drops a year whose value is not in its phrase, and a top_n with no number', () => {
    const g = groundRequirements(
      [
        { kind: 'year', phrase: 'by revenue', value: '2024' },
        { kind: 'top_n', phrase: 'customers', value: null },
      ],
      question,
    );
    expect(g).toMatchObject({ extracted: 2, dropped: 2 });
  });

  it('accepts a number word from one to twenty for top_n', () => {
    const g = groundRequirements([{ kind: 'top_n', phrase: 'ten largest', value: '10' }], 'The ten largest orders');
    expect(g.requirements).toEqual([{ kind: 'top_n', phrase: 'ten largest', value: '10' }]);
    expect(numberInPhrase(20, 'twenty stores')).toBe(true);
    expect(numberInPhrase(21, 'twenty-one stores')).toBe(false);
  });

  it('derives a missing year or top_n value from the phrase', () => {
    const g = groundRequirements(
      [
        { kind: 'year', phrase: 'in 2024', value: null },
        { kind: 'top_n', phrase: 'top five', value: null },
      ],
      'Top five products in 2024',
    );
    expect(g.requirements.map((r) => r.value)).toEqual(['2024', '5']);
  });

  it('drops a filter value that is not words of its phrase, and malformed or duplicate entries', () => {
    const g = groundRequirements(
      [
        { kind: 'filter_value', phrase: 'in Texas', value: 'TX' },
        { kind: 'filter_value', phrase: 'in Texas', value: 'Texas' },
        { kind: 'filter_value', phrase: 'in Texas', value: 'Texas' },
        { kind: 'unknown', phrase: 'in Texas', value: null },
        null,
        'top 5',
      ],
      'Orders in Texas',
    );
    expect(g).toMatchObject({ extracted: 6, dropped: 5 });
    expect(g.requirements).toEqual([{ kind: 'filter_value', phrase: 'in Texas', value: 'Texas' }]);
  });

  it('extracts nothing when the model reports no list', () => {
    expect(groundRequirements(undefined, question)).toEqual({ requirements: [], extracted: 0, dropped: 0 });
  });
});

describe('prepareSql', () => {
  it('drops comments and separates string literals from the code', () => {
    const p = prepareSql(`SELECT "Limit" -- LIMIT 5\nFROM t /* top 5 */ WHERE a = 'It''s LIMIT 5'`);
    expect(p.code).not.toContain('limit 5');
    expect(p.code).not.toContain('top 5');
    expect(p.strings).toEqual(["it's limit 5"]);
  });
});

describe('checkRequirements, one kind at a time', () => {
  const base = 'SELECT state, SUM(amount) AS revenue FROM orders GROUP BY state';

  describe('year', () => {
    const r = req('year', 'in 2024', '2024');
    it('is met by a year in a date literal or a date function', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE order_date >= DATE '2024-01-01' GROUP")}`)).toBe('met');
      expect(outcomeOf(r, `${base.replace('GROUP', 'WHERE EXTRACT(YEAR FROM order_date) = 2024 GROUP')}`)).toBe('met');
    });
    it('is unmet without it, including a year only in a comment', () => {
      expect(outcomeOf(r, `${base} -- 2024`)).toBe('unmet');
    });
  });

  describe('date_range', () => {
    const r = req('date_range', 'Q1 2024', '2024-01-01 to 2024-03-31');
    it('is met when the range year is in the SQL', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE order_date BETWEEN '2024-01-01' AND '2024-03-31' GROUP")}`)).toBe('met');
    });
    it('is unmet without it', () => {
      expect(outcomeOf(r, base)).toBe('unmet');
    });
    it('is inconclusive when no year is stated', () => {
      expect(outcomeOf(req('date_range', 'from March to June'), base)).toBe('inconclusive');
    });
  });

  describe('relative_window', () => {
    const r = req('relative_window', 'last 30 days', '30 days');
    it('is met by a current-date function or an interval', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE order_date >= CURRENT_DATE - INTERVAL '30 days' GROUP")}`)).toBe('met');
      expect(outcomeOf(r, `${base.replace('GROUP', 'WHERE order_date >= DATEADD(day, -30, GETDATE()) GROUP')}`)).toBe('met');
    });
    it('is unmet with a fixed date', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE order_date >= '2024-11-01' GROUP")}`)).toBe('unmet');
    });
  });

  describe('top_n', () => {
    const r = req('top_n', 'top 5', '5');
    it('is met by LIMIT n', () => expect(outcomeOf(r, `${base} ORDER BY revenue DESC LIMIT 5`)).toBe('met'));
    it('is met by FETCH FIRST n ROWS', () =>
      expect(outcomeOf(r, `${base} ORDER BY revenue DESC FETCH FIRST 5 ROWS ONLY`)).toBe('met'));
    it('is met by TOP n and TOP (n)', () => {
      expect(outcomeOf(r, 'SELECT TOP 5 state, SUM(amount) FROM orders GROUP BY state')).toBe('met');
      expect(outcomeOf(r, 'SELECT TOP (5) state FROM orders')).toBe('met');
    });
    it('is met by a ranking window filtered to <= n', () => {
      expect(
        outcomeOf(r, 'SELECT * FROM (SELECT state, ROW_NUMBER() OVER (ORDER BY revenue DESC) AS rn FROM x) t WHERE rn <= 5'),
      ).toBe('met');
    });
    it('is unmet by another LIMIT, FETCH FIRST or TOP', () => {
      expect(outcomeOf(r, `${base} LIMIT 10`)).toBe('unmet');
      expect(outcomeOf(r, `${base} FETCH FIRST 10 ROWS ONLY`)).toBe('unmet');
      expect(outcomeOf(r, 'SELECT TOP 10 state FROM orders')).toBe('unmet');
    });
    it('is unmet with no limit, and a LIMIT in a string does not count', () => {
      expect(outcomeOf(r, base)).toBe('unmet');
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE note = 'limit 5' GROUP")}`)).toBe('unmet');
    });
  });

  describe('order', () => {
    it('is met by an ORDER BY; the direction only when stated', () => {
      expect(outcomeOf(req('order', 'sorted by state'), `${base} ORDER BY state`)).toBe('met');
      expect(outcomeOf(req('order', 'highest first', 'desc'), `${base} ORDER BY revenue DESC`)).toBe('met');
      expect(outcomeOf(req('order', 'lowest first', 'asc'), `${base} ORDER BY revenue`)).toBe('met');
    });
    it('is unmet without ORDER BY or with the wrong direction', () => {
      expect(outcomeOf(req('order', 'sorted by state'), base)).toBe('unmet');
      expect(outcomeOf(req('order', 'highest first', 'desc'), `${base} ORDER BY revenue ASC`)).toBe('unmet');
      expect(outcomeOf(req('order', 'lowest first', 'asc'), `${base} ORDER BY revenue DESC`)).toBe('unmet');
    });
  });

  describe('distinct', () => {
    const r = req('distinct', 'unique customers');
    it('is met by DISTINCT or a GROUP BY', () => {
      expect(outcomeOf(r, 'SELECT COUNT(DISTINCT customer_id) FROM orders')).toBe('met');
      expect(outcomeOf(r, base)).toBe('met');
    });
    it('is unmet without either', () => expect(outcomeOf(r, 'SELECT customer_id FROM orders')).toBe('unmet'));
  });

  describe('ratio', () => {
    const r = req('ratio', 'percentage of orders', 'percent');
    it('is met by a division or a percentage expression', () => {
      expect(outcomeOf(r, 'SELECT SUM(CASE WHEN shipped THEN 1 ELSE 0 END) * 1.0 / COUNT(*) AS share FROM orders')).toBe('met');
      expect(outcomeOf(r, 'SELECT 100 * AVG(x) AS pct FROM orders')).toBe('met');
    });
    it('is unmet by a plain count; a slash in a comment does not count', () => {
      expect(outcomeOf(r, 'SELECT COUNT(*) FROM orders -- a/b')).toBe('unmet');
    });
  });

  describe('quantifier', () => {
    const r = req('quantifier', 'every month', 'every');
    it('is met by HAVING, NOT EXISTS, ALL or a count comparison', () => {
      expect(outcomeOf(r, `${base} HAVING COUNT(DISTINCT month) = 12`)).toBe('met');
      expect(outcomeOf(r, 'SELECT c.id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM m WHERE m.c = c.id)')).toBe('met');
      expect(outcomeOf(r, 'SELECT id FROM t WHERE x >= ALL (SELECT x FROM t)')).toBe('met');
      expect(outcomeOf(r, 'SELECT id FROM t WHERE 12 = (SELECT COUNT(*) FROM m WHERE m.t = t.id)')).toBe('met');
    });
    it('is unmet without any of them', () => expect(outcomeOf(r, base)).toBe('unmet'));
  });

  describe('filter_value', () => {
    const r = req('filter_value', 'in Texas', 'Texas');
    const pack = {
      valueMatches: [{ phrase: 'texas', dataset: 'customers', field: 'state', value: 'TX', matchType: 'exact' }],
      fieldValues: [{ dataset: 'orders', field: 'status', values: ['shipped', 'open'], distinctCount: 2 }],
    };
    it('is met by the literal or by the value-index match for the phrase', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE state = 'Texas' GROUP")}`)).toBe('met');
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE state = 'TX' GROUP")}`, pack)).toBe('met');
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE state ILIKE '%texas%' GROUP")}`)).toBe('met');
    });
    it('is unmet when the query filters on neither', () => {
      expect(outcomeOf(r, base, pack)).toBe('unmet');
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE state = 'CA' GROUP")}`)).toBe('unmet');
    });
    it('is inconclusive when the query filters on a stored form the check cannot tie to the phrase', () => {
      expect(outcomeOf(r, `${base.replace('GROUP', "WHERE status = 'shipped' GROUP")}`, pack)).toBe('inconclusive');
    });
    it('is inconclusive without a literal or a value match', () => {
      expect(outcomeOf(req('filter_value', 'in Texas'), base)).toBe('inconclusive');
    });
    it('matches a numeric literal in the code', () => {
      expect(outcomeOf(req('filter_value', 'store 42', '42'), 'SELECT * FROM s WHERE store_id = 42')).toBe('met');
    });
  });

  describe('scale and output', () => {
    it('are not checked', () => {
      expect(outcomeOf(req('scale', 'in thousands'), base)).toBe('not_checked');
      expect(outcomeOf(req('output', 'as a list'), base)).toBe('not_checked');
    });
  });

  describe('outcomes', () => {
    it('are inconclusive, never met, with no SQL', () => {
      expect(checkRequirements([req('top_n', 'top 5', '5')], [])[0].outcome).toBe('inconclusive');
      expect(checkRequirements([req('top_n', 'top 5', '5')], [null, '  '])[0].outcome).toBe('inconclusive');
    });
    it('are met in a multi-step plan when any step meets the requirement', () => {
      const r = req('top_n', 'top 5', '5');
      expect(outcomeOf(r, [base, `${base} ORDER BY revenue DESC LIMIT 5`])).toBe('met');
      expect(outcomeOf(r, [base, `${base} LIMIT 3`])).toBe('unmet');
    });
    it('are inconclusive when no step meets it and one step cannot be evaluated', () => {
      const r = req('filter_value', 'in Texas', 'Texas');
      const pack = { valueMatches: [], fieldValues: [{ dataset: 'o', field: 's', values: ['shipped'], distinctCount: 1 }] };
      expect(outcomeOf(r, [base, "SELECT * FROM o WHERE s = 'shipped'"], pack)).toBe('inconclusive');
    });
  });
});

describe('messages, caveats and metadata', () => {
  const checks = checkRequirements(
    [req('top_n', 'top 5', '5'), req('year', 'in 2024', '2024'), req('scale', 'in thousands')],
    ["SELECT * FROM t WHERE d >= '2024-01-01'"],
  );

  it('states each unmet requirement once', () => {
    expect(checks.map((c) => c.outcome)).toEqual(['unmet', 'met', 'not_checked']);
    expect(unmetRequirementViolations(checks)).toEqual([
      'The question asks for the top 5 ("top 5"); the query does not limit the result to 5 rows.',
    ]);
    expect(unmetRequirementViolations(checks, new Set(['top_n|top 5']))).toEqual([]);
    expect(describeUnmetRequirement({ kind: 'year', phrase: 'in 2024', value: '2024' })).toContain('2024');
  });

  it('adds a caveat per unmet requirement through buildResultCaveats', () => {
    const report = { extracted: 3, dropped: 0, checked: checks, sentBack: true };
    expect(requirementCaveats(report)).toHaveLength(1);
    expect(buildResultCaveats([], null, null, report)).toEqual([
      'The question asks for the top 5 ("top 5"); the query does not limit the result to 5 rows.',
    ]);
    expect(buildResultCaveats([], null, null)).toEqual([]);
  });

  it('reports the counts with no checks when no SQL was checked, and nothing when the guard is off', () => {
    expect(requirementsMetadata(null, { requirements: [], extracted: 2, dropped: 1 })).toEqual({
      extracted: 2,
      dropped: 1,
      checked: [],
      sentBack: false,
    });
    expect(requirementsMetadata(null, null)).toBeUndefined();
  });
});
