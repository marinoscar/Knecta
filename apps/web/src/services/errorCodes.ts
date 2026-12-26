/** API error codes the UI reacts to (the `code` field of an error body). */

/** 409 on a new chat or message for an ontology switched off for the Data Agent. */
export const ONTOLOGY_NOT_AVAILABLE = 'ONTOLOGY_NOT_AVAILABLE';

/** 409 on anything asked of an ontology that is being deleted. */
export const ONTOLOGY_DELETING = 'ONTOLOGY_DELETING';

/** 504 on a request that waited for a warehouse or a model too long: stopped, nothing changed. */
export const REQUEST_TIMED_OUT = 'REQUEST_TIMED_OUT';

/** 409 on a second stream request for an answer that is already being written (#817). */
export const ANSWER_IN_PROGRESS = 'ANSWER_IN_PROGRESS';

/** 409 on Stop for an answer that nothing writes (#817). */
export const ANSWER_NOT_RUNNING = 'ANSWER_NOT_RUNNING';

/** 404 on an answer older than the history that administrators can see (ANS.4, #975). */
export const ANSWER_OUTSIDE_HISTORY = 'ANSWER_OUTSIDE_HISTORY';

/** 409 on Stop for a generation run that has ended (#821). */
export const RUN_ENDED = 'RUN_ENDED';

/** 429 on work that needs an AI model, and the code of a job that stopped: the person reached the daily token cap (#998). */
export const TOKEN_BUDGET_EXCEEDED = 'TOKEN_BUDGET_EXCEEDED';

/** True when `err` is an HTTP answer with this status. */
export function hasErrorStatus(err: unknown, status: number): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: unknown }).status === status;
}

/** True when too many requests came in a short time. A 429 for the daily token cap is not that: the API's sentence says when to go on. */
export const isTooManyRequests = (err: unknown): boolean => hasErrorStatus(err, 429) && !hasErrorCode(err, TOKEN_BUDGET_EXCEEDED);

/** True when `err` (an `ApiError` or any error with a `code`) carries `code`. */
export function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;
}
