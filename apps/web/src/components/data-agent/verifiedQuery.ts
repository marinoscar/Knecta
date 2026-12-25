import type { DataChatMessage } from '../../types';
import { askedQuestion } from './clarificationReply';
import { verificationStatusOf } from './verificationStatus';

/**
 * The SQL an answer ran, to prefill "Save as verified query" (DA2.15): the last
 * `query_database` call of the executor (a repaired query is recorded as its
 * own call, so the last one is the one that ran). Null when the answer ran no
 * SQL.
 */
export function executedSqlOf(message: DataChatMessage): string | null {
  const calls = message.metadata?.toolCalls ?? [];
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i];
    if (call.name !== 'query_database') continue;
    if (call.phase && call.phase !== 'executor') continue;
    if (typeof call.result === 'string' && /^Pilot\b/i.test(call.result)) continue;
    const sql = call.args?.sql;
    if (typeof sql === 'string' && sql.trim()) return sql.trim();
  }
  return null;
}

/**
 * The SQL "Save as verified query" may offer for an answer, or null. An answer
 * whose verification failed is never offered: its SQL is known to be suspect,
 * and a verified query guides later answers (#555). Neither is one that joined
 * several connections: no single statement gives its result (#649).
 *
 * `canSaveVerified` in apps/api/src/data-agent/answers/answers.types.ts is the
 * server form of this function: keep the two in step.
 */
export function savableSqlOf(message: DataChatMessage): string | null {
  if (message.role !== 'assistant' || message.status !== 'complete') return null;
  if (verificationStatusOf(message.metadata?.verificationReport) === 'failed') return null;
  if (message.metadata?.crossSource) return null;
  return executedSqlOf(message);
}

/**
 * The verified query behind the "Based on a verified query" chip, or null. Not
 * shown when verification failed: the green chip would read as an approval next
 * to "Verification failed" (#555).
 */
export function verifiedQueryLabelOf(message: DataChatMessage) {
  if (verificationStatusOf(message.metadata?.verificationReport) === 'failed') return null;
  return message.metadata?.verifiedQueryUsed ?? null;
}

/** The user question an assistant message answers, whole when that message was a reply to a clarification. */
export function questionFor(messages: DataChatMessage[], index: number): string {
  return askedQuestion(messages, index) ?? '';
}
