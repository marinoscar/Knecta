import {
  buildConversationContext,
  ConversationContextResult,
  ConversationMessage,
  conversationUse,
  estimateTokens,
  MESSAGE_TEXT_MAX_CHARS,
} from '../conversation-context';
import { TURN_SUMMARY_SQL_MAX_CHARS, TurnSummary } from '../turn-summary';
import { buildSqlBuilderFollowUpSection } from '../../prompts/follow-up.prompt';
import { conversationCaveats, CONVERSATION_NOT_USED_CAVEAT } from '../../utils/result-caveats';

function summary(n: number, sql: string[], overrides: Partial<TurnSummary> = {}): TurnSummary {
  return {
    version: 1,
    question: `question ${n}`,
    route: 'simple',
    followUpOf: null,
    datasets: [`dataset_${n}`],
    relationshipsUsed: [],
    metrics: ['revenue'],
    metricDefinitions: [{ name: 'revenue', expression: 'SUM(amount)' }],
    filters: [`filter_${n}`],
    timeWindow: `window_${n}`,
    grain: 'total',
    sql,
    resultShape: { columns: ['revenue'], rowCount: 1 },
    assumptions: [],
    ...overrides,
  };
}

function turn(n: number, sql: string[], answer = `answer ${n}`): ConversationMessage[] {
  return [
    { role: 'user', content: `question ${n}`, status: 'complete', metadata: {} },
    { role: 'assistant', content: answer, status: 'complete', metadata: { turnSummary: summary(n, sql) } },
  ];
}

describe('buildConversationContext', () => {
  it('returns empty text and no previous turn for a new chat', () => {
    const ctx = buildConversationContext([]);
    expect(ctx.text).toBe('');
    expect(ctx.previousTurn).toBeNull();
  });

  it('includes the full SQL, filters and time window of the most recent turn', () => {
    const sql = "SELECT status, COUNT(*) FROM orders WHERE status <> 'Cancelled' AND order_date >= DATE '2024-01-01' GROUP BY status";
    const ctx = buildConversationContext([...turn(1, ['SELECT 1']), ...turn(2, [sql])]);

    expect(ctx.previousTurn?.question).toBe('question 2');
    expect(ctx.text).toContain(sql);
    expect(ctx.text).toContain('#### Turn 2 (most recent)');
    expect(ctx.text).toContain('Filters: filter_2');
    expect(ctx.text).toContain('Time window: window_2');
    expect(ctx.text).toContain('Metric definition: revenue = SUM(amount)');
    expect(ctx.text).toContain('User: question 2');
  });

  describe('a time window stored as a placeholder (#952)', () => {
    const storedSummary = (timeWindow: string) => ({ turnSummary: summary(1, ['SELECT 1'], { timeWindow }) });
    // Older messages without a turn summary: rebuilt from the plan, or from the lineage alone
    const olderPlan = (timeWindow: string) => ({
      plan: { complexity: 'simple', metrics: [], filters: [], timeWindow, grain: '', ambiguities: [], steps: [{ id: 1, datasets: ['t'] }] },
    });
    const olderLineage = (timeWindow: string) => ({ dataLineage: { datasets: ['t'], joins: [], timeWindow, filters: [], grain: '', rowCount: 1 } });
    const contextOf = (metadata: unknown) =>
      buildConversationContext([
        { role: 'user', content: 'q', status: 'complete' },
        { role: 'assistant', content: 'a', status: 'complete', metadata },
      ]);

    describe.each([
      ['stored summary', storedSummary],
      ['plan', olderPlan],
      ['lineage', olderLineage],
    ])('%s', (_name, metadataOf) => {
      it.each(['null', 'NULL', ',', '/', 'None', 'n/a', ''])('%j is "none" for the next question', (text) => {
        const ctx = contextOf(metadataOf(text));
        expect(ctx.text).toContain('Time window: none\n');
        expect(ctx.previousTurn!.timeWindow).toBeNull();
        const followUp = buildSqlBuilderFollowUpSection({ followUpOf: 'previous' }, { ...ctx.previousTurn!, sql: ['SELECT 1'] });
        expect(followUp).toContain('Previous time window: none\n');
      });

      it('a real period is kept', () => {
        expect(contextOf(metadataOf('Q3 2025')).text).toContain('Time window: Q3 2025\n');
      });
    });

    it('does not change the stored message', () => {
      const metadata = storedSummary('null');
      contextOf(metadata);
      expect(metadata.turnSummary.timeWindow).toBe('null');
    });
  });

  it('keeps at most the last 3 data turns', () => {
    const ctx = buildConversationContext([
      ...turn(1, ['SELECT 1']),
      ...turn(2, ['SELECT 2']),
      ...turn(3, ['SELECT 3']),
      ...turn(4, ['SELECT 4']),
    ]);
    expect(ctx.stats.dataTurns).toBe(3);
    expect(ctx.text).not.toContain('Question: question 1');
    expect(ctx.text).toContain('Question: question 4');
  });

  it('caps a very long SQL at 4,000 characters and stays within the default budget', () => {
    const long = 'SELECT ' + 'some_long_column_name, '.repeat(2000) + 'x FROM t';
    const messages: ConversationMessage[] = [
      { role: 'user', content: 'q', status: 'complete' },
      // Older metadata path: the summary is rebuilt and the SQL capped
      {
        role: 'assistant',
        content: 'a',
        status: 'complete',
        metadata: {
          plan: { complexity: 'simple', metrics: [], filters: [], timeWindow: null, grain: '', ambiguities: [], steps: [{ id: 1, datasets: ['t'] }] },
          stepResults: [{ stepId: 1, strategy: 'sql', sqlResult: { rowCount: 1, columns: ['x'], data: '' } }],
          toolCalls: [{ phase: 'executor', stepId: 1, name: 'query_database', args: { sql: long }, result: '1 rows' }],
        },
      },
    ];
    const ctx = buildConversationContext(messages);

    expect(ctx.previousTurn!.sql[0].length).toBe(TURN_SUMMARY_SQL_MAX_CHARS);
    expect(ctx.text).toContain(long.slice(0, 3000));
    expect(ctx.text).not.toContain(long);
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(6000);
    expect(ctx.stats.latestSqlCut).toBe(false);
  });

  it('respects a small budget: older SQL, then old messages, then old turns are dropped; the latest SQL stays', () => {
    const big = (n: number) => `SELECT ${'c, '.repeat(600)}${n} FROM t${n}`; // ~1,800 chars each
    const messages = [
      ...turn(1, [big(1)], 'x'.repeat(2000)),
      ...turn(2, [big(2)], 'y'.repeat(2000)),
      ...turn(3, [big(3)], 'z'.repeat(2000)),
    ];
    const budget = 1000;
    const ctx = buildConversationContext(messages, budget);

    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(budget);
    expect(ctx.text).toContain(big(3)); // the most recent full SQL survives
    expect(ctx.text).not.toContain(big(1));
    expect(ctx.stats.droppedOlderSql).toBeGreaterThan(0);
    expect(ctx.stats.droppedMessages).toBeGreaterThan(0);
    expect(ctx.stats.latestSqlCut).toBe(false);
  });

  it('drops the oldest messages first', () => {
    const messages: ConversationMessage[] = [];
    for (let i = 1; i <= 10; i++) {
      messages.push({ role: i % 2 ? 'user' : 'assistant', content: `msg-${i} ` + 'w'.repeat(480), status: 'complete' });
    }
    const ctx = buildConversationContext(messages, 700);
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(700);
    expect(ctx.text).toContain('msg-10');
    expect(ctx.text).not.toContain('msg-1 ');
  });

  it('cuts the latest SQL only as a last resort and says so', () => {
    const huge = Array.from({ length: 3 }, (_, i) => `SELECT ${'col, '.repeat(900)}${i} FROM t`);
    const ctx = buildConversationContext(turn(1, huge), 1000);
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(1000);
    expect(ctx.stats.latestSqlCut).toBe(true);
    expect(ctx.text).toContain('cut to fit the conversation context budget');
  });

  it('caps ordinary message text at 500 characters but keeps clarification exchanges in full', () => {
    const longAnswer = 'L'.repeat(900);
    const clarification = 'Which revenue do you mean? ' + 'C'.repeat(700);
    const clarificationAnswer = 'Net revenue, excluding returns. ' + 'A'.repeat(700);
    const ctx = buildConversationContext([
      { role: 'user', content: 'first', status: 'complete' },
      { role: 'assistant', content: longAnswer, status: 'complete' },
      { role: 'user', content: 'revenue?', status: 'complete' },
      { role: 'assistant', content: clarification, status: 'clarification_needed' },
      { role: 'user', content: clarificationAnswer, status: 'complete' },
    ]);
    expect(ctx.text).toContain('L'.repeat(MESSAGE_TEXT_MAX_CHARS) + '…');
    expect(ctx.text).not.toContain('L'.repeat(MESSAGE_TEXT_MAX_CHARS + 1));
    expect(ctx.text).toContain(clarification);
    expect(ctx.text).toContain(clarificationAnswer);
  });

  it('still produces context for old messages without a summary (text only)', () => {
    const ctx = buildConversationContext([
      { role: 'user', content: 'How many customers?', status: 'complete', metadata: {} },
      { role: 'assistant', content: 'There are 120 customers.', status: 'complete', metadata: { toolCalls: [] } },
    ]);
    expect(ctx.previousTurn).toBeNull();
    expect(ctx.text).toContain('User: How many customers?');
    expect(ctx.text).toContain('Assistant: There are 120 customers.');
    expect(ctx.text).not.toContain('Previous data turns');
  });
});

describe('conversationUse (#1107)', () => {
  const stats = (over: Partial<ConversationContextResult['stats']> = {}): ConversationContextResult['stats'] => ({
    budgetTokens: 6000,
    estimatedTokens: 100,
    dataTurns: 2,
    messages: 6,
    droppedMessages: 0,
    droppedTurns: 0,
    droppedOlderSql: 0,
    latestSqlCut: false,
    ...over,
  });

  it('is null when nothing was dropped and every message was read', () => {
    expect(conversationUse(stats(), 6, 6)).toBeNull();
    expect(conversationUse(stats(), 0, 0)).toBeNull();
    // A count lower than the read (a message removed between the two) is not "older messages"
    expect(conversationUse(stats(), 10, 9)).toBeNull();
  });

  it('reports messages dropped to fit the budget', () => {
    expect(conversationUse(stats({ droppedMessages: 3 }), 8, 8)).toEqual({
      read: 8,
      dataTurns: 2,
      droppedMessages: 3,
      droppedTurns: 0,
      olderMessages: 0,
    });
  });

  it('reports turn summaries dropped to fit the budget', () => {
    expect(conversationUse(stats({ droppedTurns: 2, dataTurns: 1 }), 8, 8)).toEqual({
      read: 8,
      dataTurns: 1,
      droppedMessages: 0,
      droppedTurns: 2,
      olderMessages: 0,
    });
  });

  it('reports messages older than the ones read', () => {
    expect(conversationUse(stats(), 10, 27)).toEqual({ read: 10, dataTurns: 2, droppedMessages: 0, droppedTurns: 0, olderMessages: 17 });
  });

  it('does not report the loss of older SQL or the cut of the latest SQL alone', () => {
    expect(conversationUse(stats({ droppedOlderSql: 2, latestSqlCut: true }), 6, 6)).toBeNull();
  });

  it('agrees with a built context: older SQL dropped alone is not reported', () => {
    const big = `SELECT ${'c, '.repeat(600)}1 FROM t`;
    const messages = [...turn(1, [big]), ...turn(2, ['SELECT 2'])];
    const ctx = buildConversationContext(messages, 400);
    expect(ctx.stats).toMatchObject({ droppedOlderSql: 1, droppedMessages: 0, droppedTurns: 0 });
    expect(conversationUse(ctx.stats, messages.length, messages.length)).toBeNull();
  });
});

describe('conversationCaveats (#1107)', () => {
  it('gives one caveat when part of the conversation was not used', () => {
    expect(conversationCaveats({ read: 10, dataTurns: 3, droppedMessages: 2, droppedTurns: 1, olderMessages: 5 })).toEqual([
      CONVERSATION_NOT_USED_CAVEAT,
    ]);
    expect(CONVERSATION_NOT_USED_CAVEAT).toBe('Earlier parts of this conversation were not used for this answer.');
  });

  it.each([null, undefined])('gives none for %s', (info) => {
    expect(conversationCaveats(info)).toEqual([]);
  });
});
