/**
 * What a person reads of an element at one version, per changed field (#1174):
 * a text, a list, or a status. Pure, and the same for a semantic model and a
 * business layer. The API names the fields that changed; which part of the
 * stored element each name stands for follows `change-history/diff.ts` there.
 */
import type { ChangedField, HistoryElementState, HistoryKind } from '../../services/changeHistory';
import type { CheckStatus, ReviewStatus } from '../../services/semanticModelElements';
import { isQueryDataset } from '../semantic-models/authoring/dataset/query/queryDataset';
import { numberFormatWords } from '../semantic-models/authoring/numberFormatValue';
import { fragmentYaml } from '../semantic-models/regeneration/fragmentDiff';
import { knectaValue } from '../semantic-models/review/datasetDocument';
import { CHECK_STATUS_LABEL } from '../semantic-models/review/reasonSentences';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (Array.isArray(x) ? x.join(', ') : String(x))) : []);
const NEWLINE = /\r\n|\r|\n/;

/** In the order they are shown. */
const FIELDS: readonly ChangedField[] = [
  'name', 'expression', 'description', 'synonyms', 'source', 'primary_key', 'unique_keys', 'from_columns', 'to_columns',
  'relationship_note', 'dimension', 'number_format', 'content', 'domains', 'other', 'review_status', 'check_status',
];
const STATUSES: readonly ChangedField[] = ['review_status', 'check_status'];
/** Kinds with a stored review and check. */
const REVIEWED: readonly HistoryKind[] = ['dataset', 'field', 'relationship', 'metric'];

export type ReviewValue =
  | { layer: 'model'; reviewStatus: ReviewStatus; checkStatus: CheckStatus; inModel: boolean }
  | { layer: 'business'; reviewed: boolean };
export interface CheckValue {
  status: CheckStatus;
  reasonCode: string | null;
}

/** One side of a field. No lines or no value: the element had none. */
interface Side {
  lines: string[];
  review?: ReviewValue | null;
  check?: CheckValue | null;
}

export interface FieldDiff {
  field: ChangedField;
  label: string;
  form: 'text' | 'list' | 'review' | 'check';
  /** SQL, names and YAML. */
  mono: boolean;
  before: Side;
  after: Side;
  /** What the panes cannot show. */
  note?: string;
}

/** What is read of a side: its own content, or the kept content of a rejected element. */
export function fragmentOf(state: HistoryElementState | null): Obj | null {
  if (!state) return null;
  if (state.fragment) return state.fragment;
  const proposal = state.row?.proposal;
  return isObj(proposal) && isObj(proposal.fragment) ? proposal.fragment : null;
}

/** The part that holds the names and texts: of the model root, its first definition. */
function body(kind: HistoryKind, fragment: Obj): Obj {
  const first = kind === 'model' && Array.isArray(fragment.semantic_model) ? fragment.semantic_model[0] : undefined;
  return isObj(first) ? first : fragment;
}

/** Each dialect that is not the plain one is named above its formula. */
function expressionText(b: Obj): string {
  const one = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (isObj(v) && Array.isArray(v.dialects)) {
      return v.dialects
        .map((d) => (isObj(d) ? (d.dialect === 'ANSI_SQL' || !d.dialect ? text(d.expression) : `-- ${String(d.dialect)}\n${text(d.expression)}`) : ''))
        .join('\n');
    }
    return v === undefined || v === null ? '' : fragmentYaml(v);
  };
  return [one(b.expression), one(b.derived_by)].filter(Boolean).join('\n');
}

function synonymsOf(b: Obj): string[] {
  if (isObj(b.ai_context) && Array.isArray(b.ai_context.synonyms)) return strings(b.ai_context.synonyms);
  return isObj(b.annotations) ? strings(b.annotations['knecta:synonyms']) : [];
}

/** The listed domains of the root record of a business layer: each name, with its description below. */
function listedDomainLines(b: Obj): string[] {
  const list = isObj(b.annotations) ? b.annotations['knecta:domains'] : undefined;
  return (Array.isArray(list) ? list : []).filter(isObj).flatMap((d) => [text(d.name), ...(d.description ? [`  ${text(d.description)}`] : [])]);
}

function noteOf(b: Obj): string {
  if (typeof b.ai_context === 'string') return b.ai_context;
  return isObj(b.ai_context) ? text(b.ai_context.instructions ?? b.ai_context.notes) : '';
}

const IDENTITY = ['source_key', 'source_kind', 'source_keys'] as const;

/** Where a dataset reads from, and the connections of the model it names. */
function sourceText(b: Obj): string {
  const keys = [...new Set([...strings(knectaValue(b, 'source_keys')), text(knectaValue(b, 'source_key'))].filter(Boolean))];
  const source = isObj(b.source) ? fragmentYaml(b.source) : text(b.source);
  return [source, keys.length > 0 ? `Connection: ${keys.join(', ')}` : ''].filter(Boolean).join('\n');
}

const columns = (b: Obj, dataset: string, list: string): string[] => {
  const names = strings(b[list]);
  const of = text(b[dataset]);
  return names.length > 0 ? names.map((c) => (of ? `${of}.${c}` : c)) : of ? [of] : [];
};

/** The domains with their datasets, as an indented list. */
function domainsText(fragment: Obj): string {
  const assignments = (Array.isArray(fragment.assignments) ? fragment.assignments : []).filter(isObj);
  const lines = (Array.isArray(fragment.domains) ? fragment.domains : []).filter(isObj).flatMap((d) => [
    text(d.name),
    ...(d.description ? [`  ${text(d.description)}`] : []),
    ...assignments.filter((a) => a.domain === d.name).map((a) => `  - ${text(a.dataset)}`),
  ]);
  return lines.join('\n');
}

function contentText(kind: HistoryKind, fragment: Obj): string {
  if (kind === 'domains') return domainsText(fragment);
  if (kind === 'context') return text(fragment.text);
  return fragmentYaml(fragment);
}

/** Shown under a name of its own, so not among the other properties. */
const NAMED_KEYS = [
  'name', 'description', 'expression', 'derived_by', 'source', 'primary_key', 'unique_keys', 'from', 'from_columns', 'to', 'to_columns',
  'dimension', 'ai_context', 'annotations', 'custom_extensions', 'reviewStatus',
];
const without = (o: Obj, keys: readonly string[]): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** Knecta keeps its values as JSON text inside an extension: shown as what they are. */
function extensionsOf(kind: HistoryKind, value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): unknown[] => {
    if (!isObj(entry) || typeof entry.data !== 'string') return [entry];
    try {
      const data: unknown = JSON.parse(entry.data);
      if (!isObj(data)) return [entry];
      const hidden = kind === 'dataset' ? IDENTITY : kind === 'field' || kind === 'metric' ? ['number_format'] : null;
      const own = hidden && isObj(data.knecta) ? { ...data, knecta: without(data.knecta, hidden) } : data;
      const kept = Object.fromEntries(Object.entries(own).filter(([, v]) => !(isObj(v) && Object.keys(v).length === 0)));
      return Object.keys(kept).length > 0 ? [{ ...entry, data: kept }] : [];
    } catch {
      return [entry];
    }
  });
}

/** Everything that has no name of its own, as YAML. */
function otherText(kind: HistoryKind, state: HistoryElementState, fragment: Obj): string {
  const b = body(kind, fragment);
  const context = isObj(b.ai_context) ? without(b.ai_context, kind === 'relationship' ? ['synonyms', 'instructions', 'notes'] : ['synonyms']) : kind === 'relationship' ? undefined : b.ai_context;
  const annotations = isObj(b.annotations) ? without(b.annotations, ['knecta:synonyms', 'knecta:domains']) : b.annotations;
  const extensions = extensionsOf(kind, b.custom_extensions);
  const rest: Obj = {
    ...(b === fragment ? {} : without(fragment, ['semantic_model'])),
    ...without(b, NAMED_KEYS),
    ai_context: context,
    annotations,
    custom_extensions: extensions.length > 0 ? extensions : undefined,
  };
  const row = state.row;
  if (row) {
    rest.origin = row.origin;
    if (row.editedByUser) rest.edited_by_a_person = true;
    if (state.fragment && isObj(row.proposal)) rest.waiting_regenerated_version = row.proposal;
  }
  const filled = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && !(isObj(v) && Object.keys(v).length === 0)));
  return Object.keys(filled).length > 0 ? fragmentYaml(filled) : '';
}

function reviewOf(kind: HistoryKind, state: HistoryElementState): ReviewValue | null {
  if (state.row) {
    const { reviewStatus, checkStatus, inModel } = state.row;
    return { layer: 'model', reviewStatus: reviewStatus as ReviewStatus, checkStatus: checkStatus as CheckStatus, inModel: state.fragment !== null && inModel !== false };
  }
  const own = state.fragment?.reviewStatus;
  return kind === 'concept' && typeof own === 'string' ? { layer: 'business', reviewed: own === 'reviewed' } : null;
}

const checkOf = (state: HistoryElementState): CheckValue | null =>
  state.row && text(state.row.checkStatus) in CHECK_STATUS_LABEL ? { status: state.row.checkStatus as CheckStatus, reasonCode: text(state.row.reasonCode) || null } : null;

const split = (value: string): string[] => (value === '' ? [] : value.split(NEWLINE));

function sideOf(kind: HistoryKind, field: ChangedField, state: HistoryElementState | null): Side {
  if (!state) return { lines: [] };
  if (field === 'review_status') return { lines: [], review: reviewOf(kind, state) };
  if (field === 'check_status') return { lines: [], check: checkOf(state) };
  const fragment = fragmentOf(state);
  if (!fragment) return { lines: [] };
  const b = body(kind, fragment);
  switch (field) {
    case 'name':
      return { lines: split(text(kind === 'context' ? b.title : b.name)) };
    case 'expression':
      return { lines: split(expressionText(b)) };
    case 'description':
      return { lines: split(text(b.description)) };
    case 'synonyms':
      return { lines: synonymsOf(b) };
    case 'source':
      return { lines: split(sourceText(b)) };
    case 'primary_key':
      return { lines: strings(b.primary_key) };
    case 'unique_keys':
      return { lines: strings(b.unique_keys) };
    case 'from_columns':
      return { lines: columns(b, 'from', 'from_columns') };
    case 'to_columns':
      return { lines: columns(b, 'to', 'to_columns') };
    case 'relationship_note':
      return { lines: split(noteOf(b)) };
    case 'dimension':
      return { lines: b.dimension === undefined ? [] : split(fragmentYaml(b.dimension)) };
    case 'number_format': {
      const format = knectaValue(b, 'number_format');
      // In words; a shape the editors do not know is shown as it is stored
      return { lines: format === undefined ? [] : split(numberFormatWords(format) ?? fragmentYaml(format)) };
    }
    case 'content':
      return { lines: split(contentText(kind, fragment)) };
    case 'domains':
      return { lines: listedDomainLines(b) };
    default:
      return { lines: split(otherText(kind, state, fragment)) };
  }
}

const FORM: Partial<Record<ChangedField, FieldDiff['form']>> = {
  synonyms: 'list', primary_key: 'list', unique_keys: 'list', from_columns: 'list', to_columns: 'list', review_status: 'review', check_status: 'check',
};
const PROSE: readonly ChangedField[] = ['name', 'description', 'synonyms', 'relationship_note'];

function labelOf(kind: HistoryKind, field: ChangedField, sides: readonly (HistoryElementState | null)[]): string {
  switch (field) {
    case 'name':
      return 'Name';
    case 'expression':
      return 'Formula';
    case 'description':
      return 'Description';
    case 'synonyms':
      return 'Synonyms';
    case 'source':
      return sides.some((s) => isQueryDataset(fragmentOf(s))) ? 'Query' : 'Source';
    case 'primary_key':
      return 'Primary key';
    case 'unique_keys':
      return 'Unique keys';
    case 'from_columns':
      return 'Join columns, from';
    case 'to_columns':
      return 'Join columns, to';
    case 'relationship_note':
      return 'Note for AI';
    case 'dimension':
      return 'Time settings';
    case 'number_format':
      return 'Number format';
    case 'content':
      return ({ domains: 'Business domains', mapping: 'Mapping', context: 'Text' } as Partial<Record<HistoryKind, string>>)[kind] ?? 'Definition';
    case 'domains':
      return 'Domains';
    case 'review_status':
      return 'Review status';
    case 'check_status':
      return 'Check';
    default:
      return 'Other properties';
  }
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The check is part of a review value only for the words of its chip: alone, it is a change of the check. */
const reviewKey = (review: ReviewValue | null | undefined) => (review?.layer === 'model' ? [review.reviewStatus, review.inModel] : review);
const readsSame = ({ form, before, after }: FieldDiff) => (form === 'review' ? equal(reviewKey(before.review), reviewKey(after.review)) : equal(before, after));

/** Why the panes look the same, or show less than there is. */
function noteFor(kind: HistoryKind, field: ChangedField, before: HistoryElementState | null, after: HistoryElementState | null, unchanged: boolean): string | undefined {
  if (field === 'content' && kind === 'context') {
    const sides = [before?.fragment, after?.fragment].filter((f): f is Obj => !!f);
    if (sides.some((f) => f.text === null)) return 'The text of one of these versions is not stored any more.';
    const longest = Math.max(0, ...sides.filter((f) => f.textTruncated === true).map((f) => Number(f.textLength) || 0));
    if (longest > 0) return `Only the start of the text is shown. The whole text has ${longest.toLocaleString('en-US')} characters.${unchanged ? ' What changed comes later in it.' : ''}`;
  }
  return unchanged ? 'It reads the same. Only how it is stored changed.' : undefined;
}

function diffOf(kind: HistoryKind, field: ChangedField, before: HistoryElementState | null, after: HistoryElementState | null): FieldDiff {
  const form = FORM[field] ?? 'text';
  let [a, b] = [sideOf(kind, field, before), sideOf(kind, field, after)];
  // The readable form leaves something out: the whole content then
  if (field === 'content' && kind === 'domains' && before && after && equal(a, b)) {
    [a, b] = [{ lines: split(fragmentYaml(before.fragment)) }, { lines: split(fragmentYaml(after.fragment)) }];
  }
  return {
    field,
    label: labelOf(kind, field, [before, after]),
    form,
    mono: !PROSE.includes(field) || (field === 'name' && REVIEWED.includes(kind)),
    before: a,
    after: b,
    note: noteFor(kind, field, before, after, before !== null && after !== null && equal(a, b)),
  };
}

const isEmpty = ({ lines, review, check }: Side) => lines.length === 0 && !review && !check;

/** Names every part of the kind, for a side that stands alone. A whole object has no parts. */
const partsOf = (kind: HistoryKind): readonly ChangedField[] =>
  kind === 'domains' || kind === 'mapping' ? ['content'] : kind === 'context' ? ['name', 'content'] : FIELDS.filter((f) => f !== 'content');

/**
 * The fields to show. `fields` are those the API names; without them, those
 * that read differently. With one side missing, everything the other has.
 */
export function fieldDiffs(kind: HistoryKind, before: HistoryElementState | null, after: HistoryElementState | null, fields?: readonly ChangedField[]): FieldDiff[] {
  if (before && after && fields) return FIELDS.filter((f) => fields.includes(f)).map((f) => diffOf(kind, f, before, after));
  const all = partsOf(kind).map((f) => diffOf(kind, f, before, after));
  return before && after ? all.filter((d) => !readsSame(d)) : all.filter((d) => !isEmpty(d.before) || !isEmpty(d.after));
}

/** The review status and the check of an element where they did not change. */
export function standingStatuses(kind: HistoryKind, state: HistoryElementState | null, shown: readonly FieldDiff[]): FieldDiff[] {
  if (!state) return [];
  return STATUSES.filter((f) => !shown.some((d) => d.field === f))
    .map((f) => diffOf(kind, f, state, state))
    .filter((d) => !isEmpty(d.after));
}
