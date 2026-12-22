/**
 * The `PUT /domains` body of each action of the Domains tab (SMQ.21). Pure.
 *
 * The API reads the domain list as the whole wanted state (a domain that is
 * not listed is removed), so every body starts from the domains the screen
 * holds. A domain listed by name alone stays as it is.
 */
import {
  MAX_ASSIGNMENT_REASON,
  MAX_DOMAIN_DESCRIPTION,
  MAX_DOMAIN_NAME,
  type DomainInput,
  type DomainOrigin,
  type DomainSuggestion,
  type DomainsView,
  type ModelDomain,
  type PutDomainsBody,
  type SuggestedDataset,
} from '../../../services/semanticModelDomains';

const key = (s: string) => s.trim().toLowerCase();

/** True when both names are the same domain (letter case and outer spaces ignored, as the API does). */
export function sameDomain(a: string | null | undefined, b: string | null | undefined): boolean {
  return key(a ?? '') === key(b ?? '');
}

/** Every domain as it is: the start of each body. */
function keep(view: DomainsView): DomainInput[] {
  return view.domains.map((d) => ({ name: d.name }));
}

/** Accept the named suggested domains. */
export function acceptBody(view: DomainsView, names: string[]): PutDomainsBody {
  const wanted = new Set(names.map(key));
  return {
    domains: view.domains.map((d) => (wanted.has(key(d.name)) && d.status === 'suggested' ? { name: d.name, status: 'accepted' as const } : { name: d.name })),
    assignments: [],
  };
}

/** Accept every suggested domain. */
export function acceptAllBody(view: DomainsView): PutDomainsBody {
  return acceptBody(
    view,
    view.domains.filter((d) => d.status === 'suggested').map((d) => d.name),
  );
}

/** Rename a domain or change its description; its datasets follow. */
export function editBody(view: DomainsView, current: string, next: { name: string; description: string }): PutDomainsBody {
  return {
    domains: view.domains.map((d) =>
      sameDomain(d.name, current) ? { name: next.name.trim(), description: next.description.trim(), previousName: d.name } : { name: d.name },
    ),
    assignments: [],
  };
}

/** Add a domain with no datasets. */
export function addBody(view: DomainsView, next: { name: string; description: string }): PutDomainsBody {
  return { domains: [...keep(view), { name: next.name.trim(), description: next.description.trim() }], assignments: [] };
}

/** Remove a domain; its datasets become unassigned. */
export function removeBody(view: DomainsView, name: string): PutDomainsBody {
  return { domains: keep(view).filter((d) => !sameDomain(d.name, name)), assignments: [] };
}

/** Merge `from` into `into`: `from` is removed and its datasets move. */
export function mergeBody(view: DomainsView, from: string, into: string): PutDomainsBody {
  return {
    domains: keep(view).filter((d) => !sameDomain(d.name, from)),
    assignments: view.datasets.filter((d) => sameDomain(d.domain, from)).map((d) => ({ dataset: d.name, domain: into })),
  };
}

/** Move datasets to a domain, or to none (`null`). Datasets already there are left out. */
export function moveBody(view: DomainsView, datasets: string[], domain: string | null): PutDomainsBody {
  const wanted = new Set(datasets);
  return {
    domains: keep(view),
    assignments: view.datasets.filter((d) => wanted.has(d.name) && !sameDomain(d.domain, domain)).map((d) => ({ dataset: d.name, domain })),
  };
}

/** Why a name or a description cannot be saved; null when it can. Checked by the API too. */
export function domainFormProblem(view: DomainsView, form: { name: string; description: string }, editing: string | null): { name?: string; description?: string } | null {
  const name = form.name.trim();
  const problems: { name?: string; description?: string } = {};
  if (name === '') problems.name = 'A domain needs a name.';
  else if (name.length > MAX_DOMAIN_NAME) problems.name = `A name has at most ${MAX_DOMAIN_NAME} characters.`;
  else if (view.domains.some((d) => sameDomain(d.name, name) && !sameDomain(d.name, editing))) problems.name = 'Another domain already has this name.';
  if (form.description.trim().length > MAX_DOMAIN_DESCRIPTION) problems.description = `A description has at most ${MAX_DOMAIN_DESCRIPTION} characters.`;
  return problems.name || problems.description ? problems : null;
}

// ------------------------------------------------------------------ a suggestion

/** One dataset the suggestion would move. */
export interface SuggestedChange {
  dataset: SuggestedDataset;
  /** Where it is now, in the model the screen holds. */
  from: string | null;
  /** Where the suggestion puts it; null for no domain. */
  to: string | null;
  /**
   * True when the dataset sits in a domain a person accepted or edited: the
   * change is not ticked at first, so that domain is kept unless asked.
   */
  kept: boolean;
}

export interface SuggestionGroup {
  /** The proposed domain; null for datasets the suggestion leaves without one. */
  domain: { name: string; description: string; existing: boolean; origin?: DomainOrigin } | null;
  changes: SuggestedChange[];
}

export interface SuggestionPlan {
  groups: SuggestionGroup[];
  /** Datasets the suggestion leaves where they are. */
  unchanged: number;
  /** Datasets ticked at first. */
  defaultSelected: string[];
}

/**
 * What a suggestion would change, grouped by proposed domain, against the
 * model the screen holds. A dataset in an accepted or edited domain is
 * listed but not ticked.
 */
export function planSuggestion(view: DomainsView, suggestion: DomainSuggestion): SuggestionPlan {
  const current = new Map(view.datasets.map((d) => [d.name, d.domain]));
  const status = new Map<string, ModelDomain['status']>(view.domains.map((d) => [key(d.name), d.status]));
  const groups = new Map<string, SuggestionGroup>();
  for (const d of suggestion.domains) groups.set(key(d.name), { domain: { name: d.name, description: d.description, existing: d.existing, origin: d.origin }, changes: [] });
  const none: SuggestionGroup = { domain: null, changes: [] };
  let unchanged = 0;
  const defaultSelected: string[] = [];
  for (const dataset of suggestion.datasets) {
    // A dataset added since the screen loaded is not known here: leave it alone
    if (!current.has(dataset.name)) continue;
    const from = current.get(dataset.name) ?? null;
    const to = dataset.domain;
    if (sameDomain(from, to)) {
      unchanged += 1;
      continue;
    }
    const kept = from !== null && status.get(key(from)) !== 'suggested';
    let group = to === null ? none : groups.get(key(to));
    if (!group) {
      group = { domain: { name: to!, description: '', existing: status.has(key(to!)) }, changes: [] };
      groups.set(key(to!), group);
    }
    group.changes.push({ dataset, from, to, kept });
    if (!kept) defaultSelected.push(dataset.name);
  }
  const listed = [...groups.values(), none].filter((g) => g.changes.length > 0);
  return { groups: listed, unchanged, defaultSelected };
}

/**
 * Apply the ticked changes of a suggestion in one write: every domain of the
 * model stays, a proposed domain the model lacks is added when a ticked
 * dataset goes to it, and each ticked dataset moves. A domain the AI proposed
 * is added with `origin: 'ai'` (stored as accepted), and each move carries
 * the suggestion's reason for it.
 */
export function applySuggestionBody(view: DomainsView, plan: SuggestionPlan, selected: ReadonlySet<string>): PutDomainsBody {
  const domains = keep(view);
  const known = new Set(view.domains.map((d) => key(d.name)));
  const assignments: PutDomainsBody['assignments'] = [];
  for (const group of plan.groups) {
    const ticked = group.changes.filter((c) => selected.has(c.dataset.name));
    if (ticked.length === 0) continue;
    if (group.domain && !known.has(key(group.domain.name))) {
      known.add(key(group.domain.name));
      domains.push({ name: group.domain.name, description: group.domain.description, ...(group.domain.origin === 'ai' ? { origin: 'ai' as const } : {}) });
    }
    for (const c of ticked) {
      const reason = group.domain ? (c.dataset.reason ?? '').trim().slice(0, MAX_ASSIGNMENT_REASON) : '';
      assignments.push({ dataset: c.dataset.name, domain: group.domain ? group.domain.name : null, ...(reason ? { reason } : {}) });
    }
  }
  return { domains, assignments };
}
