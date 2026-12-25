// The warnings before a question and its query become a verified one (ANS.6, #977).
import { describe, it, expect } from 'vitest';
import { FOLLOW_UP_WARNING, PERIOD_WARNING, finalSqlOf, hasDateLiteral, hasRelativePeriod, verifiedQueryWarnings } from '../../../components/data-agent/verifiedQuery';
import type { DataChatMessage } from '../../../types';

const FIXED = "SELECT 1 FROM orders WHERE order_date >= DATE '2026-11-01'";

describe('hasRelativePeriod', () => {
  it.each([
    'What was gross revenue by store last month?',
    'Orders this year',
    'Sales yesterday',
    'Revenue LAST QUARTER by region',
    'Returns this week',
    'Show recent orders',
    'Units sold in the past 30 days',
    'Units sold in the last three months',
    'Revenue in the last fiscal year',
    'Revenue year-to-date',
    'Orders placed 3 days ago',
    'Net revenue against last year',
  ])('finds one in "%s"', (question) => expect(hasRelativePeriod(question)).toBe(true));

  it.each([
    'Gross revenue by store in November 2026',
    'Which products had the highest margin in Q3 2026?',
    'The last 10 orders by amount',
    'Average order per month',
    'Known customers by region',
    'Sales by day of week',
    '',
  ])('finds none in "%s"', (question) => expect(hasRelativePeriod(question)).toBe(false));
});

describe('hasDateLiteral', () => {
  it.each([
    FIXED,
    "SELECT 1 WHERE d BETWEEN '2026-11-01' AND '2026-11-30'",
    "SELECT 1 WHERE t >= TIMESTAMP '2026-11-01 00:00:00'",
    "SELECT 1 WHERE t >= '2026-11-01T00:00:00Z'",
    "SELECT 1 WHERE TO_CHAR(d, 'YYYY-MM') = '2026-11'",
    "SELECT 1 WHERE d >= '20261101'",
    "SELECT 1 WHERE d = '11/01/2026'",
    'SELECT 1 WHERE d >= make_date(2026, 11, 1)',
    'SELECT 1 WHERE EXTRACT(YEAR FROM order_date) = 2026',
    'SELECT 1 WHERE YEAR(order_date) IN (2025, 2026)',
  ])('finds one in %s', (sql) => expect(hasDateLiteral(sql)).toBe(true));

  it.each([
    "SELECT 1 WHERE d >= date_trunc('month', CURRENT_DATE) - INTERVAL '1 month'",
    "SELECT 1 -- since '2026-11-01'\nFROM orders",
    "SELECT 1 /* '2026-11-01' */ FROM orders",
    "SELECT 1 WHERE code = '2026-X'",
    'SELECT 1 WHERE amount > 2026',
    "SELECT 1 WHERE phone = '555-12-3456'",
  ])('finds none in %s', (sql) => expect(hasDateLiteral(sql)).toBe(false));
});

describe('verifiedQueryWarnings', () => {
  it('warns of a follow-up, of a period, of both or of nothing', () => {
    expect(verifiedQueryWarnings({ question: 'Show the same for October', sql: FIXED, followUp: true })).toEqual([FOLLOW_UP_WARNING]);
    expect(verifiedQueryWarnings({ question: 'Sales last month', sql: FIXED })).toEqual([PERIOD_WARNING]);
    expect(verifiedQueryWarnings({ question: 'And last month?', sql: FIXED, followUp: true })).toEqual([FOLLOW_UP_WARNING, PERIOD_WARNING]);
    expect(verifiedQueryWarnings({ question: 'Sales in November 2026', sql: FIXED })).toEqual([]);
    expect(verifiedQueryWarnings({ question: 'Sales last month', sql: 'SELECT 1 WHERE d >= CURRENT_DATE - 30' })).toEqual([]);
  });
});

describe('finalSqlOf', () => {
  const of = (metadata: unknown) => finalSqlOf({ metadata } as DataChatMessage);
  it('takes the last evidence query, else the turn summary, else a repaired step, as the API does', () => {
    const turnSummary = { sql: ['SELECT 3', ''] };
    const stepResults = [{ repairedSql: 'SELECT 4' }, {}];
    expect(of({ evidence: { queries: [{ sql: 'SELECT 1' }, { sql: 'SELECT 2' }, { sql: ' ' }] }, turnSummary })).toBe('SELECT 2');
    expect(of({ evidence: { queries: [] }, turnSummary, stepResults })).toBe('SELECT 3');
    expect(of({ stepResults })).toBe('SELECT 4');
    expect(of({})).toBeNull();
    expect(of(null)).toBeNull();
  });
});
