import type { LastAnswer, OntologyAccess } from '../types';

export interface ChatOutcome {
  label: string;
  /** Theme colour of the line, when it differs from the muted default. */
  color?: string;
}

/**
 * The outcome of a chat's last answer, in words, from `lastAnswer` (never the message text);
 * "No access" when the person no longer has access to its ontology.
 * Shared by home's "Pick up where you left off" and the chat list.
 */
export function chatOutcome(last: LastAnswer | null | undefined, access?: OntologyAccess): ChatOutcome | null {
  if (access === 'none') return { label: 'No access' };
  if (!last) return null;
  switch (last.status) {
    case 'running':
      return last.mode === 'deep_research'
        ? { label: 'Deep research running', color: 'secondary.main' }
        : { label: 'Running' };
    case 'answered':
      if (last.verified) return { label: 'Verified answer' };
      if (last.caveatCount > 0) {
        return { label: `Answered, ${last.caveatCount} ${last.caveatCount === 1 ? 'caveat' : 'caveats'}` };
      }
      return { label: 'Answered' };
    case 'cannot_answer':
      return { label: 'Could not answer' };
    case 'clarification':
      return { label: 'Needs your reply' };
    case 'failed':
      return { label: 'Failed', color: 'error.main' };
    case 'stopped':
      return { label: 'Stopped' };
    default:
      return null;
  }
}
