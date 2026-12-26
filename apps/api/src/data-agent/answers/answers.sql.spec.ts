import { Prisma } from '@prisma/client';
import { answersScopeSql, answersSummarySql } from './answers.sql';

/**
 * The `verified` filter of the Answers list and downloads (#1063). What the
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

  it('toVerify of the summary is the condition of verified=no, for the helpful answers', () => {
    const notYet = added(scope({ verified: 'no' })).replace(/^AND /, '');
    const summary = text(answersSummarySql(scope({}), { up: ['u'], down: [], openReview: [], verified: VERIFIED }));
    expect(summary).toContain(`(WHERE m.id = ANY(?::uuid[]) AND ${notYet}))::int AS "toVerify"`);
  });
});
