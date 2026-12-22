/**
 * What a domain suggestion for concepts would change (SMQ.21). Pure.
 *
 * Grouped by proposed domain. A concept without a domain is ticked at first;
 * one that already has a domain is listed but not ticked, so a domain a
 * person chose is kept unless asked. Applying sends one `domains/assign` per
 * domain (in chunks of at most 500 concepts, the API's limit).
 */
import { MAX_ASSIGN_CONCEPTS } from '../../../../services/businessOntology';
import type { BusinessDomainSuggestion, ConceptDomainSuggestion } from '../../../../services/businessOntology';

export interface ConceptSuggestionGroup {
  domain: string;
  /** True when no concept is in this domain yet. */
  isNew: boolean;
  suggestions: ConceptDomainSuggestion[];
}

export interface ConceptSuggestionPlan {
  groups: ConceptSuggestionGroup[];
  /** Concepts the suggestion leaves in the domain they have. */
  unchanged: number;
  /** Changes listed. */
  total: number;
  /** Concept names ticked at first. */
  defaultSelected: string[];
}

export function planConceptSuggestion(suggestion: BusinessDomainSuggestion): ConceptSuggestionPlan {
  const groups = new Map<string, ConceptSuggestionGroup>();
  for (const d of suggestion.domains) groups.set(d.name, { domain: d.name, isNew: !d.existing, suggestions: [] });
  let unchanged = 0;
  const defaultSelected: string[] = [];
  for (const s of suggestion.suggestions) {
    if (s.currentDomain === s.domain) {
      unchanged += 1;
      continue;
    }
    let group = groups.get(s.domain);
    if (!group) {
      group = { domain: s.domain, isNew: s.newDomain, suggestions: [] };
      groups.set(s.domain, group);
    }
    group.suggestions.push(s);
    if (s.currentDomain === null) defaultSelected.push(s.concept);
  }
  const listed = [...groups.values()].filter((g) => g.suggestions.length > 0);
  return { groups: listed, unchanged, total: listed.reduce((n, g) => n + g.suggestions.length, 0), defaultSelected };
}

export interface AssignBatch {
  domain: string;
  concepts: string[];
}

/** The writes of the ticked changes, in the order of the groups. */
export function suggestionBatches(plan: ConceptSuggestionPlan, selected: ReadonlySet<string>): AssignBatch[] {
  const batches: AssignBatch[] = [];
  for (const group of plan.groups) {
    const concepts = group.suggestions.filter((s) => selected.has(s.concept)).map((s) => s.concept);
    for (let i = 0; i < concepts.length; i += MAX_ASSIGN_CONCEPTS) batches.push({ domain: group.domain, concepts: concepts.slice(i, i + MAX_ASSIGN_CONCEPTS) });
  }
  return batches;
}

/** What the person reads above a suggestion when the AI did not (fully) answer. */
export function suggestionNotes(report: BusinessDomainSuggestion['report']): string[] {
  const notes: string[] = [];
  if (report.fallback) notes.push('The AI could not suggest domains, so only the domains of the semantic model are suggested.');
  if (report.skippedAi === 'disabled') {
    notes.push('Suggesting domains with AI is switched off, so only the domains of the semantic model are suggested. An administrator can switch it on in Administration, Semantic models.');
  }
  if (report.truncated) {
    const n = report.remaining ?? 0;
    notes.push(`Showing the first 400 concepts. ${n.toLocaleString('en-US')} more ${n === 1 ? 'is' : 'are'} left; run it again after applying.`);
  }
  return notes;
}
