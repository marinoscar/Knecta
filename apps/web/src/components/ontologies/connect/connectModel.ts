/**
 * What the screen "Connect concepts to data" (BF.10) knows without React: the
 * choices of a person laid over the suggestions of the API, and what one write
 * sends. Only what a person confirmed is ever sent.
 *
 * A choice holds what the person set. The rest follows the suggestion, live:
 * how two concepts join depends on the table of both, and the other one can
 * change later. When that changes a concept that was confirmed, it asks for
 * another look ("again") and is not sent.
 */
import type { ConfirmedMapping, DatasetSuggestion, MappingSuggestion, MatchStrength } from '../../../services/connectData';

export interface Choice {
  /** Null: no data yet. Undefined only before the person chose anything: the fields and joins below are of this table. */
  dataset?: string | null;
  /** Attribute → field; null: no data yet. */
  fields: Record<string, string | null>;
  /** Relationship → relationship of the semantic model; null: no data yet. */
  relationships: Record<string, string | null>;
  confirmed: boolean;
  /** What the concept had when it was confirmed (`signature`). */
  seen?: string;
  /** Its name, for a message about a concept that is gone. */
  label?: string;
}

export type Choices = Record<string, Choice>;

/** A join of the semantic model. */
export interface Join {
  name: string;
  from: string;
  to: string;
}

export interface MatchData {
  /** Concepts without data, by technical name, as first suggested. */
  items: Record<string, MappingSuggestion>;
  /** Suggestions for a table a person chose, by `suggestionKey`. */
  byDataset: Record<string, DatasetSuggestion>;
  joins: Join[];
  /** The concepts that have data already. */
  connected: ReadonlySet<string>;
}

export interface AttributeView {
  attribute: string;
  label: string;
  field: string | null;
  /** The person set something else than what was suggested. */
  own: boolean;
  strength: MatchStrength;
  reasons: string[];
}

export interface RelationshipView {
  name: string;
  verb: string;
  concept: string;
  conceptLabel: string;
  value: string | null;
  options: Join[];
  own: boolean;
  strength: MatchStrength;
  reasons: string[];
  /** Chosen, and the key that joins is in the table of the other concept: this concept then reads that table too. */
  readsOther: boolean;
  /** Chosen, and the other concept has no data and is not confirmed: it is not sent. */
  waits: boolean;
}

export type ConceptState = 'confirmed' | 'again' | 'open';

export interface ConceptView {
  concept: string;
  label: string;
  dataset: string | null;
  /** The person chose another table than the suggested one. */
  ownDataset: boolean;
  strength: MatchStrength;
  reasons: string[];
  /** The suggestion for the chosen table is not here yet. */
  waiting: boolean;
  attributes: AttributeView[];
  relationships: RelationshipView[];
  state: ConceptState;
}

export const EMPTY_CHOICE: Choice = { fields: {}, relationships: {}, confirmed: false };

export const suggestionKey = (concept: string, dataset: string) => `${concept}\n${dataset}`;

export const labelOf = (item: Pick<MappingSuggestion, 'concept' | 'displayName'> | undefined, name: string): string => item?.displayName || name;

const has = (record: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(record, key);

/** The table a concept comes from as things stand; null without one. */
export function datasetOf(concept: string, data: MatchData, choices: Choices): string | null {
  const chosen = choices[concept]?.dataset;
  return chosen !== undefined ? chosen : (data.items[concept]?.suggestion?.dataset ?? null);
}

/** The suggestion for the table the concept has now; undefined while it is not known. */
export function suggestionFor(concept: string, data: MatchData, choices: Choices): DatasetSuggestion | null | undefined {
  const dataset = datasetOf(concept, data, choices);
  if (dataset === null) return null;
  const first = data.items[concept]?.suggestion;
  return first?.dataset === dataset ? first : data.byDataset[suggestionKey(concept, dataset)];
}

/** What a confirmation covers: another attribute or relationship asks for another look. */
export const signature = (s: DatasetSuggestion): string =>
  JSON.stringify([s.attributes.map((a) => a.attribute).sort(), s.relationships.map((r) => `${r.name}>${r.concept}`).sort()]);

const between = (joins: Join[], a: string, b: string) => joins.filter((j) => (j.from === a && j.to === b) || (j.from === b && j.to === a));

function relationshipsOf(concept: string, suggestion: DatasetSuggestion, data: MatchData, choices: Choices): RelationshipView[] {
  const own = suggestion.dataset;
  const stored = choices[concept]?.relationships ?? {};
  const rows = suggestion.relationships.map((r) => {
    const target = data.items[r.concept];
    const base = { name: r.name, verb: r.verb, concept: r.concept, conceptLabel: labelOf(target, r.concept) };
    const none = (reason: string): RelationshipView => ({ ...base, value: null, options: [], own: false, strength: 'none', reasons: [reason], readsOther: false, waits: false });
    if (r.reasons.includes('not_between_two_concepts')) return none('not_between_two_concepts');

    const suggested = data.joins.find((j) => j.name === r.semanticRelationship);
    // The table of a concept that is not in the list is known to the API only: the suggested join tells it.
    const theirs = target ? datasetOf(r.concept, data, choices) : suggested ? (suggested.from === own ? suggested.to : suggested.from) : null;
    if (theirs === null) return none(target ? 'target_has_no_table' : (r.reasons[0] ?? 'target_has_no_table'));
    // The API knows a join whose columns are not fields, which cannot be used.
    const refused = r.reasons.includes('not_declared') && (!target || target.suggestion?.dataset === theirs);
    const options = refused ? [] : between(data.joins, own, theirs);
    if (options.length === 0) return none('not_declared');

    const byDefault = options.find((j) => j.name === r.semanticRelationship)?.name ?? (options.length === 1 ? options[0].name : null);
    const chosen = has(stored, r.name) ? stored[r.name] : undefined;
    const kept = chosen === null || options.some((j) => j.name === chosen) ? chosen : undefined;
    const value = kept === undefined ? byDefault : kept;
    const same = value === r.semanticRelationship && value !== null;
    return {
      ...base,
      value,
      options,
      own: value !== byDefault,
      strength: same ? r.strength : value === null ? 'none' : 'check',
      reasons: same ? r.reasons : options.length > 1 ? ['several_declared'] : r.concept === concept ? ['to_itself'] : ['declared'],
      readsOther: options.some((j) => j.name === value && j.from !== own),
      waits: false,
    };
  });
  // One join is never sure for two relationships, also when a person chose the second.
  return rows.map((r) =>
    r.value !== null && !r.reasons.includes('shared_declared') && rows.some((o) => o !== r && o.value === r.value) ? { ...r, strength: 'check', reasons: [...r.reasons, 'shared_declared'] } : r,
  );
}

/** True when what was confirmed is still what the screen shows. */
function holds(choice: Choice, suggestion: DatasetSuggestion, relationships: RelationshipView[]): boolean {
  if (choice.seen !== signature(suggestion)) return false;
  return relationships.every((r) => (has(choice.relationships, r.name) ? choice.relationships[r.name] === r.value : r.value === null));
}

function stateOf(concept: string, data: MatchData, choices: Choices): ConceptState {
  const choice = choices[concept];
  if (!choice?.confirmed || !data.items[concept]) return 'open';
  const suggestion = suggestionFor(concept, data, choices);
  if (!suggestion) return 'again';
  return holds(choice, suggestion, relationshipsOf(concept, suggestion, data, choices)) ? 'confirmed' : 'again';
}

export function viewOf(concept: string, data: MatchData, choices: Choices): ConceptView | null {
  const item = data.items[concept];
  if (!item) return null;
  const choice = choices[concept] ?? EMPTY_CHOICE;
  const dataset = datasetOf(concept, data, choices);
  const suggestion = suggestionFor(concept, data, choices);
  const relationships = suggestion ? relationshipsOf(concept, suggestion, data, choices) : [];
  return {
    concept,
    label: labelOf(item, concept),
    dataset,
    ownDataset: dataset !== (item.suggestion?.dataset ?? null),
    strength: suggestion?.strength ?? 'none',
    reasons: suggestion?.reasons ?? [],
    waiting: dataset !== null && !suggestion,
    attributes: (suggestion?.attributes ?? []).map((a) => {
      const field = has(choice.fields, a.attribute) ? choice.fields[a.attribute] : a.field;
      return { attribute: a.attribute, label: a.displayName || a.attribute, field, own: field !== a.field, strength: a.strength, reasons: a.reasons };
    }),
    relationships: relationships.map((r) => ({
      ...r,
      waits: r.value !== null && r.concept !== concept && !data.connected.has(r.concept) && stateOf(r.concept, data, choices) !== 'confirmed',
    })),
    state: stateOf(concept, data, choices),
  };
}

/** The choice that confirms what the screen shows. */
export function confirmed(view: ConceptView, suggestion: DatasetSuggestion, choice: Choice = EMPTY_CHOICE): Choice {
  const relationships: Choice['relationships'] = {};
  for (const r of view.relationships) {
    // One left empty by the person stays empty; one that cannot be joined yet asks again when it can.
    if (r.value !== null) relationships[r.name] = r.value;
    else if (r.options.length > 0 || choice.relationships[r.name] === null) relationships[r.name] = null;
  }
  return {
    dataset: view.dataset,
    fields: Object.fromEntries(view.attributes.map((a) => [a.attribute, a.field])),
    relationships,
    confirmed: true,
    seen: signature(suggestion),
    label: view.label,
  };
}

/** What one write sends for the confirmed concepts. */
export function toItems(views: ConceptView[]): ConfirmedMapping[] {
  return views
    .filter((v) => v.state === 'confirmed' && v.dataset !== null)
    .map((v) => ({
      concept: v.concept,
      dataset: v.dataset as string,
      fields: v.attributes.flatMap((a) => (a.field === null ? [] : [{ attribute: a.attribute, field: a.field }])),
      relationships: v.relationships.flatMap((r) => (r.value === null || r.waits ? [] : [{ name: r.name, semanticRelationship: r.value }])),
    }));
}

/** What the ontology page says after the write; handed over in the state of the address. */
export interface ConnectedResult {
  version: number;
  concepts: number;
  attributes: number;
  relationships: number;
  /** Of the concepts that were connected. */
  attributesWithout: number;
  relationshipsWithout: number;
  /** The first concepts that still have no data, and how many there are. */
  without: string[];
  withoutTotal: number;
}

const NAMES_SHOWN = 3;

export function resultOf(version: number, sent: ConfirmedMapping[], views: ConceptView[], total: number): ConnectedResult {
  const names = new Set(sent.map((i) => i.concept));
  const mine = views.filter((v) => names.has(v.concept));
  const sum = (of: (v: ConceptView) => number) => mine.reduce((n, v) => n + of(v), 0);
  const attributes = sent.reduce((n, i) => n + i.fields.length, 0);
  const relationships = sent.reduce((n, i) => n + i.relationships.length, 0);
  return {
    version,
    concepts: sent.length,
    attributes,
    relationships,
    attributesWithout: sum((v) => v.attributes.length) - attributes,
    relationshipsWithout: sum((v) => v.relationships.length) - relationships,
    without: views.filter((v) => !names.has(v.concept)).slice(0, NAMES_SHOWN).map((v) => v.label),
    withoutTotal: Math.max(0, total - sent.length),
  };
}

// ─── Kept in the browser until they are applied ────────────────────────────────

/** Per person and ontology. It holds names of concepts, tables and fields: never a value or a description. */
export const storageKey = (userId: string, ontologyId: string) => `knecta:connect-data:${userId}:${ontologyId}`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const names = (v: unknown): Record<string, string | null> =>
  isRecord(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || typeof x === 'string')) as Record<string, string | null>) : {};

export function readChoices(userId: string, ontologyId: string): Choices {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey(userId, ontologyId)) ?? 'null');
    if (!isRecord(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).flatMap(([concept, c]): Array<[string, Choice]> => {
        if (!isRecord(c)) return [];
        // From before the table was always kept: which table its fields are of is not known.
        if (typeof c.dataset !== 'string' && c.dataset !== null) return [];
        const choice: Choice = { dataset: c.dataset, fields: names(c.fields), relationships: names(c.relationships), confirmed: c.confirmed === true };
        if (typeof c.seen === 'string') choice.seen = c.seen;
        if (typeof c.label === 'string') choice.label = c.label;
        return [[concept, choice]];
      }),
    );
  } catch {
    return {};
  }
}

/** False when the browser refused (private mode, quota): the choices still hold for this visit. */
export function writeChoices(userId: string, ontologyId: string, choices: Choices): boolean {
  try {
    if (Object.keys(choices).length === 0) window.localStorage.removeItem(storageKey(userId, ontologyId));
    else window.localStorage.setItem(storageKey(userId, ontologyId), JSON.stringify(choices));
    return true;
  } catch {
    return false;
  }
}
