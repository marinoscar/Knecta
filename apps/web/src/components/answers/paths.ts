// The addresses of the Answers screens (epic #971).

export const ANSWERS_PATH = '/admin/settings/answers';

/** The Settings tab (ANS.9, #980). */
export const ANSWERS_SETTINGS_PATH = `${ANSWERS_PATH}?tab=settings`;

/** Whether the page of one answer exists: its links stay hidden until it does (ANS.6, #977). */
export const ANSWER_PAGE_ENABLED: boolean = false;

export const answerPath = (ontologyId: string, messageId: string): string =>
  `${ANSWERS_PATH}/${encodeURIComponent(ontologyId)}/${encodeURIComponent(messageId)}`;

/** The router state of a link to one answer: the list's query string, so that "back" restores the list. */
export interface AnswerLinkState {
  listSearch: string;
}
