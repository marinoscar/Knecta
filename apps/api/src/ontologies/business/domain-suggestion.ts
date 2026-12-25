/**
 * Domain suggestions for business concepts (SMQ.20, #483): the prompt, the
 * structured answer, the code that sanitises it, and the one call with its
 * single retry. Pure apart from the model call; nothing here reads or writes
 * a database, and nothing is logged.
 *
 * The model sees, per concept: its name, display name, the first sentence of
 * its description, its parent and the concepts it is linked to. Never a
 * dataset, a column, an expression or a value.
 */
import { z } from 'zod';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { candidateFromRaw } from '../../semantic-models/agent/describe/describe-table';
import { extractTokenUsage } from '../../semantic-models/agent/utils';
import { MAX_DOMAIN_REASON } from '../../semantic-models/domains/domain-document';
import { MAX_DOMAIN_NAME_LENGTH, cleanDomainName } from './business-domains';
import { budgetCallOptions } from '../../common/request-budget';

/** Most concepts one suggestion call places. */
export const MAX_SUGGEST_CONCEPTS = 400;
/** Member names shown per existing domain, so the model reuses it. */
const EXISTING_DOMAIN_MEMBERS = 5;

export interface SuggestConcept {
  name: string;
  displayName?: string | null;
  /** First sentence of the description, at most 160 characters. */
  description?: string;
  /** The concept it is a kind of, if any. */
  parent?: string | null;
}

export interface SuggestExistingDomain {
  name: string;
  members: string[];
}

export interface ConceptDomainPromptParams {
  ontologyName: string;
  concepts: SuggestConcept[];
  /** Links as `from -> to` concept name pairs. */
  links: Array<{ from: string; to: string }>;
  existingDomains: SuggestExistingDomain[];
  /** `semanticModel.domains.max`: the most domains overall, the existing ones included. */
  max: number;
  /** Validation error of the previous answer (the single retry). */
  previousError?: string;
}

export const SUGGEST_CONCEPT_DOMAINS_SYSTEM_PROMPT = `You group the business concepts of an ontology into business domains.

A business domain is an area of the business that people name when they ask a question: Sales, Purchasing, Human resources, Production, Finance. It is not a technical grouping. You only group concepts; you never describe, rename or invent one. Answer with the structured output only.`;

const oneLine = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

function conceptLine(c: SuggestConcept): string {
  const parts = [`- ${c.name}`, c.displayName && c.displayName !== c.name ? `"${oneLine(c.displayName)}"` : '', c.parent ? `kind of: ${c.parent}` : ''].filter(Boolean);
  const description = oneLine(c.description).slice(0, 160);
  return `${parts.join(' | ')}${description ? `\n  ${description}` : ''}`;
}

export function buildConceptDomainsPrompt(p: ConceptDomainPromptParams): string {
  const links = p.links.length ? p.links.map((l) => `- ${l.from} -> ${l.to}`).join('\n') : 'None.';
  const has = p.existingDomains.length > 0;
  const existing = has
    ? `\n## Domains the ontology already has\n${p.existingDomains
        .map((d) => `- ${d.name}${d.members.length ? ` (${d.members.slice(0, EXISTING_DOMAIN_MEMBERS).join(', ')})` : ''}`)
        .join('\n')}\n`
    : '';
  const countRule = has
    ? `Put a concept in a domain the ontology already has, under exactly that name, when it fits. Add a domain only when none fits; at most ${p.max} domains in total, the existing ones included.`
    : `Between 2 and ${p.max} domains. Fewer, clearer domains are better than many small ones.`;
  return `Suggest business domains for concepts of the ontology "${p.ontologyName}".

## Concepts to place (${p.concepts.length})
${p.concepts.map(conceptLine).join('\n')}

## Links between concepts (from -> to)
${links}
${existing}
## Rules
1. ${countRule}
2. Concepts joined by links usually belong together. A concept usually belongs with the concept it is a kind of.
3. Every concept listed under "Concepts to place" goes in exactly one domain, or in \`unassigned\`. Never list a concept twice.
4. Give one short sentence per concept saying why it belongs to its domain.
5. Leave a concept unassigned when unsure.
6. Never invent a concept name: use the names exactly as listed under "Concepts to place".
7. A domain name has 1 to 3 words, in the language of the concept names. Never name a domain "Unassigned".
${p.previousError ? `\n## Your previous answer was not valid\n${p.previousError}\nAnswer again and fix it.\n` : ''}
Answer with the domains and the unassigned list.`;
}

export const SuggestConceptDomainsOutputSchema = z.object({
  domains: z
    .array(
      z.object({
        name: z.string().describe('Business name of the domain, 1 to 3 words'),
        concepts: z
          .array(
            z.object({
              name: z.string().describe('A concept name exactly as listed'),
              reason: z.string().describe('One short sentence: why the concept belongs to this domain'),
            }),
          )
          .describe('The concepts of the domain'),
      }),
    )
    .describe('The business domains'),
  unassigned: z.array(z.string()).describe('Concept names left without a domain; empty when none'),
});

export interface SanitisedConceptSuggestion {
  concept: string;
  domain: string;
  reason: string | null;
  /** False when the domain is one the ontology already has. */
  newDomain: boolean;
}

export type ConceptSuggestionSanitiseResult =
  | { ok: true; suggestions: SanitisedConceptSuggestion[]; dropped: number }
  | { ok: false; error: string };

/**
 * Validate the answer and keep only what is safe to show:
 * - a concept name that is not one of `conceptNames` is dropped and counted
 *   (letter case is forgiven), in a domain or in `unassigned`;
 * - a concept named twice keeps its first domain (the repeat is counted);
 * - a domain name is put on one line and trimmed; one that is empty, over 60
 *   characters after the cut or the reserved "Unassigned" places nothing
 *   (its concepts stay unassigned and are counted);
 * - a name that differs from an existing domain only by letter case is that
 *   domain; two new names that differ only by case are one domain;
 * - new domains beyond `max` minus the existing ones are dissolved, smallest
 *   first (their concepts stay unassigned and are counted);
 * - a reason is cut to 200 characters.
 * `dropped` counts every placement the answer made that was not kept.
 */
export function sanitiseConceptDomainSuggestion(
  candidate: unknown,
  conceptNames: string[],
  existingDomains: string[],
  max: number,
): ConceptSuggestionSanitiseResult {
  const parsed = SuggestConceptDomainsOutputSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`);
    return { ok: false, error: issues.join('; ') || 'the answer does not match the output schema' };
  }
  const lc = (s: string) => s.trim().toLowerCase();
  const known = new Map(conceptNames.map((n) => [lc(n), n]));
  const existing = new Map(existingDomains.map((n) => [lc(n), n]));
  const placed = new Set<string>();
  let dropped = 0;
  const groups = new Map<string, { name: string; isNew: boolean; order: number; items: Array<{ concept: string; reason: string | null }> }>();

  for (const d of parsed.data.domains) {
    const name = cleanDomainName(oneLine(d.name).slice(0, MAX_DOMAIN_NAME_LENGTH));
    for (const c of d.concepts) {
      const real = known.get(lc(c.name ?? ''));
      if (!real || placed.has(real) || name === null) {
        dropped += 1;
        continue;
      }
      placed.add(real);
      const key = lc(name);
      let group = groups.get(key);
      if (!group) {
        const reused = existing.get(key);
        group = { name: reused ?? name, isNew: !reused, order: groups.size, items: [] };
        groups.set(key, group);
      }
      group.items.push({ concept: real, reason: oneLine(c.reason).slice(0, MAX_DOMAIN_REASON) || null });
    }
  }
  for (const n of parsed.data.unassigned) if (!known.has(lc(n ?? ''))) dropped += 1;

  const allowedNew = Math.max(0, Math.floor(max) - existing.size);
  const fresh = [...groups.values()].filter((g) => g.isNew).sort((a, b) => b.items.length - a.items.length || a.order - b.order);
  const dissolved = new Set(fresh.slice(allowedNew));
  for (const g of dissolved) dropped += g.items.length;

  const order = new Map(conceptNames.map((n, i) => [n, i]));
  const suggestions = [...groups.values()]
    .filter((g) => !dissolved.has(g))
    .flatMap((g) => g.items.map((i) => ({ concept: i.concept, domain: g.name, reason: i.reason, newDomain: g.isNew })))
    .sort((a, b) => (order.get(a.concept) ?? 0) - (order.get(b.concept) ?? 0));
  return { ok: true, suggestions, dropped };
}

export interface ConceptDomainCallResult {
  suggestions: SanitisedConceptSuggestion[];
  dropped: number;
  /** Set when both attempts failed: nothing is suggested by the model. */
  fallback?: 'llm_error' | 'invalid_response';
  usage: { prompt: number; completion: number };
  calls: number;
}

/** One call; the raw message is kept so a schema-invalid answer can be read and its error fed back. */
async function invoke(llm: BaseChatModel, prompt: string): Promise<{ candidate: unknown; raw: any }> {
  const messages = [new SystemMessage(SUGGEST_CONCEPT_DOMAINS_SYSTEM_PROMPT), new HumanMessage(prompt)];
  let structured: { invoke: (input: unknown, options?: { signal: AbortSignal }) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(SuggestConceptDomainsOutputSchema, { name: 'suggest_concept_domains', includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling: plain text with JSON
  }
  if (structured) {
    const result = await structured.invoke(messages, ...budgetCallOptions());
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await llm.invoke(messages, ...budgetCallOptions());
  return { candidate: candidateFromRaw(raw), raw };
}

/**
 * One structured-output call (phase `domains`) for the given concepts. A call
 * that throws or an answer that does not match the schema is retried once,
 * with the validation error fed back; a second failure returns no suggestion
 * and says why (`fallback`). Never throws.
 */
export async function suggestConceptDomains(llm: BaseChatModel, params: Omit<ConceptDomainPromptParams, 'previousError'>): Promise<ConceptDomainCallResult> {
  const names = params.concepts.map((c) => c.name);
  const existing = params.existingDomains.map((d) => d.name);
  const usage = { prompt: 0, completion: 0 };
  let calls = 0;
  let previousError: string | undefined;
  let failure: 'llm_error' | 'invalid_response' = 'invalid_response';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let call: { candidate: unknown; raw: any };
    try {
      calls += 1;
      call = await invoke(llm, buildConceptDomainsPrompt({ ...params, previousError }));
    } catch {
      failure = 'llm_error';
      previousError = undefined; // a provider error: ask the same again
      continue;
    }
    const t = extractTokenUsage(call.raw ?? {});
    usage.prompt += t.prompt;
    usage.completion += t.completion;
    const sanitised = call.candidate == null ? null : sanitiseConceptDomainSuggestion(call.candidate, names, existing, params.max);
    if (!sanitised || !sanitised.ok) {
      failure = 'invalid_response';
      previousError = sanitised ? sanitised.error : 'The answer was not a JSON object.';
      continue;
    }
    return { suggestions: sanitised.suggestions, dropped: sanitised.dropped, usage, calls };
  }
  return { suggestions: [], dropped: 0, fallback: failure, usage, calls };
}
