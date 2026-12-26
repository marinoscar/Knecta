import type { DataAgentAnswerUsage } from '@prisma/client';
import { csvCell } from '../../common/utils/csv';
import type { UsageExportFormat } from './dto/usage-query.dto';

/**
 * The download of usage records (QU.5, #1056): its columns and the two file
 * formats. Pure functions. Every column of the record but `id`, and nothing
 * else: no question, name of a person or email.
 */

/** Most records in one file; `X-Usage-Truncated: true` when more match. */
export const USAGE_EXPORT_MAX = 50_000;

export const USAGE_EXPORT_CONTENT_TYPES: Record<UsageExportFormat, string> = {
  csv: 'text/csv; charset=utf-8',
  jsonl: 'application/x-ndjson; charset=utf-8',
};

type ExportColumn = Exclude<keyof DataAgentAnswerUsage, 'id'>;
type Cell = string | number | string[] | null;

const COLUMN_NAMES: Record<ExportColumn, string> = {
  ontologyId: 'ontology_id',
  messageId: 'message_id',
  chatId: 'chat_id',
  userId: 'user_id',
  answeredAt: 'answered_at',
  mode: 'mode',
  tier: 'tier',
  outcome: 'outcome',
  cannotAnswerReason: 'cannot_answer_reason',
  durationMs: 'duration_ms',
  llmCalls: 'llm_calls',
  tokensTotal: 'tokens_total',
  evidenceSource: 'evidence_source',
  statementCount: 'statement_count',
  sqlFingerprint: 'sql_fingerprint',
  pattern: 'pattern',
  patternKey: 'pattern_key',
  patternStatus: 'pattern_status',
  patternGaps: 'pattern_gaps',
  periodKind: 'period_kind',
  verifiedQueryId: 'verified_query_id',
  nearestVerifiedQueryId: 'nearest_verified_query_id',
  nearestVerifiedScore: 'nearest_verified_score',
  deriveVersion: 'derive_version',
  createdAt: 'created_at',
};
const COLUMNS = Object.entries(COLUMN_NAMES) as Array<[ExportColumn, string]>;

function cellOf(row: DataAgentAnswerUsage, column: ExportColumn): Cell {
  const value = row[column];
  if (column === 'pattern') return value === null ? null : JSON.stringify(value);
  return value instanceof Date ? value.toISOString() : (value as Cell);
}

/** What stands before the first record: in CSV a byte order mark, so that Excel reads the accents, and the column names. */
export function usageFileHead(format: UsageExportFormat): string {
  return format === 'csv' ? `\uFEFF${COLUMNS.map(([, name]) => name).join(',')}\r\n` : '';
}

/** One record as a line. In CSV the gap codes are joined with `;` and text is never a formula. */
export function usageFileLine(format: UsageExportFormat, row: DataAgentAnswerUsage): string {
  const cells = COLUMNS.map(([column, name]) => [name, cellOf(row, column)] as const);
  if (format === 'jsonl') return `${JSON.stringify(Object.fromEntries(cells))}\n`;
  return `${cells.map(([, cell]) => csvCell(Array.isArray(cell) ? cell.join(';') : cell)).join(',')}\r\n`;
}
