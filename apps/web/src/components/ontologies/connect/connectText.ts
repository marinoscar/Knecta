/** Every word about connecting concepts to data (BF.10). An unknown reason says nothing: a code is never shown. */
import type { MappingProblem, MatchStrength } from '../../../services/connectData';
import type { AttributeView, ConceptView, ConnectedResult, RelationshipView } from './connectModel';

export const CONNECT_DATA = 'Connect data';
export const NO_DATA_YET = 'Leave as no data yet';

const nf = new Intl.NumberFormat('en-US');
export const countOf = (n: number, one: string, many = `${one}s`): string => `${nf.format(n)} ${n === 1 ? one : many}`;

/** "A", "A and B", "A, B and C". */
export const listOf = (parts: string[]): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

export const STRENGTH: Record<MatchStrength, { label: string; color: 'success' | 'warning' | 'default' }> = {
  strong: { label: 'Strong match', color: 'success' },
  check: { label: 'Check this one', color: 'warning' },
  none: { label: 'No match', color: 'default' },
};
export const OWN_CHOICE = 'Your choice';

const own = (map: Record<string, string>, code: string): string | undefined => (Object.prototype.hasOwnProperty.call(map, code) ? map[code] : undefined);

const DATASET_FOR: Record<string, string> = {
  same_name: 'the table has the same name',
  other_name: 'the table has one of its other names',
  similar_name: 'the table has a similar name',
  meaning: 'the table has a similar meaning',
};
const DATASET_AGAINST: Record<string, string> = {
  few_fields: 'Few of its fields fit.',
  no_key: 'The table has no declared key, so check that one row is one of them.',
  identifier_not_found: 'What identifies the concept is not the key of this table.',
  value_kind_differs: 'One field holds another kind of value.',
  similar_table: 'Another table fits about as well.',
  wanted_by_another: 'Another concept may come from the same table.',
  already_connected: 'Another concept already comes from this table.',
  no_evidence: 'Nothing in the names or fields points to this table.',
};

/** "3 of its 4 attributes have a field." */
function fieldsText(view: { attributes: ReadonlyArray<{ field: string | null }> }): string {
  const total = view.attributes.length;
  const found = view.attributes.filter((a) => a.field !== null).length;
  if (total === 1) return found === 1 ? 'its attribute has a field' : 'its attribute has no field';
  return `${nf.format(found)} of its ${nf.format(total)} attributes ${found === 1 ? 'has' : 'have'} a field`;
}

/** Why the table was suggested, then what speaks against it. */
export function datasetReason(view: Pick<ConceptView, 'reasons' | 'ownDataset'> & { attributes: ReadonlyArray<{ field: string | null }> }): string {
  const reasons = view.reasons.flatMap((r) => own(DATASET_FOR, r) ?? []);
  if (view.attributes.length > 0) reasons.push(fieldsText(view));
  const against = view.reasons.flatMap((r) => own(DATASET_AGAINST, r) ?? []);
  const lead = view.ownDataset ? '' : 'Suggested because ';
  const because = reasons.length > 0 && !view.reasons.includes('no_evidence') ? [`${lead}${listOf(reasons)}.`] : [];
  if (because.length > 0 && lead === '') because[0] = because[0].charAt(0).toUpperCase() + because[0].slice(1);
  return [...because, ...against].join(' ');
}

const ATTRIBUTE: Record<string, string> = {
  same_name: 'Same name',
  other_name: 'One of its other names',
  key: 'The key of the table',
  similar_name: 'Similar name',
  description: 'The description of the field says so',
  meaning: 'Similar meaning',
  value_kind_differs: 'it holds another kind of value',
  similar_field: 'another field fits as well',
  identifier_not_found: 'it is not the key of the table',
  no_field: 'No field holds this',
};

const AGAINST = new Set(['value_kind_differs', 'similar_field', 'identifier_not_found']);

/** "Similar name, but another field fits as well". */
export function attributeReason(a: Pick<AttributeView, 'own' | 'field' | 'reasons'>): string {
  if (a.own) return a.field === null ? 'You left it without data' : 'You chose this field';
  const against = a.reasons.filter((r) => AGAINST.has(r)).flatMap((r) => own(ATTRIBUTE, r) ?? []);
  const why = (a.reasons.includes('key') ? ['key'] : a.reasons).filter((r) => !AGAINST.has(r)).flatMap((r) => own(ATTRIBUTE, r) ?? [])[0];
  if (against.length === 0) return why ?? '';
  const text = `${why ? `${why}, but ` : ''}${listOf(against)}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A join that waits for the other concept still says why it is to be checked. */
export function relationshipReason(r: RelationshipView): string {
  if (!r.waits) return joinReason(r);
  const doubt = r.strength === 'check' && !(r.own && !r.reasons.includes('shared_declared')) ? joinReason(r) : '';
  return [doubt, `Joined only when ${r.conceptLabel} is confirmed too`].filter(Boolean).join('. ');
}

/** An unknown reason says nothing: it must not read as an explained match. */
function joinReason(r: RelationshipView): string {
  const why = (code: string) => r.reasons.includes(code);
  if (why('shared_declared')) return 'Another relationship of this concept uses the same join. Check which one it is';
  if (r.own) return r.value === null ? 'You left it without data' : 'You chose this join';
  if (why('not_between_two_concepts')) return 'It does not join two concepts';
  if (why('target_has_no_table')) return `${r.conceptLabel} has no table`;
  if (why('not_declared')) return 'The semantic model declares no join between the two tables';
  if (why('several_declared')) return 'The two tables are joined in more than one way';
  if (why('to_itself')) return 'The table is joined to itself, and which side is which cannot be known';
  if (why('table_not_sure')) return 'It depends on the two tables being right';
  return why('declared') && r.reasons.length === 1 ? 'Declared in the semantic model' : '';
}

/** What the join brings along: the key is in the table of the other concept. */
export const readsOtherText = (label: string, r: RelationshipView): string => (r.readsOther ? `Questions about ${label} can then also bring in ${r.conceptLabel}.` : '');

/** Under the name in the list. */
export function listText(view: ConceptView): string {
  const total = view.attributes.length;
  const found = view.attributes.filter((a) => a.field !== null).length;
  const what = view.dataset === null ? (view.ownDataset ? 'No data yet' : 'No table found') : view.waiting ? 'Reading the table' : total === 0 ? 'No attributes' : `${nf.format(found)} of ${countOf(total, 'attribute')}`;
  if (view.state === 'confirmed') return `Confirmed · ${what}`;
  if (view.state === 'again') return `Look again · ${what}`;
  return what;
}

const PROBLEM: Record<string, (p: MappingProblem) => string> = {
  CONCEPT_NOT_FOUND: () => 'It is no longer in the ontology.',
  CONCEPT_HAS_NO_DATA_OF_ITS_OWN: () => 'It is calculated or a type of value, so it has no table of its own.',
  DATASET_NOT_FOUND: (p) => `The semantic model has no table ${p.dataset ?? ''}`.trim() + '.',
  ATTRIBUTE_NOT_FOUND: (p) => `It no longer has the attribute ${p.attribute ?? ''}`.trim() + '.',
  FIELD_NOT_FOUND: (p) => `The table has no field ${p.field ?? ''}`.trim() + '. Choose another one.',
  RELATIONSHIP_NOT_FOUND: (p) => `It no longer has the relationship ${p.relationship ?? ''}`.trim() + '.',
  RELATIONSHIP_NOT_DECLARED: (p) => `${p.semanticRelationship ?? 'This join'} does not join the two tables. Choose another one, or leave the relationship without data.`,
  TARGET_NOT_CONNECTED: () => 'One of its relationships leads to a concept without data. Confirm that concept too, or leave the relationship without data.',
  NOTHING_IDENTIFIES: () => 'The table has no key of one field. Choose a field for at least one attribute.',
};

export const problemText = (p: MappingProblem): string => (Object.prototype.hasOwnProperty.call(PROBLEM, p.code) ? PROBLEM[p.code](p) : p.message);

/** Before the write: what the confirmed concepts go without, and where it is added later. Empty when that is nothing. */
export function leftOutText(views: ConceptView[]): string {
  const sure = views.filter((v) => v.state === 'confirmed' && v.dataset !== null);
  const attributes = sure.flatMap((v) => v.attributes).filter((a) => a.field === null).length;
  const relationships = sure.flatMap((v) => v.relationships).filter((r) => r.value === null || r.waits).length;
  if (attributes + relationships === 0) return '';
  const what = [...(attributes > 0 ? [countOf(attributes, 'attribute')] : []), ...(relationships > 0 ? [countOf(relationships, 'relationship')] : [])];
  return `Left out: ${listOf(what)}. A connected concept does not come back here, so add ${attributes + relationships === 1 ? 'it' : 'them'} later in its Data tab.`;
}

/** The banner on the ontology page. */
export function connectedText(r: ConnectedResult): { title: string; body: string } {
  const items = r.concepts + r.attributes + r.relationships;
  const parts = [countOf(r.concepts, 'concept'), ...(r.attributes > 0 ? [countOf(r.attributes, 'attribute')] : []), ...(r.relationships > 0 ? [countOf(r.relationships, 'relationship')] : [])];
  const more = r.withoutTotal - r.without.length;
  const gaps = [...r.without, ...(more > 0 ? [countOf(more, 'more concept')] : [])];
  const inside = [...(r.attributesWithout > 0 ? [countOf(r.attributesWithout, 'attribute')] : []), ...(r.relationshipsWithout > 0 ? [countOf(r.relationshipsWithout, 'relationship')] : [])];
  const body = [
    ...(gaps.length > 0 ? [`Still without data: ${listOf(gaps)}.`] : []),
    ...(inside.length > 0 ? [`In the concepts you connected, ${listOf(inside)} ${r.attributesWithout + r.relationshipsWithout === 1 ? 'has' : 'have'} no data yet.`] : []),
  ];
  return {
    title: `${countOf(items, 'item')} now ${items === 1 ? 'has' : 'have'} data: ${listOf(parts)}`,
    body: body.length > 0 ? body.join(' ') : 'Nothing was left out of what you connected.',
  };
}

/** When no table fits (OSL.3), and the way to add one to the semantic model. */
export const NO_TABLE = {
  lead: 'No table in the semantic model looks like this concept. What do you want to do?',
  setAside: 'No table is chosen for this concept. What do you want to do?',
  knowTitle: 'I know which table it is',
  missingTitle: 'The table is not there',
  noDataTitle: 'There is no data for it yet',
  noDataBody: 'That is fine, do nothing. The Data Agent can explain what it means, and says that it has no data yet.',
  openModel: 'Open semantic model',
  notHere: 'Table not here?',
  addIt: 'Add it to the semantic model.',
  changedTitle: 'The semantic model changed after this ontology was built.',
  rebuildFailed: 'The rebuild did not start',
};

/** What the model's new tables need; `notInGraph` is how many there are. */
export function changedModelText(notInGraph: number): string {
  const first = notInGraph > 0 ? `${countOf(notInGraph, 'new table')} ${notInGraph === 1 ? 'is' : 'are'} in this list after a rebuild.` : 'New tables are in this list after a rebuild.';
  return `${first} Your choices are kept.`;
}
