import { describe, expect, it } from 'vitest';
import { ApiError } from '../../services/api';
import { suggestionErrorMessage } from '../../services/semanticModelSuggestions';
import { suggestErrorMessage } from '../../services/semanticModelDomains';
import { draftErrorMessage } from '../../services/semanticModelAuthoring';
import { queryDraftErrorMessage } from '../../services/semanticModelDatasetQueries';
import { domainSuggestError } from '../../services/businessOntology';
import { retryAfterSeconds } from '../../services/semanticModelBulkSynonyms';
import { regenerationErrorMessage } from '../../services/semanticModelRegeneration';
import { runErrorMessage } from '../../components/semantic-models/wizard/runErrors';

const SENTENCE = "You reached today's AI budget. You can go on at 12:00 AM UTC.";
const refusal = new ApiError(SENTENCE, 429, 'TOKEN_BUDGET_EXCEEDED', { limit: 100, used: 120, resetsAt: '2026-12-26T00:00:00Z' });

// #998: a page with AI work shows the API's sentence, not "too many requests in a minute"
describe('a refusal at the daily AI budget', () => {
  it.each<[string, (err: unknown) => unknown]>([
    ['suggestions', suggestionErrorMessage],
    ['business domains of a model', suggestErrorMessage],
    ['AI drafts', draftErrorMessage],
    ['query drafts', queryDraftErrorMessage],
    ['business domains of an ontology', domainSuggestError],
    ['regeneration', regenerationErrorMessage],
    ['a new run', (err) => runErrorMessage(err, () => '').message],
  ])('%s: the sentence of the API', (_name, words) => {
    expect(words(refusal)).toBe(SENTENCE);
  });

  it('bulk synonyms: is not a wait of some seconds', () => {
    expect(retryAfterSeconds(refusal)).toBeNull();
    expect(retryAfterSeconds(new ApiError('Slow down', 429))).toBe(60);
  });
});
