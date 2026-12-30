/**
 * What the finding page says about one finding besides its title (OD.9):
 * what changed in the source, and what it affects, layer by layer, with the
 * findings it explains on the row of the element they are about. Pure
 * functions of names, codes and counts, like `findingText.ts`.
 */
import type { DoctorAffects, DoctorFinding, DoctorFindingDetailResponse, DoctorRef, DoctorSubject } from '../../../services/ontologyDoctor';
import { datasetPath, elementPath } from './treatmentLinks';
import { evidenceNames, evidenceNumber, evidenceText, findingText, joinNames, metricName, plural } from './findingText';

// ---------------------------------------------------------------- the source

export type SourceTone = 'removed' | 'new' | 'changed' | 'unknown';

export interface SourceChange {
  tone: SourceTone;
  word: string;
  name: string;
  detail: string | null;
}

export interface SourceChanges {
  heading: string;
  changes: SourceChange[];
  /** How many more there are than the finding names. */
  more: number;
  note: string | null;
}

/** The changed objects of a warehouse finding; null when it is not about one (another layer, or the connection itself). */
export function sourceChanges(f: DoctorFinding): SourceChanges | null {
  if (f.layer !== 'warehouse') return null;
  const { subject, evidence } = f;
  const { sentence } = findingText(f);
  const table = subject.source ?? subject.key;
  const all = (changes: SourceChange[], note: string | null, total = changes.length): SourceChanges => ({
    heading: f.code === 'table_unreadable' ? 'What could not be read in the source' : 'What changed in the source',
    changes,
    note,
    more: Math.max(0, total - changes.length),
  });
  const inTable = subject.source ? `in the table ${subject.source}` : null;
  const details = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ') || null;

  switch (f.code) {
    case 'column_removed': {
      const candidates = evidenceNames(evidence, 'renameCandidates');
      const prefix = subject.dataset ? `${subject.dataset}.` : '';
      const note =
        candidates.length === 1
          ? 'Same table and type, one gone and one new: likely a rename. It is a suggestion; you confirm it.'
          : candidates.length > 1
            ? 'The same table has several columns of a matching type that the model does not use. One of them may be the new name; you decide.'
            : Array.isArray(evidence.renameCandidates)
              ? 'The same table has no unused column of a matching type, so this does not look like a rename.'
              : sentence; // no rename was looked for
      return all(
        [
          { tone: 'removed', word: 'Removed', name: subject.key, detail: details(evidenceText(evidence, 'storedType'), inTable) },
          ...candidates.map((c): SourceChange => ({ tone: 'new', word: 'New', name: `${prefix}${c}`, detail: 'matching type · not in the semantic model' })),
        ],
        note,
      );
    }
    case 'column_type_changed': {
      const from = evidenceText(evidence, 'storedType');
      const to = evidenceText(evidence, 'liveType');
      return all([{ tone: 'changed', word: 'Changed', name: subject.key, detail: details(from && to ? `from ${from} to ${to}` : 'its type', inTable) }], sentence);
    }
    case 'table_removed': {
      const datasets = evidenceNames(evidence, 'datasets');
      const uncertain = evidence.existenceConfirmed === false;
      return all(
        [
          {
            tone: uncertain ? 'unknown' : 'removed',
            word: uncertain ? 'Not visible' : 'Removed',
            name: table,
            detail: datasets.length > 0 ? `table of the database behind the ${datasets.length === 1 ? 'table' : 'tables'} ${joinNames(datasets)}` : 'table of the database',
          },
        ],
        sentence,
      );
    }
    case 'table_unreadable': {
      const hidden = evidence.partial === true ? evidenceNames(evidence, 'hiddenColumns') : [];
      const rows = hidden.length > 0 ? hidden.map((c) => ({ name: `${table}.${c}`, detail: 'column' })) : [{ name: table, detail: 'table' }];
      return all(
        rows.map((r): SourceChange => ({ tone: 'unknown', word: 'Not readable', ...r })),
        sentence,
        hidden.length > 0 ? (evidenceNumber(evidence, 'count') ?? rows.length) : rows.length,
      );
    }
    case 'new_table':
    case 'new_column': {
      const isTable = f.code === 'new_table';
      const names = evidenceNames(evidence, isTable ? 'tables' : 'columns');
      if (names.length === 0) return null;
      const dataset = subject.dataset ?? subject.key;
      return all(
        names.map((n): SourceChange => ({ tone: 'new', word: 'New', name: isTable ? n : `${dataset}.${n}`, detail: `${isTable ? 'table' : 'column'} · not in the semantic model` })),
        sentence,
        evidenceNumber(evidence, 'count') ?? names.length,
      );
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- the impact

export type ImpactTone = 'error' | 'warning' | 'neutral';

export interface ImpactItem {
  key: string;
  text: string;
  /** null: the element is gone, or the reader may not open it. */
  to: string | null;
  /** What the check-up found on this element, explained by this finding. */
  explained: string[];
}

export interface ImpactRow {
  list: keyof DoctorAffects;
  /** "Semantic model". */
  layer: string;
  /** "2 metrics". */
  what: string;
  state: { text: string; tone: ImpactTone } | null;
  items: ImpactItem[];
}

export interface Impact {
  rows: ImpactRow[];
  /** Explained findings on something no row lists, such as a removed dataset. */
  others: { id: string; title: string; sentence: string }[];
}

interface ImpactContext {
  ontologyId: string;
  semanticModelId?: string;
  hasPermission: (permission: string) => boolean;
}

const LISTS: { list: keyof DoctorAffects; kind: DoctorSubject['kind']; layer: string; one: string; many: string }[] = [
  { list: 'fields', kind: 'field', layer: 'Semantic model', one: 'field', many: 'fields' },
  { list: 'relationships', kind: 'relationship', layer: 'Semantic model', one: 'relationship', many: 'relationships' },
  { list: 'metrics', kind: 'metric', layer: 'Semantic model', one: 'metric', many: 'metrics' },
  { list: 'concepts', kind: 'concept', layer: 'Business ontology', one: 'concept', many: 'concepts' },
  { list: 'verifiedQueries', kind: 'verified_query', layer: 'Verified queries', one: 'query', many: 'queries' },
  { list: 'valueIndexFields', kind: 'field', layer: 'Stored values', one: 'field', many: 'fields' },
];

/** The list whose row shows a finding on this subject. */
function listOf(f: DoctorFinding): keyof DoctorAffects | null {
  if (f.code === 'value_index_field_failed') return 'valueIndexFields';
  return LISTS.find((l) => l.kind === f.subject.kind)?.list ?? null;
}

/** The affected elements of one list, with the subject itself and the concepts the finding is grouped under. */
function refsOf(f: DoctorFinding, list: keyof DoctorAffects): DoctorRef[] {
  const refs = new Map((f.affects[list] ?? []).map((r) => [r.key, r]));
  const { kind, key } = f.subject;
  if (listOf(f) === list && !refs.has(key)) refs.set(key, { kind, key, name: f.subject.field ?? key });
  if (list === 'concepts') for (const c of f.concepts) if (!refs.has(c)) refs.set(c, { kind: 'concept', key: c, name: c });
  return [...refs.values()];
}

function stateOf(f: DoctorFinding, list: keyof DoctorAffects, folded: DoctorFinding[]): ImpactRow['state'] {
  const isSubject = listOf(f) === list;
  if (f.code === 'verified_query_disabled') return isSubject ? { text: 'disabled', tone: 'neutral' } : null;
  if (f.code === 'value_index_field_failed') return isSubject ? { text: 'values missing', tone: 'warning' } : null;
  if (f.severity === 'info') return null;
  if (f.severity === 'inconclusive') return { text: 'not checked', tone: 'neutral' };
  if (f.severity === 'degraded') return { text: 'may be affected', tone: 'warning' };

  const gone = f.code === 'table_removed' || f.code === 'column_removed';
  if (list === 'concepts') {
    return isSubject || folded.some((x) => x.code === 'concept_mapping_broken') ? { text: 'mapping broken', tone: 'error' } : { text: 'affected', tone: 'warning' };
  }
  if (list === 'verifiedQueries') return gone || isSubject ? { text: 'will fail', tone: 'error' } : { text: 'may fail', tone: 'warning' };
  if (list === 'valueIndexFields') return { text: 'out of date', tone: 'warning' };
  return gone || isSubject ? { text: 'broken', tone: 'error' } : { text: 'may fail', tone: 'warning' };
}

/** What a finding affects, one row per kind of element that has any. */
export function impactOf(f: DoctorFindingDetailResponse, { ontologyId, semanticModelId = '', hasPermission }: ImpactContext): Impact {
  const questions = new Map(f.resolved.verifiedQueries.map((q) => [q.id, q.question]));
  const concepts = new Map(f.resolved.concepts.map((c) => [c.name, c.domain]));
  const readsModel = semanticModelId !== '' && hasPermission('semantic_models:read');
  const placed = new Set<string>();

  const describe = (list: keyof DoctorAffects, { key, name }: DoctorRef): Pick<ImpactItem, 'text' | 'to'> => {
    switch (list) {
      case 'verifiedQueries': {
        const question = questions.get(key);
        return question
          ? { text: question, to: `/ontologies/${ontologyId}?${new URLSearchParams({ section: 'verified', query: key }).toString()}` }
          : { text: 'A verified query that no longer exists', to: null };
      }
      case 'concepts': {
        const domain = concepts.get(key);
        return {
          text: domain ? `${key} (${domain})` : key,
          to: concepts.has(key) ? `/ontologies/${ontologyId}?${new URLSearchParams({ concept: key, tab: 'data' }).toString()}` : null,
        };
      }
      case 'metrics':
        return { text: metricName(key), to: readsModel ? elementPath(semanticModelId, 'metrics', key) : null };
      case 'relationships':
        return { text: key, to: readsModel ? elementPath(semanticModelId, 'relationships', key) : null };
      default: {
        // `dataset.field`, and either name may hold a dot.
        const dataset = key.endsWith(`.${name}`) ? key.slice(0, -(name.length + 1)) : key.split('.')[0];
        return { text: key, to: readsModel ? datasetPath(semanticModelId, dataset, key) : null };
      }
    }
  };

  const rows = LISTS.flatMap(({ list, layer, one, many }): ImpactRow[] => {
    const refs = refsOf(f, list);
    if (refs.length === 0) return [];
    const folded = f.folded.filter((x) => listOf(x) === list);
    const items = refs.map((ref): ImpactItem => {
      const own = folded.filter((x) => x.subject.key === ref.key);
      own.forEach((x) => placed.add(x.id));
      return { key: ref.key, ...describe(list, ref), explained: own.map((x) => findingText(x).sentence) };
    });
    // What has something to say comes first, so "Show all" never hides it behind plain names.
    items.sort((a, b) => Number(b.explained.length > 0) - Number(a.explained.length > 0));
    return [{ list, layer, what: plural(refs.length, one, many), state: stateOf(f, list, folded), items }];
  });

  const others = f.folded.filter((x) => !placed.has(x.id)).map((x) => ({ id: x.id, ...findingText(x) }));
  return { rows, others };
}
