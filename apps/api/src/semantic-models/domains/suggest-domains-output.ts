/**
 * Structured answer of the `domains` call (SMQ.19, #482) and the code that
 * sanitises it. The model suggests; the code keeps only what names a real
 * dataset. Pure.
 */
import { z } from 'zod';
import { MAX_DOMAIN_DESCRIPTION, MAX_DOMAIN_NAME, MAX_DOMAIN_REASON } from './domain-document';

export const SuggestDomainsOutputSchema = z.object({
  domains: z
    .array(
      z.object({
        name: z.string().describe('Business name of the domain, 1 to 3 words'),
        description: z.string().describe('One sentence: what the domain covers'),
        datasets: z
          .array(
            z.object({
              name: z.string().describe('A dataset name exactly as listed'),
              reason: z.string().describe('One short sentence: why the dataset belongs to this domain'),
            }),
          )
          .describe('The datasets of the domain'),
      }),
    )
    .describe('The business domains'),
  unassigned: z.array(z.string()).describe('Dataset names left without a domain; empty when none'),
});

export type SuggestDomainsOutput = z.infer<typeof SuggestDomainsOutputSchema>;

export interface SanitisedDomain {
  name: string;
  description: string;
  datasets: { name: string; reason: string }[];
}

export interface DomainSanitiseCounts {
  /** Dataset names the model does not hold (dropped). */
  droppedNames: number;
  /** Datasets named more than once (the first domain kept). */
  duplicateDatasets: number;
  /** Domains left without a dataset, or without a name (removed). */
  emptyDomains: number;
  /** Domains with the same name, letter case ignored (merged into the first). */
  mergedDomains: number;
  /** Domains over the limit, dissolved into unassigned (smallest first). */
  dissolvedDomains: number;
}

export type DomainSanitiseResult =
  | { ok: true; domains: SanitisedDomain[]; unassigned: string[]; counts: DomainSanitiseCounts }
  | { ok: false; error: string };

const lc = (s: string) => s.trim().toLowerCase();
const oneLine = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/**
 * Validate the answer and make it safe to store:
 * - a dataset name the model does not hold is dropped and counted (letter
 *   case is forgiven);
 * - a dataset named twice keeps its first domain;
 * - domain names are trimmed, cut to 60 characters and de-duplicated without
 *   regard to letter case (the datasets of a duplicate join the first);
 * - a domain without a dataset is removed;
 * - more than `max` domains: the smallest are dissolved, their datasets
 *   become unassigned;
 * - a reason is cut to 200 characters, a description to 300.
 * Every dataset of the model ends in exactly one domain or in `unassigned`.
 */
export function sanitiseDomainSuggestion(candidate: unknown, datasetNames: string[], max: number): DomainSanitiseResult {
  const parsed = SuggestDomainsOutputSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`);
    return { ok: false, error: issues.join('; ') || 'the answer does not match the output schema' };
  }
  const counts: DomainSanitiseCounts = { droppedNames: 0, duplicateDatasets: 0, emptyDomains: 0, mergedDomains: 0, dissolvedDomains: 0 };
  const known = new Map(datasetNames.map((n) => [lc(n), n]));
  const placed = new Set<string>();
  let domains: SanitisedDomain[] = [];
  const byKey = new Map<string, SanitisedDomain>();

  for (const d of parsed.data.domains) {
    const name = oneLine(d.name).slice(0, MAX_DOMAIN_NAME).trim();
    if (name === '') {
      // Its datasets stay unplaced and end in `unassigned`
      counts.emptyDomains += 1;
      continue;
    }
    let target = byKey.get(lc(name));
    const isNew = !target;
    if (!target) target = { name, description: oneLine(d.description).slice(0, MAX_DOMAIN_DESCRIPTION), datasets: [] };
    let added = 0;
    for (const ds of d.datasets) {
      const real = known.get(lc(ds.name ?? ''));
      if (!real) {
        counts.droppedNames += 1;
        continue;
      }
      if (placed.has(real)) {
        counts.duplicateDatasets += 1;
        continue;
      }
      placed.add(real);
      target.datasets.push({ name: real, reason: oneLine(ds.reason).slice(0, MAX_DOMAIN_REASON) });
      added += 1;
    }
    if (isNew) {
      if (added === 0) {
        counts.emptyDomains += 1;
        continue;
      }
      byKey.set(lc(name), target);
      domains.push(target);
    } else {
      counts.mergedDomains += 1;
    }
  }

  for (const n of parsed.data.unassigned) if (!known.has(lc(n ?? ''))) counts.droppedNames += 1;

  const limit = Math.max(0, Math.floor(max));
  if (domains.length > limit) {
    // Keep the largest; among equals, the ones the model listed first
    const ranked = domains.map((d, i) => ({ d, i })).sort((a, b) => b.d.datasets.length - a.d.datasets.length || a.i - b.i);
    const kept = new Set(ranked.slice(0, limit).map((r) => r.d));
    counts.dissolvedDomains = domains.length - kept.size;
    for (const d of domains) if (!kept.has(d)) for (const ds of d.datasets) placed.delete(ds.name);
    domains = domains.filter((d) => kept.has(d));
  }

  return { ok: true, domains, unassigned: datasetNames.filter((n) => !placed.has(n)), counts };
}
