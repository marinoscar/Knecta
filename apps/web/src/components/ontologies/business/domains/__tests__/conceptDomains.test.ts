import { describe, it, expect } from 'vitest';
import { planConceptSuggestion, suggestionBatches, suggestionNotes } from '../conceptDomainSuggestions';
import { fillSentence } from '../useDomainEditing';
import { hasDomains, openDomainLabel } from '../../DomainsView';
import { ApiError } from '../../../../../services/api';
import {
  STALE_LAYER_MESSAGE,
  domainNameProblem,
  domainSuggestError,
  domainWriteError,
  isStaleLayer,
} from '../../../../../services/businessOntology';
import type { BusinessDomainSuggestion, BusinessSummary, ConceptDomainSuggestion } from '../../../../../services/businessOntology';

const s = (concept: string, domain: string, currentDomain: string | null = null, over: Partial<ConceptDomainSuggestion> = {}): ConceptDomainSuggestion => ({
  concept,
  displayName: null,
  currentDomain,
  domain,
  reason: null,
  source: 'ai',
  newDomain: false,
  ...over,
});

function suggestion(over: Partial<BusinessDomainSuggestion> = {}): BusinessDomainSuggestion {
  return {
    layerVersion: 3,
    suggestions: [s('Order', 'Sales'), s('Customer', 'Sales', 'Marketing'), s('Vendor', 'Purchasing', null, { newDomain: true }), s('Invoice', 'Sales', 'Sales')],
    unassigned: [],
    domains: [
      { name: 'Sales', existing: true, concepts: 4 },
      { name: 'Purchasing', existing: false, concepts: 0 },
      { name: 'Empty', existing: true, concepts: 1 },
    ],
    report: { fromModel: 1, fromAi: 3, dropped: 0 },
    usage: { promptTokens: 0, completionTokens: 0 },
    ...over,
  };
}

describe('planConceptSuggestion', () => {
  const plan = planConceptSuggestion(suggestion());

  it('ticks concepts without a domain only, never one that has a domain', () => {
    expect([...plan.defaultSelected].sort()).toEqual(['Order', 'Vendor']);
  });

  it('counts unchanged concepts, lists changes grouped by domain and skips empty groups', () => {
    expect(plan.unchanged).toBe(1);
    expect(plan.total).toBe(3);
    expect(plan.groups.map((g) => [g.domain, g.suggestions.map((x) => x.concept)])).toEqual([
      ['Sales', ['Order', 'Customer']],
      ['Purchasing', ['Vendor']],
    ]);
  });

  it('marks a domain new from the domain list, or from the suggestion when the list lacks it', () => {
    expect(plan.groups.find((g) => g.domain === 'Purchasing')?.isNew).toBe(true);
    expect(plan.groups.find((g) => g.domain === 'Sales')?.isNew).toBe(false);
    const p = planConceptSuggestion(suggestion({ domains: [], suggestions: [s('X', 'Fresh', null, { newDomain: true })] }));
    expect(p.groups[0]).toMatchObject({ domain: 'Fresh', isNew: true });
  });
});

describe('suggestionBatches', () => {
  it('writes one batch per domain, in group order, for the ticked concepts only', () => {
    const plan = planConceptSuggestion(suggestion());
    expect(suggestionBatches(plan, new Set(['Vendor', 'Customer']))).toEqual([
      { domain: 'Sales', concepts: ['Customer'] },
      { domain: 'Purchasing', concepts: ['Vendor'] },
    ]);
    expect(suggestionBatches(plan, new Set())).toEqual([]);
  });

  it('splits a domain into calls of at most 500 concepts', () => {
    const many = Array.from({ length: 1201 }, (_, i) => s(`C${i}`, 'Big'));
    const plan = planConceptSuggestion(suggestion({ suggestions: many, domains: [] }));
    const batches = suggestionBatches(plan, new Set(many.map((m) => m.concept)));
    expect(batches.map((b) => b.concepts.length)).toEqual([500, 500, 201]);
    expect(batches.every((b) => b.domain === 'Big')).toBe(true);
  });
});

describe('suggestionNotes', () => {
  it('is empty on a clean answer', () => expect(suggestionNotes({ fromModel: 1, fromAi: 1, dropped: 0 })).toEqual([]));
  it('says the semantic model alone was used after an AI failure', () => {
    expect(suggestionNotes({ fromModel: 1, fromAi: 0, dropped: 0, fallback: 'llm_error' })).toEqual(['The AI could not suggest domains, so only the domains of the semantic model are suggested.']);
  });
  it('says the AI is switched off and where to switch it on', () => {
    const [note] = suggestionNotes({ fromModel: 1, fromAi: 0, dropped: 0, skippedAi: 'disabled' });
    expect(note).toMatch(/switched off/);
    expect(note).toMatch(/Administration, Semantic models/);
  });
  it('says how many concepts are left when truncated, with singular and plural', () => {
    expect(suggestionNotes({ fromModel: 0, fromAi: 400, dropped: 0, truncated: true, remaining: 1200 })).toEqual(['Showing the first 400 concepts. 1,200 more are left; run it again after applying.']);
    expect(suggestionNotes({ fromModel: 0, fromAi: 400, dropped: 0, truncated: true, remaining: 1 })[0]).toMatch(/1 more is left/);
  });
});

describe('error words', () => {
  const api = (status: number, code?: string, details?: unknown) => new ApiError('server said', status, code, details);

  it('isStaleLayer is true for a 409 stale or concurrent_write only', () => {
    expect(isStaleLayer(api(409, 'X', { reason: 'stale' }))).toBe(true);
    expect(isStaleLayer(api(409, 'X', { reason: 'concurrent_write' }))).toBe(true);
    expect(isStaleLayer(api(409, 'X', { reason: 'other' }))).toBe(false);
    expect(isStaleLayer(api(409))).toBe(false);
    expect(isStaleLayer(api(400, 'X', { reason: 'stale' }))).toBe(false);
    expect(isStaleLayer(new Error('x'))).toBe(false);
  });

  it('domainWriteError words each known failure', () => {
    expect(domainWriteError(api(409, 'X', { reason: 'stale' }))).toBe(STALE_LAYER_MESSAGE);
    expect(domainWriteError(api(428))).toMatch(/did not send the version/);
    expect(domainWriteError(api(422, 'CONCEPTS_NOT_FOUND', { unknown: ['A'] }))).toBe('1 concept is no longer in this ontology (A). Nothing was changed. Reload, then try again.');
    expect(domainWriteError(api(422, 'CONCEPTS_NOT_FOUND', { unknown: ['A', 'B', 'C', 'D'] }))).toContain('4 concepts are no longer in this ontology (A, B, C, …)');
    expect(domainWriteError(api(422, 'CONCEPTS_NOT_FOUND'))).toMatch(/Some of these concepts are no longer/);
    expect(domainWriteError(api(404, 'DOMAIN_NOT_FOUND'))).toMatch(/That domain is no longer in this ontology/);
    expect(domainWriteError(api(400, 'DOMAIN_UNCHANGED'))).toBe('That is the name the domain already has.');
    expect(domainWriteError(api(422, 'DOMAIN_NAME_INVALID'))).toMatch(/1 to 60 characters and cannot be "Unassigned"/);
    expect(domainWriteError(api(403))).toBe('You do not have permission to change domains.');
    expect(domainWriteError(api(500))).toBe('server said');
    expect(domainWriteError('weird')).toBe('The change failed');
  });

  it('domainSuggestError words LLM_NOT_CONFIGURED, 429 with and without a wait, and others', () => {
    expect(domainSuggestError(api(409, 'LLM_NOT_CONFIGURED'))).toMatch(/No AI provider is set up/);
    expect(domainSuggestError(api(429, 'RATE_LIMITED', { retryAfterSeconds: 7.1 }))).toBe('You asked for suggestions too many times. Try again in 8 seconds.');
    expect(domainSuggestError(api(429))).toBe('You asked for suggestions too many times. Try again in a minute.');
    expect(domainSuggestError(api(500))).toBe('server said');
    expect(domainSuggestError(null)).toBe('The suggestion failed');
  });
});

describe('domainNameProblem', () => {
  it('accepts a name', () => expect(domainNameProblem(' Sales ')).toBeNull());
  it('needs a name', () => expect(domainNameProblem('   ')).toMatch(/needs a name/));
  it('limits to 60 characters', () => {
    expect(domainNameProblem('x'.repeat(60))).toBeNull();
    expect(domainNameProblem('x'.repeat(61))).toMatch(/at most 60/);
  });
  it('reserves Unassigned in any case', () => expect(domainNameProblem(' unASSIGNed ')).toMatch(/means no domain/));
});

describe('fillSentence', () => {
  it('words zero, one and many', () => {
    expect(fillSentence({ filled: 0, alreadyAssigned: 0, noDatasetDomain: 1 })).toBe('No concept took a domain from the semantic model. 0 concepts already had a domain. 1 concept has no dataset domain.');
    expect(fillSentence({ filled: 1, alreadyAssigned: 1, noDatasetDomain: 2 })).toBe('1 concept took the domain of its dataset. 1 concept already had a domain. 2 concepts have no dataset domain.');
    expect(fillSentence({ filled: 1200, alreadyAssigned: 3, noDatasetDomain: 0 })).toContain('1,200 concepts took the domain of their dataset.');
  });
});

describe('hasDomains and openDomainLabel', () => {
  const summary = (names: string[]) => ({ domains: names.map((name) => ({ name, concepts: 1, attention: { none: 1, partial: 0, conflicting: 0 } })) }) as unknown as BusinessSummary;
  it('Unassigned alone is no domain', () => {
    expect(hasDomains(summary(['Unassigned']))).toBe(false);
    expect(hasDomains(summary([]))).toBe(false);
    expect(hasDomains(summary(['Unassigned', 'Sales']))).toBe(true);
  });
  it('describes what opening an entry does', () => {
    expect(openDomainLabel({ name: 'Unassigned', concepts: 3 })).toBe('Browse the 3 concepts without a domain');
    expect(openDomainLabel({ name: 'Unassigned', concepts: 1 })).toBe('Browse the 1 concept without a domain');
    expect(openDomainLabel({ name: 'Sales', concepts: 1 })).toBe('Explore Sales, 1 concept');
    expect(openDomainLabel({ name: 'Sales', concepts: 12 })).toBe('Explore Sales, 12 concepts');
  });
});
