import { Injectable } from '@nestjs/common';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { conceptOfReference } from './business-concept-reads';
import { BusinessOntologyReadService, type StoredConcept } from './business-ontology-read.service';
import type { RelationshipDocument } from './business.types';
import { knectaAnnotations } from './business-validator';
import { deriveStatus } from './mapping-status';

/** Most ontologies kept; the one read longest ago goes first. */
export const BUSINESS_ITEMS_MAX_ONTOLOGIES = 50;
/** Most items kept over all ontologies. The one just read is always kept. */
export const BUSINESS_ITEMS_MAX = 200_000;
const CONCEPTS_PER_TURN = 1_000;

/** A concept, attribute or relationship of a business model, as the list of data gaps shows it. */
export interface BusinessItem {
  kind: 'concept' | 'attribute' | 'relationship';
  /** The concept, or `Concept.relationship`. */
  name: string;
  concept: string;
  displayName: string;
  conceptDisplayName: string;
  domain: string | null;
}

export interface BusinessItems {
  /** Every item. The name of a value type that one attribute alone uses finds that attribute. */
  byName: ReadonlyMap<string, BusinessItem>;
  /** Items whose mapping status is `none`, by display name. */
  withoutData: readonly BusinessItem[];
  /** Items that can have data: not the calculated ones. */
  total: number;
}

const NO_ITEMS: BusinessItems = { byName: new Map(), withoutData: [], total: 0 };

/**
 * The items of a business model (BF.7, #1234), kept in memory per version of
 * the layer: a request reads the version only, and every write of the layer,
 * a mapping included, raises it. Read from PostgreSQL, never from the graph.
 */
@Injectable()
export class BusinessItemsReader {
  private readonly entries = new Map<string, { version: number; items: BusinessItems }>();
  private readonly loading = new Map<string, Promise<BusinessItems>>();

  constructor(private readonly layers: BusinessOntologyReadService) {}

  /** Empty before the first concept. Throws when the database does not answer. */
  async itemsOf(ontologyId: string): Promise<BusinessItems> {
    const version = await this.layers.getLayerVersion(ontologyId);
    if (version === 0) return NO_ITEMS;
    const known = this.entries.get(ontologyId);
    if (known?.version === version) {
      this.entries.delete(ontologyId);
      this.entries.set(ontologyId, known);
      return known.items;
    }
    const key = `${ontologyId}:${version}`;
    const running = this.loading.get(key) ?? this.load(ontologyId).finally(() => this.loading.delete(key));
    this.loading.set(key, running);
    return running;
  }

  /**
   * Those of `names` that are items, by the name asked for, as `itemsOf` has
   * them. Reads the concepts they name and what those need, never the layer:
   * it runs after an answer.
   */
  async itemsNamed(ontologyId: string, names: readonly string[]): Promise<ReadonlyMap<string, BusinessItem>> {
    if (names.length === 0) return NO_ITEMS.byName;
    const named = await this.layers.getConceptStatuses(ontologyId, [...new Set(names.flatMap((name) => [name, conceptOfReference(name)]))], null);
    // A value type stands for its attribute when one concept alone uses it
    const usersOf = (name: string): string[] => named.get(name)?.users.map((u) => u.name) ?? [];
    const users = names.flatMap((name) => (usersOf(name).length === 1 ? usersOf(name) : []));
    const concepts = new Map([...named].map(([name, { stored }]) => [name, stored]));
    const read = async (wanted: string[]): Promise<void> => {
      const more = [...new Set(wanted)].filter((name) => !concepts.has(name));
      if (more.length > 0) for (const concept of await this.layers.loadStoredConcepts(ontologyId, more)) concepts.set(concept.name, concept);
    };
    await read(users);
    // Whether a relationship is an attribute depends on the types of its roles
    await read([...concepts.values()].flatMap((c) => (c.document.relationships ?? []).flatMap((rel) => (rel.roles ?? []).map((r) => r.concept))));

    const { byName } = await businessItems([...concepts.values()]);
    return new Map(
      names.flatMap((name) => {
        const shared = named.get(name)?.stored.document.type === 'ValueType' && usersOf(name).length !== 1;
        const item = shared ? undefined : byName.get(name);
        return item ? [[name, item] as const] : [];
      }),
    );
  }

  private async load(ontologyId: string): Promise<BusinessItems> {
    const { model, concepts } = await this.layers.loadLayer(ontologyId);
    const items = await businessItems(concepts);
    const version = model?.version ?? 0;
    if ((this.entries.get(ontologyId)?.version ?? 0) <= version) {
      this.entries.delete(ontologyId);
      this.entries.set(ontologyId, { version, items });
      this.evict();
    }
    return items;
  }

  private evict(): void {
    let held = [...this.entries.values()].reduce((n, e) => n + e.items.byName.size, 0);
    for (const [ontologyId, { items }] of this.entries) {
      if (this.entries.size === 1 || (this.entries.size <= BUSINESS_ITEMS_MAX_ONTOLOGIES && held <= BUSINESS_ITEMS_MAX)) return;
      this.entries.delete(ontologyId);
      held -= items.byName.size;
    }
  }
}

/**
 * The items of the concepts of a layer. A flag counts as an attribute, as in
 * the answers of an ontology without data. A value type is no item: its
 * attributes are.
 */
export async function businessItems(concepts: readonly StoredConcept[]): Promise<BusinessItems> {
  const byConcept = new Map(concepts.map((c) => [c.name, c]));
  const types = new Map(concepts.map((c) => [c.name, c.document.type]));
  const titles = new Map(concepts.map((c) => [c.name, knectaAnnotations(c.document).displayName ?? c.name]));
  const byName = new Map<string, BusinessItem>();
  const withoutData: BusinessItem[] = [];
  /** Null once a second attribute uses the value type. */
  const byValueType = new Map<string, BusinessItem | null>();
  let total = 0;

  for (const [i, { document, mapping }] of concepts.entries()) {
    if (i > 0 && i % CONCEPTS_PER_TURN === 0) await yieldToEventLoop();
    if (document.type === 'ValueType') continue;
    // `none` depends on the mapping alone, so the semantic model is not read
    const status = deriveStatus(document, mapping, null, types);
    const add = (item: BusinessItem, itemStatus: typeof status.status) => {
      byName.set(item.name, item);
      if (itemStatus !== null) total++;
      if (itemStatus === 'none') withoutData.push(item);
      return item;
    };
    const conceptDisplayName = titles.get(document.name) as string;
    const shared = { concept: document.name, conceptDisplayName, domain: knectaAnnotations(document).domain ?? null };
    add({ kind: 'concept', name: document.name, displayName: conceptDisplayName, ...shared }, status.status);

    const relationships = document.relationships ?? [];
    const uses = new Map<string, number>();
    relationships.forEach((rel, n) => {
      const value = status.relationships[n].kind === 'link' ? undefined : rel.roles?.[0]?.concept;
      if (value) uses.set(value, (uses.get(value) ?? 0) + 1);
    });
    relationships.forEach((rel, n) => {
      const { kind, status: relationshipStatus } = status.relationships[n];
      const name = `${document.name}.${rel.name}`;
      if (kind === 'link') {
        add({ kind: 'relationship', name, displayName: sentenceOf(document.name, rel, titles), ...shared }, relationshipStatus);
        return;
      }
      const valueName = rel.roles?.[0]?.concept;
      const value = valueName ? byConcept.get(valueName) : undefined;
      const title = attributeTitle(rel, value, valueName !== undefined && (uses.get(valueName) ?? 0) > 1);
      const item = add({ kind: 'attribute', name, displayName: `${conceptDisplayName} · ${title}`, ...shared }, relationshipStatus);
      if (value) byValueType.set(value.name, byValueType.has(value.name) ? null : item);
    });
  }
  for (const [name, item] of byValueType) if (item) byName.set(name, item);
  const { compare } = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  withoutData.sort((a, b) => compare(a.displayName, b.displayName) || (a.name < b.name ? -1 : 1));
  return { byName, withoutData, total };
}

/** As an answer names it (`data-agent/agent/business-only/terms.ts`): a value type two attributes of the concept use names neither. */
function attributeTitle(rel: RelationshipDocument, value: StoredConcept | undefined, shared: boolean): string {
  const ofType = value && !shared ? knectaAnnotations(value.document).displayName : undefined;
  return knectaAnnotations(rel).displayName ?? ofType ?? humanize(rel.name);
}

/** "has_risk_level" as "Risk level" */
function humanize(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^has (?=\S)/, '');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "Supplier is rated by Risk assessment" */
function sentenceOf(concept: string, rel: RelationshipDocument, titles: ReadonlyMap<string, string>): string {
  const titleOf = (name: string) => titles.get(name) ?? name;
  const written = rel.verbalizes?.[0]?.replace(/\{([^}:]+)(?::[^}]+)?\}/g, (_all, name: string) => titleOf(name)).replace(/\s+/g, ' ').trim();
  if (written) return written;
  const verb = (knectaAnnotations(rel).displayName ?? humanize(rel.name)).toLowerCase();
  return [titleOf(concept), verb, ...(rel.roles ?? []).map((r) => titleOf(r.concept))].join(' ');
}
