/**
 * The concept form's own data (BF.4, #1231), without React: what is typed,
 * the request it stands for, and where a problem of the API belongs.
 *
 * A row keeps an id of its own, so a problem stays with its row while others
 * are added or removed. A new row left empty is not sent.
 */
import { ApiError } from '../../../../services/api';
import type {
  ConceptFormHidden,
  ConceptFormInput,
  ConceptFormProblem,
  ConceptFormView,
  ConceptValueKind,
} from '../../../../services/businessOntology';

export const VALUE_KINDS: ReadonlyArray<{ value: ConceptValueKind; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'integer', label: 'Whole number' },
  { value: 'decimal', label: 'Decimal' },
  { value: 'boolean', label: 'Yes/No' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
];

export interface AttributeRow {
  id: string;
  /** Technical name of an attribute the concept already has. */
  name?: string;
  displayName: string;
  valueKind: ConceptValueKind;
  identifier: boolean;
  /** Not shown; sent back as it was read. */
  description?: string | null;
  mapped: boolean;
}

/** The concept at the other end: an existing one by its technical name, or a new one (`name` null). */
export interface ConceptTarget {
  name: string | null;
  label: string;
}

export interface RelationshipRow {
  id: string;
  name?: string;
  verb: string;
  target: ConceptTarget | null;
  /** What stands in the search field, also when nothing is chosen yet. */
  typed: string;
  description?: string | null;
}

export interface ConceptDraft {
  displayName: string;
  domain: string | null;
  description: string;
  synonyms: string;
  /** The synonyms as read: sent as they are while the text is the same, so one with a comma in it stays whole. */
  readSynonyms: string[];
  attributes: AttributeRow[];
  relationships: RelationshipRow[];
}

let rowCount = 0;
const rowId = () => `row-${++rowCount}`;

export const newAttribute = (): AttributeRow => ({ id: rowId(), displayName: '', valueKind: 'text', identifier: false, mapped: false });
export const newRelationship = (): RelationshipRow => ({ id: rowId(), verb: '', target: null, typed: '' });

export const emptyDraft = (domain: string | null = null): ConceptDraft => ({
  displayName: '',
  domain,
  description: '',
  synonyms: '',
  readSynonyms: [],
  attributes: [newAttribute()],
  relationships: [newRelationship()],
});

export function draftOf(view: ConceptFormView): ConceptDraft {
  return {
    displayName: view.displayName ?? view.name,
    domain: view.domain,
    description: view.description ?? '',
    synonyms: view.synonyms.join(', '),
    readSynonyms: view.synonyms,
    attributes: view.attributes.map((a) => ({ id: rowId(), ...a })),
    relationships: view.relationships.map(({ concept, conceptDisplayName, ...r }) => {
      const label = conceptDisplayName ?? concept;
      return { id: rowId(), ...r, target: { name: concept, label }, typed: label };
    }),
  };
}

/** "vendor, provider" as two words, each once. */
export function parseSynonyms(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
}

const attributeSent = (a: AttributeRow) => a.name !== undefined || a.identifier || a.displayName.trim() !== '';
const relationshipSent = (r: RelationshipRow) => r.name !== undefined || r.verb.trim() !== '' || r.typed.trim() !== '';

/** The request, and the row each of its items came from. */
export function toRequest(draft: ConceptDraft): { input: ConceptFormInput; attributeIds: string[]; relationshipIds: string[] } {
  const attributes = draft.attributes.filter(attributeSent);
  const relationships = draft.relationships.filter(relationshipSent);
  return {
    input: {
      displayName: draft.displayName.trim(),
      domain: draft.domain,
      description: draft.description.trim() || null,
      synonyms: draft.synonyms === draft.readSynonyms.join(', ') ? draft.readSynonyms : parseSynonyms(draft.synonyms),
      attributes: attributes.map((a) => ({
        ...(a.name === undefined ? {} : { name: a.name }),
        displayName: a.displayName.trim(),
        valueKind: a.valueKind,
        ...(a.description === undefined ? {} : { description: a.description }),
        identifier: a.identifier,
      })),
      relationships: relationships.map((r) => ({
        ...(r.name === undefined ? {} : { name: r.name }),
        verb: r.verb.trim(),
        concept: r.target ? (r.target.name ?? r.target.label) : r.typed.trim(),
        ...(r.target && r.target.name === null ? { createIfMissing: true } : {}),
        ...(r.description === undefined ? {} : { description: r.description }),
      })),
    },
    attributeIds: attributes.map((a) => a.id),
    relationshipIds: relationships.map((r) => r.id),
  };
}

/** What a draft says, to compare two of them. */
export const fingerprint = (draft: ConceptDraft): string => JSON.stringify(toRequest(draft).input);

/** Messages by field: `displayName`, `synonyms`, `<row id>.<field>`, or `add-attributes` for the list as a whole. */
export type FieldProblems = Record<string, string>;

/** What must be filled in before anything is sent. */
export function missingFields(draft: ConceptDraft): FieldProblems {
  const out: FieldProblems = {};
  if (draft.displayName.trim() === '') out.displayName = 'Give the concept a name.';
  for (const a of draft.attributes.filter(attributeSent)) {
    if (a.displayName.trim() === '') out[`${a.id}.displayName`] = 'Give the attribute a name, or remove it.';
  }
  for (const r of draft.relationships.filter(relationshipSent)) {
    if (r.verb.trim() === '') out[`${r.id}.verb`] = 'Say how they connect, for example "holds".';
    if (!r.target) out[`${r.id}.concept`] = 'Choose a concept from the list.';
  }
  return out;
}

/** The problems of a refused write; null when the error has none. */
export function problemsOf(err: unknown): ConceptFormProblem[] | null {
  if (!(err instanceof ApiError)) return null;
  const problems = (err.details as { problems?: unknown } | undefined)?.problems;
  if (!Array.isArray(problems)) return null;
  const out = problems.filter((p): p is ConceptFormProblem => typeof p?.message === 'string').map((p) => ({ path: typeof p.path === 'string' ? p.path : '', message: p.message }));
  return out.length > 0 ? out : null;
}

const ATTRIBUTE_FIELDS = ['displayName', 'valueKind', 'identifier'];
const RELATIONSHIP_FIELDS = ['verb', 'concept'];

/** Each problem at its field; what belongs to none is general. */
export function placeProblems(problems: ConceptFormProblem[], attributeIds: string[], relationshipIds: string[]): { fields: FieldProblems; general: string[] } {
  const fields: FieldProblems = {};
  const general: string[] = [];
  for (const { path, message } of problems) {
    const [, root = '', index, field] = /^(\w+)(?:[[.](\d+)\]?)?(?:\.(\w+))?/.exec(path) ?? [];
    let key: string | null = null;
    if (['displayName', 'domain', 'description', 'synonyms'].includes(root)) key = root;
    // Something that was removed has no row: the message goes to its list.
    else if (index === undefined && (root === 'attributes' || root === 'relationships')) key = `add-${root}`;
    else if (index !== undefined && root === 'attributes' && attributeIds[Number(index)]) {
      key = `${attributeIds[Number(index)]}.${ATTRIBUTE_FIELDS.includes(field) ? field : 'displayName'}`;
    } else if (index !== undefined && root === 'relationships' && relationshipIds[Number(index)]) {
      key = `${relationshipIds[Number(index)]}.${RELATIONSHIP_FIELDS.includes(field) ? field : 'verb'}`;
    }
    if (key === null) general.push(message);
    else fields[key] = fields[key] ? `${fields[key]} ${message}` : message;
  }
  return { fields, general };
}

/** "Purchase request" inside a sentence: "a purchase request". A name in capitals such as "SKU" stays. */
export function inSentence(name: string): string {
  const trimmed = name.trim();
  if (trimmed === '') return 'it';
  const word = /^\p{Lu}(?!\p{Lu})/u.test(trimmed) ? trimmed.charAt(0).toLowerCase() + trimmed.slice(1) : trimmed;
  return `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
}

const HIDDEN_WORDS: Record<ConceptFormHidden, string> = {
  rules: 'rules',
  hierarchy: 'what it is a kind of',
  derived_concept: 'how the concept is calculated',
  derived_attributes: 'calculated attributes',
  derived_relationships: 'calculated relationships',
  multi_role_relationships: 'relationships between more than two concepts',
  flags: 'yes or no facts about the concept',
  custom_value_types: 'attributes with a kind of value of their own',
  identifiers: 'identifiers that are not attributes',
  multiplicity: 'how many of one go with the other',
  wording: 'other ways to say a relationship',
  attribute_synonyms: 'other names of attributes',
  annotations: 'annotations',
};

const listed = (words: string[]) => (words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/**
 * What the form leaves out, as one sentence; null when it shows everything.
 * Nearly every concept made from a semantic model has other names of
 * attributes, so these alone are a remark (`mild`), not a notice.
 */
export function hiddenSentence(notShown: readonly string[]): { text: string; mild: boolean } | null {
  if (notShown.length === 0) return null;
  if (notShown.every((code) => code === 'attribute_synonyms')) return { text: 'Other names of attributes are not shown here. Saving keeps them.', mild: true };
  const words = [...new Set(notShown.map((code) => HIDDEN_WORDS[code as ConceptFormHidden] ?? 'other details'))];
  return { text: `This concept has more than the form shows: ${listed(words)}. Saving keeps it as it is.`, mild: false };
}

/** The attributes and relationships the concept has and the draft no longer has. */
export function removedRows(draft: ConceptDraft, view: ConceptFormView | null): { attributes: AttributeRow[]; relationships: RelationshipRow[] } {
  if (!view) return { attributes: [], relationships: [] };
  const stored = draftOf(view);
  const gone = <T extends { name?: string }>(all: T[], kept: { name?: string }[]) => all.filter((r) => !kept.some((k) => k.name === r.name));
  return { attributes: gone(stored.attributes, draft.attributes), relationships: gone(stored.relationships, draft.relationships) };
}

/** "Supplier is saved. Contact person was created too." */
export function savedText(concept: ConceptFormView): string {
  const created = (concept.createdConcepts ?? []).map((name) => concept.relationships.find((r) => r.concept === name)?.conceptDisplayName ?? name);
  const also = created.length === 0 ? '' : ` ${listed(created)} ${created.length === 1 ? 'was' : 'were'} created too.`;
  return `${concept.displayName ?? concept.name} is saved.${also}`;
}
