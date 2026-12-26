/**
 * BASELINE of epic #1101 (CTX.2, #1104): what the conversation context holds at
 * each turn of the fixture suite's follow-up chains, as the agent behaves
 * today. No model call and no database: each earlier answer is a
 * `turnSummary` built by the real `buildTurnSummary` from the question's
 * reference SQL, and the context is built by the real
 * `buildConversationContext` from the messages the agent reads.
 *
 * An intended change to the conversation context (or to the chains) changes
 * the table below: update it in the same PR and say why.
 */
import { loadQuestions, referencedTables, BenchmarkQuestion } from '../../../src/benchmarks/suites/questions';
import { questionChains } from '../../../src/benchmarks/runner/trial-order';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { buildTurnSummary } from '../../../src/data-agent/agent/conversation/turn-summary';
import {
  buildConversationContext,
  ConversationMessage,
  DEFAULT_CONVERSATION_BUDGET_TOKENS,
} from '../../../src/data-agent/agent/conversation/conversation-context';
import { QUESTIONS_PATH } from '../lib/pack';

/** "Step 2" of `agent.service.ts`: the newest 10 messages, the current question among them. */
const MESSAGES_READ = 10;

/** The WHERE conditions of a reference query, split on AND. */
function filtersOf(sql: string): string[] {
  const where = /\bWHERE\b([\s\S]*?)(\bGROUP BY\b|\bORDER BY\b|$)/i.exec(sql)?.[1] ?? '';
  return where.split(/\bAND\b/i).map((f) => f.trim()).filter(Boolean);
}

/** The stored question and answer of one earlier turn. */
function answeredTurn(q: BenchmarkQuestion, index: number): ConversationMessage[] {
  const sql = q.referenceSql!;
  const datasets = referencedTables(sql, FIXTURE_SCHEMA);
  const turnSummary = buildTurnSummary({
    question: q.question,
    plan: {
      complexity: 'simple',
      followUpOf: index === 0 ? null : 'previous',
      filters: filtersOf(sql),
      metrics: [],
      steps: [{ datasets }],
    } as any,
    querySpecs: [{ stepId: 1, fullSql: sql } as any],
    stepResults: [{ stepId: 1, sqlResult: { columns: [], rowCount: 1 } } as any],
  });
  return [
    { role: 'user', content: q.question, status: 'complete' },
    { role: 'assistant', content: `Answer ${index + 1}.`, status: 'complete', metadata: { turnSummary } },
  ];
}

/** The context the agent builds when turn `n` (1-based) of a chain is asked. */
function contextAtTurn(chain: BenchmarkQuestion[], n: number) {
  const messages: ConversationMessage[] = [
    ...chain.slice(0, n - 1).flatMap(answeredTurn),
    { role: 'user', content: chain[n - 1].question, status: 'complete' },
  ];
  const context = buildConversationContext(messages.slice(-MESSAGES_READ), DEFAULT_CONVERSATION_BUDGET_TOKENS);
  return { context, outside: Math.max(0, messages.length - MESSAGES_READ) };
}

const sqlBlock = (q: BenchmarkQuestion) => '```sql\n' + q.referenceSql!.trim() + '\n```';

/**
 * One row per turn: [turn, estimated tokens, data turns, messages kept,
 * dropped messages, dropped turns, dropped older SQL, first question present,
 * first SQL present, messages of the chat not read].
 */
type Row = [number, number, number, number, number, number, number, boolean, boolean, number];

const chains = questionChains(loadQuestions(QUESTIONS_PATH)).filter((c) => c[0].id.startsWith('fc_'));

function measure(chain: BenchmarkQuestion[]): Row[] {
  return chain.map((_, i) => {
    const { context, outside } = contextAtTurn(chain, i + 1);
    const s = context.stats;
    return [
      i + 1,
      s.estimatedTokens,
      s.dataTurns,
      s.messages,
      s.droppedMessages,
      s.droppedTurns,
      s.droppedOlderSql,
      context.text.includes(chain[0].question),
      i > 0 && context.text.includes(sqlBlock(chain[0])),
      outside,
    ];
  });
}

const BASELINE: Record<string, Row[]> = {
  fc_keep_corporate_orders: [
    [1, 24, 0, 1, 0, 0, 0, true, false, 0],
    [2, 157, 1, 3, 0, 0, 0, true, true, 0],
    [3, 295, 2, 5, 0, 0, 0, true, true, 0],
    [4, 441, 3, 7, 0, 0, 0, true, true, 0],
  ],
  fc_return_revenue_by_category: [
    [1, 26, 0, 1, 0, 0, 0, true, false, 0],
    [2, 232, 1, 3, 0, 0, 0, true, true, 0],
    [3, 432, 2, 5, 0, 0, 0, true, true, 0],
    [4, 536, 3, 7, 0, 0, 0, true, true, 0],
  ],
  fc_fresh_orders_texas: [
    [1, 22, 0, 1, 0, 0, 0, true, false, 0],
    [2, 160, 1, 3, 0, 0, 0, true, true, 0],
    [3, 275, 2, 5, 0, 0, 0, true, true, 0],
  ],
  fc_top_revenue_by_store: [
    [1, 28, 0, 1, 0, 0, 0, true, false, 0],
    [2, 218, 1, 3, 0, 0, 0, true, true, 0],
    [3, 439, 2, 5, 0, 0, 0, true, true, 0],
  ],
  fc_long_orders_2024: [
    [1, 16, 0, 1, 0, 0, 0, true, false, 0],
    [2, 136, 1, 3, 0, 0, 0, true, true, 0],
    [3, 262, 2, 5, 0, 0, 0, true, true, 0],
    [4, 406, 3, 7, 0, 0, 0, true, true, 0],
    [5, 502, 3, 9, 0, 0, 0, true, false, 0],
    [6, 540, 3, 10, 0, 0, 0, false, false, 1],
  ],
};

describe('conversation context of the fixture chains (baseline of epic #1101)', () => {
  const six = chains.find((c) => c.length === 6)!;

  it('covers the five chains', () => {
    expect(chains.map((c) => [c[0].id, c.length])).toEqual([
      ['fc_keep_corporate_orders', 4],
      ['fc_return_revenue_by_category', 4],
      ['fc_fresh_orders_texas', 3],
      ['fc_top_revenue_by_store', 3],
      ['fc_long_orders_2024', 6],
    ]);
  });

  it('records what each turn holds', () => {
    expect(Object.fromEntries(chains.map((c) => [c[0].id, measure(c)]))).toEqual(BASELINE);
  });

  it('stays within the budget at every turn', () => {
    for (const chain of chains) {
      for (let n = 1; n <= chain.length; n++) {
        expect(contextAtTurn(chain, n).context.stats.estimatedTokens).toBeLessThanOrEqual(DEFAULT_CONVERSATION_BUDGET_TOKENS);
      }
    }
  });

  it('holds the SQL of the first turn at turns 2 and 3 of every chain', () => {
    for (const chain of chains) {
      for (const n of [2, 3]) expect(contextAtTurn(chain, n).context.text).toContain(sqlBlock(chain[0]));
    }
  });

  it('at turn 6 no longer holds the first turn, only the last three', () => {
    const { context, outside } = contextAtTurn(six, 6);
    expect(context.stats.dataTurns).toBe(3);
    expect(context.text).not.toContain(sqlBlock(six[0]));
    expect(context.text).not.toContain(sqlBlock(six[1]));
    for (const q of six.slice(2, 5)) expect(context.text).toContain(sqlBlock(q));
    // The year set in turn 1 survives only through the SQL of the later turns.
    expect(context.text).not.toContain(six[0].question);
    expect(outside).toBe(1);
  });
});
