// The words of a person's daily AI budget (#998, docs/specs/AI-USAGE.md, "Reaching the cap").
import { TOKEN_BUDGET_EXCEEDED } from '../../services/errorCodes';
import { formatTime } from '../../ui/time';
import { toValidDate, zoneOffsetMinutes } from '../../ui/timeZone';

/** The count starts again at 00:00 UTC for everyone. */
export const RESETS_AT = '12:00 AM UTC';

/**
 * "12:00 AM UTC (18:00 for you)": the reset on the person's own clock too, left
 * out when their clock reads UTC.
 */
export function resetText(resetsAt: string, timeZone: string): string {
  if (!toValidDate(resetsAt) || zoneOffsetMinutes(timeZone, resetsAt) === 0) return RESETS_AT;
  return `${RESETS_AT} (${formatTime(resetsAt, { timeZone })} for you)`;
}

/** Under a question box that is switched off. */
export const ASK_AGAIN_TEXT = `You can ask again at ${RESETS_AT}`;

/** Beside a retry button that is switched off. */
export const RETRY_TEXT = `You can retry at ${RESETS_AT}.`;

/** Why a background job stopped. */
export const BUDGET_STOP_TEXT = `It stopped because you reached today's AI budget. ${RETRY_TEXT}`;

/** The status of a job card for it. */
export const BUDGET_STOP_STATUS = `Stopped. ${BUDGET_STOP_TEXT}`;

export const isBudgetStop = (code: string | null | undefined): boolean => code === TOKEN_BUDGET_EXCEEDED;
