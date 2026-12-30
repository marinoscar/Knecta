import { REQUEST_ERROR_MESSAGE } from '../../services/http';
import { leftBehindText } from '../../utils/leftBehind';
import { ASK_AGAIN_TEXT } from '../ai-usage/budgetText';

/** Codes of `metadata.error` that only an answer has (#817); the others are in `leftBehindText`. */
const ANSWER_ERROR_TEXT: Record<string, string> = {
  setup_failed: 'The answer could not be started. No data was queried. Please try again.',
  budget_exceeded: `You reached today's AI budget before this question was answered. ${ASK_AGAIN_TEXT}.`,
  provider_not_available:
    'The AI provider of this chat is switched off or has no model that is on. No data was queried. Choose another provider, or ask an administrator.',
  ontology_access_removed: 'You no longer have access to the ontology of this chat. No data was queried.',
  no_user_message: 'The question of this answer could not be found. Please ask it again.',
};

/** Why an answer failed, in words: from a code, or the message that older answers store. */
export function answerErrorText(error: string | null | undefined): string | null {
  if (!error) return null;
  const known = ANSWER_ERROR_TEXT[error] ?? leftBehindText(error);
  if (known) return known;
  // A code this page does not know yet says nothing to a person
  return /^[a-z]+(_[a-z]+)+$/.test(error) ? REQUEST_ERROR_MESSAGE : error;
}
