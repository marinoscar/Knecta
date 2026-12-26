// The addresses of the Answers screens (epic #971).

export const ANSWERS_PATH = '/admin/settings/answers';

/** The Settings tab (ANS.9, #980). */
export const ANSWERS_SETTINGS_PATH = `${ANSWERS_PATH}?tab=settings`;

/** The same with the ontology of its "Rebuild usage" card chosen, as the API links a rebuild. */
export const rebuildUsagePath = (ontologyId: string): string => `${ANSWERS_SETTINGS_PATH}&ontology=${encodeURIComponent(ontologyId)}`;

/** The page of one answer in Administration (`data_agent:diagnostics`). */
export const answerPath = (ontologyId: string, messageId: string): string =>
  `${ANSWERS_PATH}/${encodeURIComponent(ontologyId)}/${encodeURIComponent(messageId)}`;

/** The same page for a reviewer who manages the ontology (`ontologies:write`), outside Administration. */
export const ontologyAnswerPath = (ontologyId: string, messageId: string): string =>
  `/ontologies/${encodeURIComponent(ontologyId)}/answers/${encodeURIComponent(messageId)}`;

/** The router state of a link to one answer: the list's query string, so that "back" restores the list. */
export interface AnswerLinkState {
  listSearch: string;
}
