import { Prisma } from '@prisma/client';
import { answersInsightsSql, answersScopeSql, answersSummarySql, IS_SAVABLE_SQL } from './answers.sql';

/**
 * The `verified` (#1063) and `savable` (#1061) filters of the Answers list and downloads. What the
 * statements select, with one answer of each outcome, is proved on PostgreSQL
 * by `test/data-agent-answers.pg.integration.spec.ts`.
 */
const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const VERIFIED = ['22222222-2222-4222-8222-222222222222'];

const text = (sql: Prisma.Sql) => sql.strings.join('?').replace(/\s+/g, ' ');
const scope = (filters: Parameters<typeof answersScopeSql>[0]['filters'], verifiedMessageIds: readonly string[] = VERIFIED) =>
  answersScopeSql({ ontologyId: ONTOLOGY, history: null, filters, verifiedMessageIds });
/** What the fragment adds to the unfiltered scope. */
const added = (sql: Prisma.Sql) => text(sql).slice(text(scope({})).length).trim();

/** The condition of `verified=yes`. */
const IS_VERIFIED = added(scope({ verified: 'yes' })).replace(/^AND /, '');

describe('answersScopeSql: the verified filter', () => {
  it('adds nothing without the filter', () => {
    expect(text(scope({}))).not.toContain('verifiedQueryUsed');
  });

  it('yes: the answer used a verified query or an active one was saved from it, whatever its outcome', () => {
    const sql = scope({ verified: 'yes' });
    expect(added(sql)).toMatch(/^AND \(\(.*'verifiedQueryUsed'.*\) OR m\.id = ANY\(\?::uuid\[\]\)\)$/);
    expect(added(sql)).not.toContain('CASE');
    expect(sql.values).toContainEqual(VERIFIED);
  });

  it('no: only an answer of outcome answer that is not verified', () => {
    const sql = scope({ verified: 'no' });
    expect(added(sql)).toMatch(/^AND \(\(CASE .* ELSE 'answer' END\) = 'answer' AND NOT \(/);
    expect(added(sql).endsWith(`= 'answer' AND NOT ${IS_VERIFIED})`)).toBe(true);
    expect(sql.values).toContainEqual(VERIFIED);
  });

  it('no keeps the outcome test when no answer has a verified query', () => {
    expect(added(scope({ verified: 'no' }, []))).toMatch(/= 'answer' AND NOT \(.* OR FALSE\)\)$/);
  });

  it('toVerify of the summary is the conditions of verified=no and savable=yes, for the helpful answers (#1061)', () => {
    const notYet = added(scope({ verified: 'no' })).replace(/^AND /, '');
    const summary = text(answersSummarySql(scope({}), { up: ['u'], down: [], openReview: [], verified: VERIFIED }));
    expect(summary).toContain(`(WHERE m.id = ANY(?::uuid[]) AND ${notYet} AND ${SAVABLE}))::int AS "toVerify"`);
  });
});

/** The one rule "can be saved as a verified query". */
const SAVABLE = text(IS_SAVABLE_SQL);

describe('answersScopeSql: the savable filter (#1061)', () => {
  it('adds nothing without the filter', () => {
    expect(text(scope({}))).not.toContain('toolCalls');
  });

  it('the rule reads what canSaveVerified reads, and leaves out a Deep research answer', () => {
    expect(SAVABLE).toMatch(/^\(m\.status = 'complete' AND NOT \(.*'deep_research'.*'research'.*\) AND NOT \(.*'verificationReport'.*\) AND NOT \(.*'crossSource'.*\) AND EXISTS \(/);
    for (const read of ["'toolCalls'", "'name' = '\"query_database\"'", "'phase' <> '\"executor\"'", "'result' ~* '^Pilot\\M'", "'{args,sql}' ~ '\\S'"]) {
      expect(SAVABLE).toContain(read);
    }
    // No value of a request is in it: the same text for every caller
    expect(IS_SAVABLE_SQL.values).toEqual([]);
  });

  it('yes: the rule, whatever the outcome', () => {
    expect(added(scope({ savable: 'yes' }))).toBe(`AND ${SAVABLE}`);
  });

  it('no: only an answer of outcome answer for which the rule does not hold', () => {
    const no = added(scope({ savable: 'no' }));
    expect(no).toMatch(/^AND \(\(CASE .* ELSE 'answer' END\) = 'answer' AND NOT \(m\.status = 'complete'/);
    expect(no.endsWith(`= 'answer' AND NOT ${SAVABLE})`)).toBe(true);
  });

  it('goes with the verified filter: what the To verify tile sets', () => {
    const both = added(scope({ verified: 'no', savable: 'yes' }));
    expect(both).toBe(`${added(scope({ verified: 'no' }))} AND ${SAVABLE}`);
  });

  it('Insights reads the same rule as a column of each answer', () => {
    expect(text(answersInsightsSql(scope({}), 10))).toContain(`${SAVABLE} AS "savable"`);
  });
});
