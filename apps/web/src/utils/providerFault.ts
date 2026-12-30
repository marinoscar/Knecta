/** What to say when a generation run fails, or cannot start, because of the AI provider (#1370). Pure. */

/** Where a provider is added and tested, in words. `ProviderPageLink` makes a link of it. */
export const LLM_PROVIDERS_PAGE = 'Administration > LLM providers';

/** What happened, then what to do: for a person who can open that page, and for everyone else. */
const FAULTS: Record<string, readonly [what: string, open: string, ask: string]> = {
  // The refusal of a start
  LLM_NOT_CONFIGURED: ['No AI provider is set up.', `Add one in ${LLM_PROVIDERS_PAGE}.`, 'Ask an administrator to add one.'],
  // The codes of a run
  llm_not_configured: ['The AI provider was removed before the run could start its work.', `Add one in ${LLM_PROVIDERS_PAGE}.`, 'Ask an administrator to add one.'],
  llm_key_refused: ['The AI provider refused the key.', `Check it in ${LLM_PROVIDERS_PAGE}.`, 'Ask an administrator to check it.'],
  llm_error: ['The AI provider could not be reached or did not answer.', `Test it in ${LLM_PROVIDERS_PAGE}, then try again.`, 'Ask an administrator to test it, then try again.'],
};

/** Null for a code that is not about the provider. `canOpen`: `useCanOpenLlmProviders()`. */
export function providerFaultText(code: string | null | undefined, canOpen = false): string | null {
  if (!code || !Object.prototype.hasOwnProperty.call(FAULTS, code)) return null;
  const [what, open, ask] = FAULTS[code];
  return `${what} ${canOpen ? open : ask}`;
}
