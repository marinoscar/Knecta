import { canSaveVerified, personName, SAVABLE_METADATA_KEYS, summariseFeedback, toAnswerSummary, type FeedbackFacts } from './answers.types';
import type { AnswerRow } from './answers.sql';

/** The pure helpers of Answers (ANS.2, #973). */
const row = (over: Partial<AnswerRow> = {}): AnswerRow => ({
  messageId: 'm1',
  chatId: 'c1',
  userId: 'u1',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  status: 'complete',
  deepResearch: false,
  hasCannotAnswer: false,
  hasError: false,
  tier: 'simple',
  durationMs: 1200,
  llmCallCount: 3,
  signals: null,
  tokensUsed: { prompt: 10, completion: 5, total: 15 },
  provider: 'openai',
  modelName: 'Fast model',
  modelsByPhase: { default: { model: 'model-b' }, sql: { model: 'model-a' }, chart: { model: 'model-b' }, router: {} },
  usedVerifiedQuery: false,
  usedVerifiedQueryId: null,
  isReply: false,
  ...over,
});

const summary = (over: Partial<AnswerRow> = {}, found: Partial<Parameters<typeof toAnswerSummary>[1]> = {}) =>
  toAnswerSummary(row(over), { userName: null, feedback: [], ...found });

const up: FeedbackFacts = { rating: 'up', reason: null, reviewRequested: false, reviewStatus: 'none' };
const down = (reason: FeedbackFacts['reason'], over: Partial<FeedbackFacts> = {}): FeedbackFacts => ({
  rating: 'down',
  reason,
  reviewRequested: false,
  reviewStatus: 'none',
  ...over,
});

describe('toAnswerSummary', () => {
  it('maps the recorded values', () => {
    expect(summary({}, { question: { question: 'q', followUp: true }, userName: 'Lucía Herrera' })).toMatchObject({
      messageId: 'm1',
      userName: 'Lucía Herrera',
      question: 'q',
      followUp: true,
      mode: 'standard',
      outcome: 'answer',
      tier: 'simple',
      durationMs: 1200,
      llmCalls: 3,
      tokens: { prompt: 10, completion: 5, total: 15 },
      provider: 'openai',
      modelName: 'Fast model',
      model: 'model-b',
      models: ['model-a', 'model-b'],
      rating: null,
      reason: null,
      verified: null,
      verifiedQueryId: null,
      signals: [],
    });
    expect(summary()).not.toHaveProperty('costUsd');
  });

  it('has no question without a user message', () => {
    expect(summary()).toMatchObject({ question: null, followUp: false });
  });

  it.each([
    ['absent', null],
    ['not an object', 7],
    ['without the completion', { prompt: 3 }],
    ['all zero, as stored when the provider reported no usage', { prompt: 0, completion: 0, total: 0 }],
    ['a total of 0', { prompt: 10, completion: 5, total: 0 }],
    ['strings', { prompt: '3', completion: '4', total: '7' }],
  ])('tokens are null, never 0, when %s', (_name, tokensUsed) => {
    expect(summary({ tokensUsed }).tokens).toBeNull();
  });

  it('adds up the tokens when no total was stored', () => {
    expect(summary({ tokensUsed: { prompt: 3, completion: 4 } }).tokens).toEqual({ prompt: 3, completion: 4, total: 7 });
  });

  it('has null values, never 0, for what was not recorded', () => {
    expect(summary({ durationMs: null, llmCallCount: null, provider: null, modelsByPhase: null, tier: null })).toMatchObject({
      durationMs: null,
      llmCalls: null,
      provider: null,
      model: null,
      models: [],
      tier: null,
    });
    expect(summary({ modelsByPhase: { sql: { model: 'model-a' } } })).toMatchObject({ model: null, models: ['model-a'] });
  });

  it('is saved with an active verified query, matched when the answer used one, else null', () => {
    const query = (status: 'active' | 'disabled') => ({ id: 'vq-saved', status, createdAt: new Date(), createdByUserId: 'u2' });
    const used = { usedVerifiedQuery: true, usedVerifiedQueryId: 'vq-used' };
    expect(summary({}, { verifiedQuery: query('active') })).toMatchObject({ verified: 'saved', verifiedQueryId: 'vq-saved' });
    // Saved wins over matched
    expect(summary(used, { verifiedQuery: query('active') })).toMatchObject({ verified: 'saved', verifiedQueryId: 'vq-saved' });
    expect(summary(used)).toMatchObject({ verified: 'matched', verifiedQueryId: 'vq-used' });
    // A disabled one does not count
    expect(summary({}, { verifiedQuery: query('disabled') })).toMatchObject({ verified: null, verifiedQueryId: null });
    expect(summary(used, { verifiedQuery: query('disabled') })).toMatchObject({ verified: 'matched', verifiedQueryId: 'vq-used' });
    expect(summary({ usedVerifiedQuery: true })).toMatchObject({ verified: 'matched', verifiedQueryId: null });
  });
});

describe('summariseFeedback', () => {
  it('is null without feedback and up with only up', () => {
    expect(summariseFeedback([])).toEqual({ rating: null, reason: null, reviewRequested: false, reviewOpen: false });
    expect(summariseFeedback([up, up]).rating).toBe('up');
  });

  it('lets any down win, whatever its place', () => {
    expect(summariseFeedback([up, down('other')]).rating).toBe('down');
    expect(summariseFeedback([down('other'), up]).rating).toBe('down');
  });

  it('takes the reason of the newest down (the list is newest first)', () => {
    expect(summariseFeedback([up, down('wrong_number'), down('other')]).reason).toBe('wrong_number');
    // The newest down without a reason does not borrow an older one
    expect(summariseFeedback([down(null), down('other')]).reason).toBeNull();
  });

  it('says whether any asks for a review or is open', () => {
    expect(summariseFeedback([up, down(null, { reviewRequested: true, reviewStatus: 'open' })])).toMatchObject({
      reviewRequested: true,
      reviewOpen: true,
    });
    expect(summariseFeedback([down(null, { reviewStatus: 'resolved' })]).reviewOpen).toBe(false);
  });
});

describe('personName', () => {
  it('prefers the display name, then the name of the provider', () => {
    expect(personName({ displayName: 'Ana', providerDisplayName: 'Ana Ruiz' })).toBe('Ana');
    expect(personName({ displayName: null, providerDisplayName: 'Ana Ruiz' })).toBe('Ana Ruiz');
    expect(personName({ displayName: '', providerDisplayName: 'Ana Ruiz' })).toBe('Ana Ruiz');
  });

  it('is never an email address, and null without a name', () => {
    expect(personName({ displayName: 'ana@example.com', providerDisplayName: 'Ana Ruiz' })).toBeNull();
    expect(personName({ displayName: null, providerDisplayName: 'ana@example.com' })).toBeNull();
    expect(personName({ displayName: null, providerDisplayName: null })).toBeNull();
    expect(personName(null)).toBeNull();
    expect(personName(undefined)).toBeNull();
  });
});

describe('canSaveVerified', () => {
  const call = (sql: unknown, over: Record<string, unknown> = {}) => ({ name: 'query_database', args: { sql }, ...over });
  const complete = (metadata: unknown) => canSaveVerified({ status: 'complete', metadata });
  const toolCalls = [call('SELECT 1')];

  it('allows a finished answer with a query, the last one of the executor', () => {
    expect(complete({ toolCalls: [call('SELECT 0'), call('  SELECT 1  ')] })).toEqual({ allowed: true, reason: null, sql: 'SELECT 1' });
    expect(
      complete({
        toolCalls: [
          call('SELECT 1', { phase: 'executor' }),
          call('SELECT verify', { phase: 'verifier' }),
          call('SELECT pilot', { result: 'Pilot run: 0 rows' }),
          { name: 'list_datasets', args: { sql: 'SELECT other' } },
          call('   '),
          call(42),
        ],
      }),
    ).toEqual({ allowed: true, reason: null, sql: 'SELECT 1' });
  });

  it.each(['failed', 'cancelled', 'clarification_needed'])('not_finished for status %s', (status) => {
    expect(canSaveVerified({ status, metadata: { toolCalls } })).toEqual({ allowed: false, reason: 'not_finished', sql: null });
  });

  it('verification_failed for a failed report, by status or by passed', () => {
    for (const verificationReport of [{ status: 'failed' }, { passed: false }]) {
      expect(complete({ toolCalls, verificationReport })).toEqual({ allowed: false, reason: 'verification_failed', sql: null });
    }
    for (const verificationReport of [{ status: 'passed' }, { passed: true }, { status: 'inconclusive', passed: false }]) {
      expect(complete({ toolCalls, verificationReport }).allowed).toBe(true);
    }
  });

  it('cross_connection for an answer over several connections', () => {
    expect(complete({ toolCalls, crossSource: { queries: 2 } })).toEqual({ allowed: false, reason: 'cross_connection', sql: null });
  });

  it('no_sql when no query was run', () => {
    for (const metadata of [null, {}, { toolCalls: [] }, { toolCalls: 'x' }]) {
      expect(complete(metadata)).toEqual({ allowed: false, reason: 'no_sql', sql: null });
    }
  });

  it('already_verified while an active verified query was saved from the answer, before any other reason (#1062)', () => {
    const no = { allowed: false, reason: 'already_verified', sql: null };
    expect(canSaveVerified({ status: 'complete', metadata: { toolCalls } }, true)).toEqual(no);
    for (const message of [
      { status: 'failed', metadata: { toolCalls } },
      { status: 'complete', metadata: { toolCalls, verificationReport: { status: 'failed' } } },
      { status: 'complete', metadata: { toolCalls, crossSource: { queries: 2 } } },
      { status: 'complete', metadata: null },
    ]) {
      expect(canSaveVerified(message, true)).toEqual(no);
    }
    // Not said: the answer is judged as before, also when it used a verified query
    expect(canSaveVerified({ status: 'complete', metadata: { toolCalls, usedVerifiedQuery: true } }, false)).toEqual({ allowed: true, reason: null, sql: 'SELECT 1' });
    expect(canSaveVerified({ status: 'complete', metadata: { toolCalls } })).toEqual({ allowed: true, reason: null, sql: 'SELECT 1' });
  });
});

describe('SAVABLE_METADATA_KEYS', () => {
  it('are every key canSaveVerified reads', () => {
    const read = new Set<PropertyKey>();
    const watched = (stored: object) => new Proxy(stored, { get: (target: any, key) => (read.add(key), target[key]) });
    const toolCalls = [{ name: 'query_database', args: { sql: 'SELECT 1' } }];
    for (const stored of [{ toolCalls }, { toolCalls, crossSource: {} }, { toolCalls, verificationReport: { status: 'failed' } }, {}]) {
      canSaveVerified({ status: 'complete', metadata: watched(stored) });
    }
    expect([...read].sort()).toEqual([...SAVABLE_METADATA_KEYS].sort());
  });
});
