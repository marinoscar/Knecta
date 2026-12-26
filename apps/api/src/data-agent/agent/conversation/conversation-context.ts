/**
 * Conversation context, version 2 (DA2.16, issue #124).
 *
 * Replaces the string `agent.service.ts` used to build (500 characters of each
 * message, 200 of each tool call's arguments and result). The new context has:
 *
 * - the last 3 data turns as structured `turnSummary` blocks: the full SQL of
 *   the most recent turn, the SQL of older turns only while under the budget;
 * - the last messages' text, each capped at 500 characters;
 * - clarification questions and the user's answers to them, in full;
 * - a total budget (estimated tokens, chars / 4) with the oldest content
 *   dropped first.
 *
 * It also returns the most recent turn summary (`previousTurn`) for the
 * follow-up prompt sections and for grounding.
 */
import { TurnSummary, turnSummaryFromMetadata } from './turn-summary';
import type { ConversationUse } from '../types';
import { portableMetricExpression } from '../../../semantic-models/agent/metrics/portable-expression';

/** Default total budget of the conversation context, in estimated tokens. */
export const DEFAULT_CONVERSATION_BUDGET_TOKENS = 6000;
/** Number of data turns carried as summaries. */
export const MAX_DATA_TURNS = 3;
/** Characters kept of an ordinary message's text. */
export const MESSAGE_TEXT_MAX_CHARS = 500;

const BUDGET_TRUNCATED_MARKER = '\n-- [SQL cut to fit the conversation context budget]';

export interface ConversationMessage {
  role: string;
  content: string;
  status?: string;
  metadata?: unknown;
}

export interface ConversationContextResult {
  /** The text placed under "Previous Conversation" in the prompts. */
  text: string;
  /** Summary of the most recent data turn, or null when there is none. */
  previousTurn: TurnSummary | null;
  /** What was included and dropped, for logs and tests. */
  stats: {
    budgetTokens: number;
    estimatedTokens: number;
    dataTurns: number;
    messages: number;
    droppedMessages: number;
    droppedTurns: number;
    droppedOlderSql: number;
    latestSqlCut: boolean;
  };
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

interface DataTurn {
  /** Index of the assistant message in the message list. */
  index: number;
  summary: TurnSummary;
}

/**
 * Build the conversation context.
 *
 * @param messages previous messages, oldest first (complete and
 *   clarification_needed messages of the chat)
 * @param budgetTokens total budget in estimated tokens
 */
export function buildConversationContext(
  messages: ConversationMessage[],
  budgetTokens: number = DEFAULT_CONVERSATION_BUDGET_TOKENS,
): ConversationContextResult {
  const budget = Math.max(1, Math.floor(budgetTokens));

  // ── Data turns: assistant answers with a summary (stored or rebuilt) ──
  const allTurns: DataTurn[] = [];
  messages.forEach((m, index) => {
    if (m.role !== 'assistant' || (m.status && m.status !== 'complete')) return;
    const question = precedingUserText(messages, index);
    const summary = turnSummaryFromMetadata(m.metadata, question);
    if (summary) allTurns.push({ index, summary });
  });
  const turns = allTurns.slice(-MAX_DATA_TURNS);
  const previousTurn = turns.length > 0 ? turns[turns.length - 1].summary : null;

  // ── Message lines (oldest first); clarification exchanges kept in full ──
  const messageLines = messages.map((m, i) => messageLine(m, isClarificationExchange(messages, i)));

  // ── Fit to the budget, dropping the oldest content first ──
  // State: which older turns keep their SQL, which turns and messages are kept.
  const olderSql = turns.slice(0, -1).map(() => true);
  const turnKept = turns.map(() => true);
  let firstMessage = 0;
  let latestSql = previousTurn ? [...previousTurn.sql] : [];
  let latestSqlCut = false;

  const render = () =>
    renderContext(
      turns.map((t, i) => {
        if (!turnKept[i]) return null;
        const isLatest = i === turns.length - 1;
        const sql = isLatest ? latestSql : olderSql[i] ? t.summary.sql : [];
        return { summary: t.summary, sql, isLatest, sqlOmitted: !isLatest && !olderSql[i] && t.summary.sql.length > 0 };
      }),
      messageLines.slice(firstMessage),
    );

  let text = render();
  let droppedOlderSql = 0;
  let droppedTurns = 0;

  // 1. SQL of older turns, oldest first
  for (let i = 0; i < olderSql.length && estimateTokens(text) > budget; i++) {
    if (turns[i].summary.sql.length === 0) continue;
    olderSql[i] = false;
    droppedOlderSql++;
    text = render();
  }
  // 2. Oldest messages
  while (firstMessage < messageLines.length && estimateTokens(text) > budget) {
    firstMessage++;
    text = render();
  }
  // 3. Older turn summaries, oldest first
  for (let i = 0; i < turns.length - 1 && estimateTokens(text) > budget; i++) {
    turnKept[i] = false;
    droppedTurns++;
    text = render();
  }
  // 4. Last resort: cut the most recent turn's SQL, earliest steps first
  if (previousTurn && estimateTokens(text) > budget) {
    latestSqlCut = true;
    while (latestSql.length > 1 && estimateTokens(text) > budget) {
      latestSql = latestSql.slice(1);
      text = render();
    }
    if (latestSql.length === 1 && estimateTokens(text) > budget) {
      const overChars = (estimateTokens(text) - budget) * 4;
      const keep = Math.max(0, latestSql[0].length - overChars - BUDGET_TRUNCATED_MARKER.length);
      latestSql = [latestSql[0].slice(0, keep) + BUDGET_TRUNCATED_MARKER];
      text = render();
    }
  }

  return {
    text,
    previousTurn,
    stats: {
      budgetTokens: budget,
      estimatedTokens: estimateTokens(text),
      dataTurns: turnKept.filter(Boolean).length,
      messages: messageLines.length - firstMessage,
      droppedMessages: firstMessage,
      droppedTurns,
      droppedOlderSql,
      latestSqlCut,
    },
  };
}

/**
 * What of the conversation was not used (#1107), or null when all of it was:
 * messages or turn summaries dropped to fit the budget, or messages of the chat
 * older than the ones read. Dropping only the SQL of an older turn is not
 * reported: its summary is still there.
 *
 * @param read messages read as history (the current question included)
 * @param total messages of the chat the history read could have returned
 */
export function conversationUse(stats: ConversationContextResult['stats'], read: number, total: number): ConversationUse | null {
  const olderMessages = Math.max(0, total - read);
  if (stats.droppedMessages <= 0 && stats.droppedTurns <= 0 && olderMessages <= 0) return null;
  return { read, dataTurns: stats.dataTurns, droppedMessages: stats.droppedMessages, droppedTurns: stats.droppedTurns, olderMessages };
}

function precedingUserText(messages: ConversationMessage[], index: number): string {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].content ?? '';
    if (messages[i].role === 'assistant') break;
  }
  return '';
}

/**
 * A clarification question (assistant, `clarification_needed`) or the user's
 * answer right after one: both are kept in full.
 */
function isClarificationExchange(messages: ConversationMessage[], index: number): boolean {
  const m = messages[index];
  if (m.role === 'assistant') return m.status === 'clarification_needed';
  const prev = messages[index - 1];
  return m.role === 'user' && !!prev && prev.role === 'assistant' && prev.status === 'clarification_needed';
}

function messageLine(m: ConversationMessage, full: boolean): string {
  const role = m.role === 'user' ? 'User' : 'Assistant';
  const content = m.content ?? '';
  const text = full || content.length <= MESSAGE_TEXT_MAX_CHARS ? content : content.slice(0, MESSAGE_TEXT_MAX_CHARS) + '…';
  return `${role}: ${text}`;
}

interface RenderedTurn {
  summary: TurnSummary;
  sql: string[];
  isLatest: boolean;
  sqlOmitted: boolean;
}

function renderContext(turns: Array<RenderedTurn | null>, messageLines: string[]): string {
  const kept = turns.filter((t): t is RenderedTurn => t !== null);
  const parts: string[] = [];
  if (kept.length > 0) {
    parts.push(
      '### Previous data turns (oldest first; the last one is the most recent answer)\n\n' +
        kept.map((t, i) => renderTurn(t, i + 1)).join('\n\n'),
    );
  }
  if (messageLines.length > 0) {
    parts.push('### Recent messages\n\n' + messageLines.join('\n\n'));
  }
  return parts.join('\n\n');
}

function renderTurn(t: RenderedTurn, n: number): string {
  const s = t.summary;
  const lines: string[] = [`#### Turn ${n}${t.isLatest ? ' (most recent)' : ''}`];
  lines.push(`Question: ${s.question || '(not recorded)'}`);
  if (s.route) lines.push(`Route: ${s.route}${s.followUpOf === 'previous' ? ' (follow-up of the turn before)' : ''}`);
  lines.push(`Datasets: ${list(s.datasets)}`);
  if (s.relationshipsUsed.length) lines.push(`Relationships used: ${list(s.relationshipsUsed)}`);
  if (s.metrics.length) lines.push(`Metrics: ${list(s.metrics)}`);
  for (const m of s.metricDefinitions ?? []) lines.push(`Metric definition: ${m.name} = ${portableMetricExpression(m.expression)}`);
  lines.push(`Filters: ${list(s.filters)}`);
  lines.push(`Time window: ${s.timeWindow || 'none'}`);
  if (s.grain) lines.push(`Grain: ${s.grain}`);
  const rows = s.resultShape.rowCount === null ? 'unknown' : String(s.resultShape.rowCount);
  lines.push(`Result: columns ${list(s.resultShape.columns)}; ${rows} rows`);
  if (s.assumptions.length) lines.push(`Assumptions: ${s.assumptions.join('; ')}`);
  if (s.verifiedQueryId) lines.push(`Verified query: ${s.verifiedQueryId}`);
  if (t.sql.length > 0) {
    t.sql.forEach((sql, i) => {
      lines.push(`SQL${t.sql.length > 1 ? ` (step ${i + 1})` : ''}:\n\`\`\`sql\n${sql}\n\`\`\``);
    });
  } else if (t.sqlOmitted) {
    lines.push('SQL: omitted to fit the context budget');
  }
  return lines.join('\n');
}

function list(values: string[]): string {
  return values.length ? values.join(', ') : 'none';
}
