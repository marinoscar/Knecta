/** API error codes the UI reacts to (the `code` field of an error body). */

/** 409 on a new chat or message for an ontology switched off for the Data Agent. */
export const ONTOLOGY_NOT_AVAILABLE = 'ONTOLOGY_NOT_AVAILABLE';

/** True when `err` (an `ApiError` or any error with a `code`) carries `code`. */
export function hasErrorCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;
}
