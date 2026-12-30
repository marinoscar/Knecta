/**
 * The early `step_result` SSE event (DA2.10).
 *
 * Sent as soon as the Executor's SQL query for a step returns, so the client
 * can show the result table before the narrative starts. The stored message
 * is unaffected: it keeps the final content and metadata.
 */

import type { NumberFormat } from '../../../common/format/number-format';

export const STEP_RESULT_MAX_ROWS = 50;

export type StepResultCell = string | number | boolean | null;

export interface StepResultEvent {
  type: 'step_result';
  stepId: number;
  columns: string[];
  rows: StepResultCell[][];
  rowCount: number;
  truncated: boolean;
  /** Number format of each column, by position (NF.1); absent when no column has one. */
  formats?: Array<NumberFormat | null>;
}

/** Make a warehouse value safe for JSON (BigInt, Date, Buffer, objects). */
export function toCell(value: unknown): StepResultCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value.toISOString();
  if (Buffer.isBuffer(value)) return `<${value.length} bytes>`;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function buildStepResultEvent(
  stepId: number,
  data: { columns: string[]; rows: unknown[][]; rowCount: number },
  formats?: Array<NumberFormat | null> | null,
): StepResultEvent {
  const rows = (data.rows || []).slice(0, STEP_RESULT_MAX_ROWS).map((row) => row.map(toCell));
  const rowCount = typeof data.rowCount === 'number' ? data.rowCount : (data.rows || []).length;
  return {
    type: 'step_result',
    stepId,
    columns: data.columns,
    rows,
    rowCount,
    truncated: rowCount > rows.length,
    ...(formats?.some(Boolean) ? { formats } : {}),
  };
}
