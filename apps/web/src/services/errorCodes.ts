/** API error codes the UI reacts to (the `code` field of an error body). */

/** 409 on a new chat or message for an ontology switched off for the Data Agent. */
export const ONTOLOGY_NOT_AVAILABLE = 'ONTOLOGY_NOT_AVAILABLE';

/** 409 on anything asked of an ontology that is being deleted. */
export const ONTOLOGY_DELETING = 'ONTOLOGY_DELETING';

/** 504 on a request that waited for a warehouse or a model too long: stopped, nothing changed. */
export const REQUEST_TIMED_OUT = 'REQUEST_TIMED_OUT';

/** True when `err` is an HTTP answer with this status. */
export function hasErrorStatus(err: unknown, status: number): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: unknown }).status === status;
}

/** True when `err` (an `ApiError` or any error with a `code`) carries `code`. */
export function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;
}
