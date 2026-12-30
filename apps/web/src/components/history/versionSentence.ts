/**
 * The "What changed" sentence of a version (#1173), built from its codes, names
 * and counts. Shared by the history of a semantic model and of a business
 * layer. The list does not say more than these: an old name only of a domain
 * that an import renamed, and not whether a review accepted or rejected.
 */
import type { ChangeAction, ChangeCounts, ChangedField, HistoryKind, HistoryLabel, HistoryLayer, HistoryVersion } from '../../services/changeHistory';

/** Text, or the name of an element or a file, which the screen sets apart. */
export type SentencePart = string | { name: string };

/** What the history is of, in a sentence. */
export const SUBJECT_NOUN: Record<HistoryLayer, string> = { model: 'model', business: 'business ontology' };

const KIND_NOUN: Record<HistoryKind, readonly [one: string, many: string]> = {
  dataset: ['dataset', 'datasets'],
  field: ['field', 'fields'],
  relationship: ['relationship', 'relationships'],
  metric: ['metric', 'metrics'],
  model: ['model property', 'model properties'],
  domains: ['domain list', 'domain lists'],
  context: ['context text', 'context texts'],
  root: ['ontology property', 'ontology properties'],
  concept: ['concept', 'concepts'],
  concept_relationship: ['relationship', 'relationships'],
  mapping: ['mapping', 'mappings'],
};

export const FIELD_WORD: Record<ChangedField, string> = {
  name: 'name',
  expression: 'formula',
  description: 'description',
  synonyms: 'synonyms',
  source: 'source',
  primary_key: 'primary key',
  unique_keys: 'unique keys',
  from_columns: 'join columns',
  to_columns: 'join columns',
  relationship_note: 'note for AI',
  dimension: 'time settings',
  number_format: 'number format',
  content: 'content',
  domains: 'domains',
  other: 'other properties',
  review_status: 'review status',
  check_status: 'check status',
};

/** Follow from another change, so they are named only when nothing else changed. */
const CONSEQUENCES: readonly ChangedField[] = ['review_status', 'check_status'];

export const num = (n: number) => n.toLocaleString('en-US');
export const kindNoun = (kind: HistoryKind, n = 1) => KIND_NOUN[kind]?.[n === 1 ? 0 : 1] ?? (n === 1 ? 'element' : 'elements');
const elements = (n: number) => `${num(n)} ${n === 1 ? 'element' : 'elements'}`;

/** "a", "a and b", "a, b and c". */
export function joined<T>(parts: readonly T[]): (T | string)[] {
  return parts.flatMap((part, i) => (i === 0 ? [part] : [i === parts.length - 1 ? ' and ' : ', ', part]));
}

const sum = (v: HistoryVersion, of: (c: ChangeCounts) => number) => Object.values(v.counts).reduce((n, c) => n + (c ? of(c) : 0), 0);

/** How many elements the labels stand for: those changed, else those only affected. */
const touched = (v: HistoryVersion) => v.elementCount || sum(v, (c) => c.affected);

/** Parts of the whole: the API labels them with a fixed word, not a name. */
const PARTS: Partial<Record<HistoryKind, string>> = {
  model: 'the model properties',
  domains: 'the domains',
  context: 'the generation context',
  root: 'the ontology properties',
};

/** "the metric x", "x, y and 4 more"; null when the version names nothing. */
function named(v: HistoryVersion): SentencePart[] | null {
  const [first] = v.labels;
  if (!first) return null;
  const total = Math.max(touched(v), v.labels.length);
  if (total === 1) return PARTS[first.kind] ? [PARTS[first.kind]!] : [`the ${kindNoun(first.kind)} `, { name: first.key }];
  const names: SentencePart[] = v.labels.map((l) => PARTS[l.kind] ?? { name: l.key });
  return joined(total > names.length ? [...names, `${num(total - names.length)} more`] : names);
}

/** `before` and the named elements, or `otherwise`. */
function about(v: HistoryVersion, before: string, otherwise: string, after = ''): SentencePart[] {
  const names = named(v);
  return names ? [`${before} `, ...names, ...(after ? [after] : [])] : [otherwise];
}

/** "3 elements added, 5 changed and 1 removed"; null when none was. */
function tally(v: HistoryVersion): string | null {
  const words = (['added', 'changed', 'removed'] as const).map((key) => [sum(v, (c) => c[key]), key] as const).filter(([n]) => n > 0);
  if (words.length === 0) return null;
  return joined(words.map(([n, word], i) => `${i === 0 ? elements(n) : num(n)} ${word}`)).join('');
}

const withTally = (v: HistoryVersion, ...before: SentencePart[]): SentencePart[] => {
  const counts = tally(v);
  return counts ? [...before, `: ${counts}`] : before;
};

/** ". Renamed the domains A to B, C to D and 2 more"; empty when the import renamed none. */
function domainRenames({ renamedDomains }: HistoryVersion): SentencePart[] {
  if (!renamedDomains?.domains.length) return [];
  const { domains } = renamedDomains;
  const total = Math.max(renamedDomains.total, domains.length);
  const pairs = domains.map(({ from, to }): SentencePart[] => [{ name: from }, ' to ', { name: to }]);
  return [`. Renamed the ${total === 1 ? 'domain' : 'domains'} `, ...joined(total > pairs.length ? [...pairs, [`${num(total - pairs.length)} more`]] : pairs).flat()];
}

/** "with 18 datasets and 22 relationships": the size of a new model. */
function size(v: HistoryVersion): string {
  const parts = (['dataset', 'relationship', 'metric', 'concept'] as const)
    .map((kind) => [v.counts[kind]?.added ?? 0, kind] as const)
    .filter(([n]) => n > 0)
    .map(([n, kind]) => `${num(n)} ${kindNoun(kind, n)}`);
  return parts.length > 0 ? ` with ${joined(parts).join('')}` : '';
}

/** "the formula and description of "; empty when the fields say nothing. */
function fieldsOf(label: HistoryLabel): string {
  const own = label.fields.filter((f) => !CONSEQUENCES.includes(f));
  const words = [...new Set((own.length > 0 ? own : label.fields).map((f) => FIELD_WORD[f] ?? 'other properties'))];
  if (words.length === 0) return '';
  return words.length > 3 ? 'several properties of ' : `the ${joined(words).join('')} of `;
}

function edited(v: HistoryVersion): SentencePart[] {
  const [first] = v.labels;
  if (!first) return ['Edited an element'];
  // An edit of a concept can only add or only remove a relationship or an attribute.
  if (sum(v, (c) => c.removed) === v.elementCount && v.elementCount > 0) return about(v, 'Removed', '');
  if (sum(v, (c) => c.added) === v.elementCount && v.elementCount > 0) return about(v, 'Added', '');
  // A rename also changes what names the element: the renamed one leads.
  const renamed = v.labels.filter((l) => l.fields.includes('name'));
  if (renamed.length === 1) {
    const others = touched(v) - 1;
    return [`Renamed a ${kindNoun(renamed[0].kind)} to `, { name: renamed[0].key }, ...(others > 0 ? [`, with ${num(others)} more ${others === 1 ? 'element' : 'elements'}`] : [])];
  }
  return touched(v) === 1 ? [`Edited ${fieldsOf(first)}the ${kindNoun(first.kind)} `, { name: first.key }] : about(v, 'Edited', '');
}

/** The first element of a kind the version names, else the first of all. */
const leading = (v: HistoryVersion, kind: HistoryKind) => v.labels.find((l) => l.kind === kind) ?? v.labels[0];

function added(v: HistoryVersion): SentencePart[] {
  const dataset = v.counts.dataset?.added === 1 ? leading(v, 'dataset') : undefined;
  if (!dataset || touched(v) === 1) return about(v, 'Added', 'Added an element');
  const rest = (['field', 'relationship'] as const).map((kind) => [v.counts[kind]?.added ?? 0, kind] as const).filter(([n]) => n > 0);
  return ['Added the dataset ', { name: dataset.key }, ...(rest.length > 0 ? [` with ${joined(rest.map(([n, kind]) => `${num(n)} ${kindNoun(kind, n)}`)).join('')}`] : [])];
}

function mapped(v: HistoryVersion): SentencePart[] {
  const counts = v.counts.mapping;
  const concept = leading(v, 'mapping');
  if (!concept) return ['Edited a mapping'];
  const before = counts?.added ? 'Added the mapping of ' : counts?.removed ? 'Removed the mapping of ' : 'Edited the mapping of ';
  return [before, { name: concept.key }];
}

/** A change of one concept also touches its relationships and its mapping. */
function concept(v: HistoryVersion, verb: string): SentencePart[] {
  const label = leading(v, 'concept');
  return label ? [`${verb} the ${kindNoun(label.kind)} `, { name: label.key }] : [`${verb} a concept`];
}

/** The concepts that got data. One whose key was set in the same step is there twice, as a concept and as a mapping. */
function connected(v: HistoryVersion): SentencePart[] {
  const total = v.counts.mapping?.added ?? 0;
  const names: SentencePart[] = [...new Set(v.labels.map((l) => l.key))].map((name) => ({ name }));
  if (names.length === 0) return ['Connected concepts to data'];
  return ['Connected ', ...joined(total > names.length ? [...names, `${num(total - names.length)} more`] : names), ' to data'];
}

function restored(v: HistoryVersion): SentencePart[] {
  const from = v.restoredFromVersion === null ? 'an earlier version' : `v${num(v.restoredFromVersion)}`;
  return touched(v) > 0 && touched(v) <= v.labels.length ? about(v, 'Restored', '', ` from ${from}`) : withTally(v, `Restored from ${from}`);
}

/** "Context changed: 1 note added, 2 files replaced"; the counts are absent on versions from before they were stored. */
function contextChanged({ contextChange: c }: HistoryVersion): SentencePart[] {
  if (!c) return ['Changed the generation context'];
  const counts: [n: number, noun: string, done: string][] = [
    [c.notesAdded, 'note', 'added'],
    [c.notesChanged, 'note', 'changed'],
    [c.notesRemoved, 'note', 'removed'],
    [c.filesAdded, 'file', 'added'],
    [c.filesReplaced, 'file', 'replaced'],
    [c.filesRemoved, 'file', 'removed'],
  ];
  const words = counts.filter(([n]) => n > 0).map(([n, noun, done]) => `${num(n)} ${noun}${n === 1 ? '' : 's'} ${done}`);
  return [words.length > 0 ? `Context changed: ${words.join(', ')}` : 'Changed the generation context'];
}

const SENTENCE: Record<ChangeAction, (v: HistoryVersion, layer: HistoryLayer) => SentencePart[]> = {
  baseline: () => ['History starts here'],
  created: (v, layer) =>
    v.fileName ? [`Created the ${SUBJECT_NOUN[layer]} from `, { name: v.fileName }, ...(size(v) ? [size(v)] : [])] : [`Created the ${SUBJECT_NOUN[layer]}${size(v)}`],
  element_added: added,
  element_edited: edited,
  element_reviewed: (v) => about(v, 'Reviewed', 'Reviewed an element'),
  bulk_reviewed: (v) => about(v, 'Reviewed', 'Reviewed several elements'),
  rejected_deleted: (v) => (touched(v) === 1 ? about(v, 'Deleted', '', ', which was rejected') : about(v, 'Deleted rejected elements:', 'Deleted rejected elements')),
  synonyms_added: (v) => about(v, 'Added synonyms to', 'Added synonyms'),
  proposal_applied: (v) => about(v, 'Applied the regenerated version of', 'Applied a regenerated version'),
  proposal_dismissed: (v) => about(v, 'Dismissed the regenerated version of', 'Dismissed a regenerated version'),
  model_edited: (v) => withTally(v, 'Edited the whole document'),
  imported: (v) => [...(v.fileName ? withTally(v, 'Imported ', { name: v.fileName }) : withTally(v, 'Imported a document')), ...domainRenames(v)],
  domains_changed: () => ['Changed the business domains'],
  context_updated: contextChanged,
  field_remapped: (v) => {
    const field = leading(v, 'field');
    return field ? ['Pointed the field ', { name: field.key }, ' at another column'] : ['Pointed a field at another column'];
  },
  relationship_checked: (v) => about(v, 'Checked', 'Checked a relationship', ' again'),
  metric_checked: (v) => about(v, 'Checked', 'Checked a metric', ' again'),
  regenerated: (v) => withTally(v, v.regenerationScope === 'context_change' ? 'Updated what a changed context affects, with AI' : 'Regenerated a part of the model with AI'),
  maintenance: (v, layer) => withTally(v, `Maintenance of the stored ${SUBJECT_NOUN[layer]}`),
  suite_reinstalled: (v) => withTally(v, 'Installed the benchmark suite again'),
  concept_added: (v) => concept(v, 'Added'),
  concept_edited: (v) => (v.labels.length === 0 ? ['Edited a concept'] : edited(v)),
  concept_deleted: (v) => concept(v, 'Deleted'),
  mapping_edited: mapped,
  data_connected: (v) => (v.semanticModel?.name ? ['Connected the semantic model ', { name: v.semanticModel.name }] : ['Connected a semantic model']),
  mappings_connected: connected,
  seeded: (v) => withTally(v, 'Filled in from the semantic model'),
  domain_assigned: (v) => about(v, 'Changed the domain of', 'Changed the domain of concepts'),
  domain_added: () => ['Added a domain'],
  domain_described: () => ['Changed the description of a domain'],
  domain_renamed: (v) => about(v, 'Renamed the domain of', 'Renamed a domain'),
  domain_removed: (v) => about(v, 'Removed the domain of', 'Removed a domain'),
  domains_filled: (v) => about(v, 'Filled in the domain of', 'Filled in domains'),
  restored,
};

/** What the version did, as text and names. A code this build does not know shows as its own words. */
export function versionSentence(version: HistoryVersion, layer: HistoryLayer): SentencePart[] {
  const build = SENTENCE[version.action] as (typeof SENTENCE)[ChangeAction] | undefined;
  if (build) return build(version, layer);
  const words = String(version.action).replace(/_/g, ' ');
  return withTally(version, words.charAt(0).toUpperCase() + words.slice(1));
}

/** The sentence as plain text. */
export const sentenceText = (parts: readonly SentencePart[]) => parts.map((p) => (typeof p === 'string' ? p : p.name)).join('');

/** The "Elements" column: "1 metric", "6 fields", "42 elements". */
export function elementsText(version: HistoryVersion): string {
  // A version that changed nothing but check results counts those.
  const of = (c: ChangeCounts) => (version.elementCount > 0 ? c.added + c.changed + c.removed : c.affected);
  const kinds = (Object.entries(version.counts) as [HistoryKind, ChangeCounts][]).filter(([, c]) => of(c) > 0);
  const total = version.elementCount || sum(version, of);
  if (total === 0) return 'None';
  return kinds.length === 1 ? `${num(total)} ${kindNoun(kinds[0][0], total)}` : elements(total);
}

/** Written by Knecta itself, with no person. */
const WITHOUT_PERSON: readonly ChangeAction[] = ['baseline', 'maintenance'];

export function actorName({ actor, action }: Pick<HistoryVersion, 'actor' | 'action'>): string {
  if (actor) return actor.displayName || 'Unnamed person';
  return WITHOUT_PERSON.includes(action) ? 'Knecta' : 'Deleted user';
}
