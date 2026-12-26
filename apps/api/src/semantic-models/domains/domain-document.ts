/**
 * Business domains of a semantic model (SMQ.19, #482), read from and written
 * to its Ossie document. Pure functions: no database, no logging.
 *
 * Ossie has no domain concept, so the domains are Knecta extension data
 * (`custom_extensions`, vendor `COMMON`, key `knecta`; see
 * `agent/osi/knecta-extensions.ts`):
 *
 *   semantic_model[0]   domains: [{ name, description, origin, status }]
 *   dataset             domain: "<domain name>", domain_reason: "<one sentence>"
 *
 * These keys are display-only (`KNECTA_DISPLAY_ONLY_KEYS`): they are not part
 * of the model hash, of the element content or of any prompt.
 */
import { attachKnectaValues, datasetLabel, detachKnectaValues, readKnectaExtension, setKnectaValues } from '../agent/osi/knecta-extensions';
import { datasetTable } from '../sources/dataset-source';

export const DOMAIN_ORIGINS = ['schema', 'ai', 'user'] as const;
export type DomainOrigin = (typeof DOMAIN_ORIGINS)[number];
export const DOMAIN_STATUSES = ['suggested', 'accepted', 'edited'] as const;
export type DomainStatus = (typeof DOMAIN_STATUSES)[number];

export const MAX_DOMAIN_NAME = 60;
export const MAX_DOMAIN_DESCRIPTION = 300;
export const MAX_DOMAIN_REASON = 200;

export interface DomainEntry {
  name: string;
  description: string;
  origin: DomainOrigin;
  status: DomainStatus;
}

export interface DomainAssignment {
  domain: string | null;
  reason?: string;
}

export type DomainAssignments = Record<string, DomainAssignment>;

export interface DomainState {
  domains: DomainEntry[];
  /** One entry per dataset of the document; `domain: null` when it has none. */
  assignments: DomainAssignments;
}

export interface DomainProblem {
  pointer: string;
  message: string;
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const key = (s: string) => s.trim().toLowerCase();

function definitionOf(doc: unknown): Obj | null {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model)) return null;
  return isObj(doc.semantic_model[0]) ? doc.semantic_model[0] : null;
}

function datasetsOf(def: Obj | null): Obj[] {
  return def && Array.isArray(def.datasets) ? def.datasets.filter((d: unknown) => isObj(d) && typeof d.name === 'string' && d.name !== '') : [];
}

function oneOf<T extends string>(values: readonly T[], v: unknown, fallback: T): T {
  return (values as readonly string[]).includes(v as string) ? (v as T) : fallback;
}

/**
 * The domains of a document and the domain of each dataset. Tolerant of a
 * hand-edited document: entries without a name are skipped, duplicate names
 * keep the first, and a dataset that names a domain missing from the list
 * gets an entry for it (origin `user`, status `edited`) so nothing is lost.
 */
export function readDomains(document: unknown): DomainState {
  const def = definitionOf(document);
  const domains: DomainEntry[] = [];
  const byKey = new Map<string, DomainEntry>();
  const raw = def ? readKnectaExtension(def).domains : undefined;
  for (const d of Array.isArray(raw) ? raw : []) {
    if (!isObj(d) || typeof d.name !== 'string' || d.name.trim() === '') continue;
    const name = d.name.trim();
    if (byKey.has(key(name))) continue;
    const entry: DomainEntry = {
      name,
      description: typeof d.description === 'string' ? d.description : '',
      origin: oneOf(DOMAIN_ORIGINS, d.origin, 'user'),
      status: oneOf(DOMAIN_STATUSES, d.status, 'suggested'),
    };
    domains.push(entry);
    byKey.set(key(name), entry);
  }
  const assignments: DomainAssignments = {};
  for (const ds of datasetsOf(def)) {
    const ext = readKnectaExtension(ds);
    const named = typeof ext.domain === 'string' ? ext.domain.trim() : '';
    if (named === '') {
      assignments[ds.name] = { domain: null };
      continue;
    }
    let entry = byKey.get(key(named));
    if (!entry) {
      entry = { name: named, description: '', origin: 'user', status: 'edited' };
      domains.push(entry);
      byKey.set(key(named), entry);
    }
    const reason = typeof ext.domain_reason === 'string' && ext.domain_reason.trim() !== '' ? ext.domain_reason.trim() : undefined;
    assignments[ds.name] = { domain: entry.name, ...(reason ? { reason } : {}) };
  }
  return { domains, assignments };
}

/**
 * A copy of the document with `domains` as its domain list and `assignments`
 * applied. Rules:
 * - A dataset not named in `assignments` keeps its domain, as long as that
 *   domain is still in the list; removing a domain unassigns its datasets.
 * - A dataset whose domain changes keeps no old reason; the same domain
 *   without a new reason keeps the reason it had.
 * - Domain names on datasets take the letter case of the list.
 * - An assignment for a dataset the document does not hold is ignored
 *   (`validateDomainState` reports it).
 * Nothing outside the Knecta extension is touched.
 */
export function writeDomains(document: unknown, domains: DomainEntry[], assignments: DomainAssignments): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(document ?? {})) as Obj;
  const def = definitionOf(copy);
  if (!def) return copy;
  const list: DomainEntry[] = [];
  const byKey = new Map<string, DomainEntry>();
  for (const d of domains) {
    const name = String(d.name ?? '').trim();
    if (name === '' || byKey.has(key(name))) continue;
    const entry: DomainEntry = { name, description: String(d.description ?? '').trim(), origin: d.origin, status: d.status };
    list.push(entry);
    byKey.set(key(name), entry);
  }
  setKnectaValues(def, { domains: list.length > 0 ? list : undefined });
  for (const ds of datasetsOf(def)) {
    const ext = readKnectaExtension(ds);
    const currentName = typeof ext.domain === 'string' ? ext.domain.trim() : '';
    const currentReason = typeof ext.domain_reason === 'string' ? ext.domain_reason : undefined;
    const wanted = Object.prototype.hasOwnProperty.call(assignments, ds.name) ? assignments[ds.name] : undefined;
    const targetName = wanted ? (wanted.domain ?? '').trim() : currentName;
    const entry = targetName === '' ? undefined : byKey.get(key(targetName));
    if (!entry) {
      setKnectaValues(ds, { domain: undefined, domain_reason: undefined });
      continue;
    }
    const sameDomain = key(currentName) === key(entry.name);
    const given = wanted?.reason?.trim();
    const reason = given ? given.slice(0, MAX_DOMAIN_REASON) : sameDomain ? currentReason : undefined;
    setKnectaValues(ds, { domain: entry.name, domain_reason: reason || undefined });
  }
  return copy;
}

/** The domain list of the model object (`semantic_model[0]`) taken out of it, as stored; null when it has none (#1163). */
export function detachDomainList(def: Obj): { element: Obj; domains: unknown[] | null } {
  const { domains } = readKnectaExtension(def);
  if (!Array.isArray(domains) || domains.length === 0) return { element: def, domains: null };
  return { element: detachKnectaValues(def, ['domains']).element, domains };
}

/** The domain of a dataset taken out of it, as stored; null when it has none (#1163). */
export function detachDomain(dataset: Obj): { element: Obj; assignment: { domain: string; reason?: string } | null } {
  const { domain, domain_reason: reason } = readKnectaExtension(dataset);
  if (typeof domain !== 'string' || domain === '') return { element: dataset, assignment: null };
  const hasReason = typeof reason === 'string';
  const { element } = detachKnectaValues(dataset, hasReason ? ['domain', 'domain_reason'] : ['domain']);
  return { element, assignment: { domain, ...(hasReason ? { reason } : {}) } };
}

/** The inverse of `detachDomainList`. */
export const attachDomainList = (def: Obj, domains: unknown[]): Obj => (domains.length > 0 ? attachKnectaValues(def, { domains }) : def);

/** The inverse of `detachDomain`. */
export const attachDomain = (dataset: Obj, { domain, reason }: { domain: string; reason?: string }): Obj =>
  attachKnectaValues(dataset, { domain, ...(reason === undefined ? {} : { domain_reason: reason }) });

/**
 * Problems of a wanted domain state: names unique (letter case ignored), not
 * empty and at most 60 characters, descriptions at most 300, and every
 * assignment naming a dataset of the model and a domain of the list (or
 * none). An empty list means the state is valid.
 */
export function validateDomainState(
  domains: Array<{ name: string; description?: string }>,
  assignments: Record<string, { domain: string | null }>,
  datasetNames: Iterable<string>,
): DomainProblem[] {
  const problems: DomainProblem[] = [];
  const seen = new Map<string, number>();
  domains.forEach((d, i) => {
    const name = typeof d?.name === 'string' ? d.name.trim() : '';
    if (name === '') problems.push({ pointer: `/domains/${i}/name`, message: 'A domain needs a name' });
    else if (name.length > MAX_DOMAIN_NAME) {
      problems.push({ pointer: `/domains/${i}/name`, message: `A domain name has at most ${MAX_DOMAIN_NAME} characters` });
    } else if (seen.has(key(name))) {
      problems.push({ pointer: `/domains/${i}/name`, message: `Domain "${name}" is listed twice (entry ${seen.get(key(name))})` });
    } else seen.set(key(name), i);
    if (typeof d?.description === 'string' && d.description.trim().length > MAX_DOMAIN_DESCRIPTION) {
      problems.push({ pointer: `/domains/${i}/description`, message: `A domain description has at most ${MAX_DOMAIN_DESCRIPTION} characters` });
    }
  });
  const known = new Set(datasetNames);
  for (const [dataset, a] of Object.entries(assignments)) {
    const pointer = `/assignments/${dataset}`;
    if (!known.has(dataset)) {
      problems.push({ pointer, message: `Dataset "${dataset}" is not in the model` });
      continue;
    }
    const domain = typeof a?.domain === 'string' ? a.domain.trim() : '';
    if (a?.domain !== null && domain === '') {
      problems.push({ pointer, message: 'A domain name or null is needed' });
    } else if (domain !== '' && !seen.has(key(domain))) {
      problems.push({ pointer, message: `Domain "${domain}" is not in the domain list` });
    }
  }
  return problems;
}

/** First sentence of a description on one line, at most `max` characters. */
export function firstSentence(text: unknown, max = 160): string {
  if (typeof text !== 'string') return '';
  const line = text.replace(/\s+/g, ' ').trim();
  if (line === '') return '';
  const m = /^(.*?[.!?])(\s|$)/.exec(line);
  const sentence = (m ? m[1] : line).trim();
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

/** What a domain screen or a prompt needs to know about one dataset. Never a value. */
export interface DomainDatasetInfo {
  name: string;
  label: string | null;
  /** Schema parsed from the source (`db.schema.table`), in its stored letter case. */
  schema: string | null;
  table: string | null;
  /** First sentence of the description. */
  description: string;
}

export function domainDatasets(document: unknown): DomainDatasetInfo[] {
  return datasetsOf(definitionOf(document)).map((ds) => {
    const source = datasetTable(ds);
    return {
      name: ds.name as string,
      label: datasetLabel(ds) ?? null,
      schema: source?.schema ?? null,
      table: source?.table ?? null,
      description: firstSentence(ds.description),
    };
  });
}

/** Relationships of the document as `from -> to` pairs between named datasets, each pair once. */
export function domainRelationshipPairs(document: unknown): Array<{ from: string; to: string }> {
  const def = definitionOf(document);
  const seen = new Set<string>();
  const out: Array<{ from: string; to: string }> = [];
  for (const r of def && Array.isArray(def.relationships) ? def.relationships : []) {
    if (!isObj(r) || typeof r.from !== 'string' || typeof r.to !== 'string') continue;
    const id = `${r.from}\u0000${r.to}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ from: r.from, to: r.to });
  }
  return out;
}
