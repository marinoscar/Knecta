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

/** 403 on a question for a model the person may not use (any more); no message was made (#1394). */
export const MODEL_NOT_AVAILABLE = 'MODEL_NOT_AVAILABLE';

/** 409 on Stop for a generation run that has ended (#821). */
export const RUN_ENDED = 'RUN_ENDED';

/** 429 on work that needs an AI model, and the code of a job that stopped: the person reached the daily token cap (#998). */
export const TOKEN_BUDGET_EXCEEDED = 'TOKEN_BUDGET_EXCEEDED';

/** 404 on a version that was never recorded or was deleted because of its age (#1166). */
export const HISTORY_VERSION_NOT_FOUND = 'HISTORY_VERSION_NOT_FOUND';

/** 404 on an element no recorded version names (#1166). */
export const HISTORY_ELEMENT_NOT_FOUND = 'HISTORY_ELEMENT_NOT_FOUND';

/** 409 on a version whose stored copy does not match what was recorded (#1166). */
export const HISTORY_UNREADABLE = 'HISTORY_UNREADABLE';

/** 422 on the name of a pinned version (#1170). */
export const PIN_NAME_INVALID = 'PIN_NAME_INVALID';

/** 409 on a write or preview of a semantic model over a version that is not the current one. */
export const MODEL_VERSION_STALE = 'MODEL_VERSION_STALE';

/** 409 on a new draft of a semantic model for a person who has as many as Knecta keeps (#1340). */
export const DRAFT_LIMIT = 'DRAFT_LIMIT';

/** 404 on a draft that was deleted, whose run started, or that is somebody else's (#1340). */
export const DRAFT_NOT_FOUND = 'DRAFT_NOT_FOUND';
/** A run was asked for while the draft kept changing. */
export const DRAFT_CHANGED = 'DRAFT_CHANGED';
/** A draft without a name or without tables cannot start a run. */
export const DRAFT_INCOMPLETE = 'DRAFT_INCOMPLETE';

/** 409 on a context that is saved, or a run that is started, while one of its files is read (#1337, #1340). */
export const CONTEXT_FILE_READING = 'CONTEXT_FILE_READING';

/** 404 on a file of a context that was removed (#1337). */
export const CONTEXT_FILE_NOT_FOUND = 'CONTEXT_FILE_NOT_FOUND';

/** 409 on a new model with the name of another one. */
export const SEMANTIC_MODEL_NAME_TAKEN = 'SEMANTIC_MODEL_NAME_TAKEN';

/** 409 on switching query history on for a connection while an administrator has it off for all (#1349). */
export const QUERY_HISTORY_DISABLED = 'QUERY_HISTORY_DISABLED';
/** 422 on the query history of a type of connection that Knecta cannot read it from. */
export const QUERY_HISTORY_NOT_SUPPORTED = 'QUERY_HISTORY_NOT_SUPPORTED';

/** 403 on a question in a chat whose ontology the person no longer has access to (`docs/specs/ACCESS-CONTROL.md` §9). */
export const ONTOLOGY_ACCESS_REMOVED = 'ONTOLOGY_ACCESS_REMOVED';

/** 403 on an action that needs a higher level on the item than the person has (`docs/specs/ACCESS-CONTROL.md`). */
export const ACCESS_LEVEL_REQUIRED = 'ACCESS_LEVEL_REQUIRED';

/** 403 on a change of a semantic model that needs a connection the person may not use. */
export const CONNECTION_ACCESS_REQUIRED = 'CONNECTION_ACCESS_REQUIRED';

/** 403 on creating a connection, or changing where or how it signs in, for a person who may not. */
export const CONNECTION_CREATION_RESTRICTED = 'CONNECTION_CREATION_RESTRICTED';

/** 400 on a changed address of a connection without its password. */
export const CONNECTION_PASSWORD_REQUIRED = 'CONNECTION_PASSWORD_REQUIRED';

/** What the codes of sharing mean, wherever such an error is shown. */
const ACCESS_SENTENCES: Partial<Record<string, string>> = {
  [ACCESS_LEVEL_REQUIRED]: 'Your access does not allow this. Ask the owner to share it with you for more.',
  [CONNECTION_ACCESS_REQUIRED]: 'This needs access to a connection of the semantic model. You can still edit names, descriptions and synonyms.',
  [CONNECTION_PASSWORD_REQUIRED]: 'Enter the password again to change where or how Knecta connects.',
  LEVEL_NOT_ALLOWED: 'A connection can only be shared as “Can use”.',
  SUBJECT_NOT_FOUND: 'This person or group no longer exists. Search again.',
  SUBJECT_IS_OWNER: 'This person owns it, so they already have full access.',
  OWNER_NOT_ALLOWED: 'This person cannot own it. Choose someone active whose role can create such items.',
  GROUP_NAME_TAKEN: 'A group with this name exists already. Choose another name.',
  GROUP_NOT_FOUND: 'This group no longer exists.',
  USERS_NOT_FOUND: 'One of these people no longer exists. Remove them and try again.',
  GRANT_NOT_FOUND: 'This access was already removed.',
};

/** The plain sentence of an error code of access and sharing; undefined for any other. */
export const accessSentence = (code: string | undefined): string | undefined => (code === undefined ? undefined : ACCESS_SENTENCES[code]);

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
