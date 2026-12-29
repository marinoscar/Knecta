/**
 * Prompt of the `domains` call (SMQ.19, #482): one call per model. The model
 * sees dataset names, labels, one-line descriptions, schemas, the schema
 * candidate of step 1 and the proven relationships as pairs. Never a sample
 * value, never a field list.
 */

import { contextBlock, type PromptContext } from '../context/context-block';

export interface DomainPromptDataset {
  name: string;
  label?: string | null;
  /** First sentence of the description, at most 160 characters. */
  description?: string;
  schema?: string | null;
  /** The domain step 1 gave it from its schema, if any. */
  schemaDomain?: string | null;
  /** Looks like a technical table by name (log, audit, migrations). */
  technical?: boolean;
}

export interface SuggestDomainsPromptParams {
  modelName: string;
  datasets: DomainPromptDataset[];
  relationships: Array<{ from: string; to: string }>;
  max: number;
  /** The generation context (and run instructions): first in the prompt. */
  instructions?: PromptContext;
  /**
   * Domains the model already has (a regeneration, where only the datasets
   * without a domain are listed above). Names and dataset names only.
   */
  existingDomains?: Array<{ name: string; description?: string; datasets: string[] }>;
  /** Validation error of the previous answer (the single retry). */
  previousError?: string;
}

export const SUGGEST_DOMAINS_SYSTEM_PROMPT = `You group the datasets of a semantic model into business domains.

A business domain is an area of the business that people name when they ask a question: Sales, Purchasing, Human resources, Production, Finance. It is not a technical grouping. You only group datasets; you never describe, rename or invent one. Answer with the structured output only.`;

function line(d: DomainPromptDataset): string {
  const parts = [
    `- ${d.name}`,
    d.label && d.label !== d.name ? `"${d.label}"` : '',
    `schema: ${d.schema || 'unknown'}`,
    `schema domain: ${d.technical ? 'none (technical table)' : d.schemaDomain || 'none'}`,
  ].filter(Boolean);
  const description = (d.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return `${parts.join(' | ')}${description ? `\n  ${description}` : ''}`;
}

export function buildSuggestDomainsPrompt(p: SuggestDomainsPromptParams): string {
  const rels = p.relationships.length ? p.relationships.map((r) => `- ${r.from} -> ${r.to}`).join('\n') : 'None.';
  const candidates = [...new Set(p.datasets.map((d) => d.schemaDomain).filter((n): n is string => !!n))];
  const has = (p.existingDomains ?? []).length > 0;
  const existing = has
    ? `\n## Domains the model already has\n${p.existingDomains!
        .map((d) => `- ${d.name}${d.description ? `: ${d.description.replace(/\s+/g, ' ').trim().slice(0, 160)}` : ''}${d.datasets.length ? ` (${d.datasets.slice(0, 30).join(', ')})` : ''}`)
        .join('\n')}\n`
    : '';
  const countRule = has
    ? `Put a dataset in a domain the model already has, under exactly that name, when it fits. Add a domain only when none fits; at most ${p.max} domains in total. List only the datasets above, never the ones already in a domain.`
    : `Between 2 and ${p.max} domains. Fewer, clearer domains are better than many small ones.`;
  return `${contextBlock(p.instructions)}Suggest business domains for the semantic model "${p.modelName}".

## Datasets (${p.datasets.length})
${p.datasets.map(line).join('\n')}

## Proven relationships (from -> to)
${rels}

## Domains from the database schemas
${candidates.length ? candidates.map((c) => `- ${c}`).join('\n') : 'None: the datasets are in one schema, so group them by meaning.'}
${existing}
## Rules
1. Keep a schema domain when its datasets belong together. Give it a business name when the schema name is not one.
2. Split a large schema domain by meaning when its datasets form clearly separate groups. Datasets joined by relationships usually belong together.
3. Merge a tiny domain (one or two datasets) into the domain it is closest to.
4. ${countRule}
5. Every dataset goes in exactly one domain, or in \`unassigned\`. Never list a dataset twice.
6. Give one short sentence per dataset saying why it belongs to its domain.
7. Leave a dataset unassigned when unsure.
8. Technical tables (logs, audit, migrations, version stamps) stay unassigned.
9. Never invent a dataset name: use the names exactly as listed above.
10. A domain name has 1 to 3 words, in the language of the dataset labels. Its description is one sentence.
${p.previousError ? `\n## Your previous answer was not valid\n${p.previousError}\nAnswer again and fix it.\n` : ''}
Answer with the domains and the unassigned list.`;
}
