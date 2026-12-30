/**
 * What a changed generation context touches (SCE.7, #1341;
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md, "Changing the context of a
 * model"). Pure: no database, no model call.
 *
 * The parts of the context as it is are held against the parts it would have.
 * Of a changed text only the sections with a changed line count, old and new: a
 * page break, a blank line or the same file again touches nothing. Holds texts,
 * file names and headings: never log or audit it.
 */
import type { Steps } from '../../common/utils/yield-to-event-loop';
import { definitionOf } from '../elements/element-document';
import { metricTouches } from '../regeneration/merge-regeneration';
import type { SourceRef } from '../sources/dataset-source';
import { changedLines, rangesOf, readLines, type TextRange } from './changed-lines';
import type { ContextPartContent, ContextPartKind } from './context-parts';
import type { MatchableSection, SectionMatch, SectionTarget } from './sections/match-sections';
import { tableOfDataset } from './sections/section-vocabulary';
import { splitSections } from './sections/split-sections';

export const CONTEXT_CHANGE_KINDS = ['note_added', 'note_changed', 'note_removed', 'file_added', 'file_removed', 'file_replaced'] as const;
export type ContextChangeKind = (typeof CONTEXT_CHANGE_KINDS)[number];

/** A part of either list. */
export interface ComparedPart extends ContextPartContent {
  /** Of a stored part; null for one that is not stored yet. */
  id: string | null;
  pageStarts: readonly number[] | null;
}

export interface PartChange {
  kind: ContextChangeKind;
  before: ComparedPart | null;
  after: ComparedPart | null;
}

/** What a change touches, by name and in the order of the model. */
export interface Touched {
  /** A note or a section about no table in particular: every dataset and metric is in the lists. */
  everything: boolean;
  datasets: string[];
  metrics: string[];
}

const isNote = ({ kind }: ContextPartContent) => kind === 'text';
const nameOf = ({ title }: ContextPartContent) => title.trim().toLowerCase();

/**
 * What a person did to the parts: in the order of the new list, what was
 * removed at the end. A part with the id of a stored one is that part. Else a
 * file is replaced by one with its name, without case, and a note or file that
 * was sent again as it is has not changed. The order of the parts is no change.
 */
export function partChanges(before: readonly ComparedPart[], after: readonly ComparedPart[]): PartChange[] {
  const left = new Map(before.map((part) => [part.id, part]));
  const pairs = after.map((part): { part: ComparedPart; was: ComparedPart | null } => {
    const same = part.id === null ? undefined : left.get(part.id);
    // What was a note and is a file now is another part
    if (!same || isNote(same) !== isNote(part)) return { part, was: null };
    left.delete(part.id);
    return { part, was: same };
  });
  const pairWith = (fits: (was: ComparedPart, part: ComparedPart) => boolean) => {
    for (const pair of pairs) {
      if (pair.was) continue;
      const was = [...left.values()].find((candidate) => isNote(candidate) === isNote(pair.part) && fits(candidate, pair.part));
      if (!was) continue;
      left.delete(was.id);
      pair.was = was;
    }
  };
  pairWith((was, part) => isNote(part) && was.title === part.title && was.text === part.text);
  // The file it is before another one of its name
  pairWith((was, part) => !isNote(part) && nameOf(was) === nameOf(part) && was.text === part.text);
  pairWith((was, part) => !isNote(part) && nameOf(was) === nameOf(part));

  const changes = pairs.flatMap(({ part, was }): PartChange[] => {
    const of = isNote(part) ? 'note' : 'file';
    if (!was) return [{ kind: `${of}_added`, before: null, after: part }];
    // Without an id it was sent as it is, and a write stores nothing for it; a file uploaded again has its own id
    if ((part.id === null || was.id === part.id) && was.kind === part.kind && was.title === part.title && was.text === part.text) return [];
    if (isNote(part)) return was.id === part.id ? [{ kind: 'note_changed', before: was, after: part }] : [];
    return [{ kind: 'file_replaced', before: was, after: part }];
  });
  for (const part of left.values()) changes.push({ kind: isNote(part) ? 'note_removed' : 'file_removed', before: part, after: null });
  return changes;
}

const saysIndentation = ({ kind, title }: ContextPartContent) => kind !== 'text' && /\.ya?ml$/i.test(title.trim());

/** The sections of a change, old and new, that do not say what they said. */
export function* differingSections({ before, after }: PartChange): Steps<MatchableSection[]> {
  if (!before || !after) return yield* sectionsIn((before ?? after)!, null);
  if (before.text === after.text) return [];
  const known = new Map<string, number>();
  const indentation = saysIndentation(before) || saysIndentation(after);
  const was = yield* readLines(before.text, known, indentation);
  const now = yield* readLines(after.text, known, indentation);
  known.clear();
  const changed = yield* changedLines(was.ids, now.ids);
  const old = yield* sectionsIn(before, rangesOf(was, changed.before));
  return [...old, ...(yield* sectionsIn(after, rangesOf(now, changed.after)))];
}

/** The sections of a part that a range is in; all of them without `ranges`. */
function* sectionsIn(part: ComparedPart, ranges: readonly TextRange[] | null): Steps<MatchableSection[]> {
  const found: MatchableSection[] = [];
  if (ranges?.length === 0) return found;
  let start = 0;
  let at = 0;
  // The texts of the sections, one after the other, are the text of the part
  for (const { heading, text } of splitSections(part)) {
    const end = start + text.length;
    while (ranges && at < ranges.length && ranges[at][1] <= start) at++;
    if (!ranges || (at < ranges.length && ranges[at][0] < end)) found.push({ heading, text, kind: part.kind });
    start = end;
    yield;
  }
  return found;
}

type Obj = Record<string, unknown>;
const listOf = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter((v): v is Obj => typeof v === 'object' && v !== null) : []);
const named = (values: readonly Obj[]) => values.filter((v): v is Obj & { name: string } => typeof v.name === 'string' && v.name !== '');
const tableKey = ({ sourceKey, schema, table }: Pick<SectionTarget, 'sourceKey' | 'schema' | 'table'>) => JSON.stringify([sourceKey, schema, table]);

/** The datasets and metrics of a model as it is now, by the tables that sections name. */
export class TouchableModel {
  private readonly datasets: string[];
  private readonly metrics: (Obj & { name: string })[];
  private readonly byTable = new Map<string, string[]>();

  constructor(document: unknown, sources: readonly SourceRef[]) {
    const definition = definitionOf(document) as Obj | null | undefined;
    const datasets = named(listOf(definition?.datasets));
    this.datasets = datasets.map(({ name }) => name);
    this.metrics = named(listOf(definition?.metrics));
    for (const dataset of datasets) {
      const at = tableOfDataset(dataset, sources);
      if (at) this.byTable.set(tableKey(at), [...(this.byTable.get(tableKey(at)) ?? []), dataset.name]);
    }
  }

  /** Of the sections of a change. One that names only tables the model does not have touches nothing. */
  touchedBy(matches: readonly SectionMatch[]): Touched {
    if (matches.some(({ scope, notInRun }) => scope === 'general' && !notInRun)) {
      return this.everything();
    }
    return this.about(new Set(matches.flatMap(({ targets }) => targets.flatMap((target) => this.byTable.get(tableKey(target)) ?? []))));
  }

  /** Of all the changes together. */
  all(touched: readonly Touched[]): Touched {
    return touched.some(({ everything }) => everything) ? this.everything() : this.about(new Set(touched.flatMap(({ datasets }) => datasets)));
  }

  private everything(): Touched {
    return { everything: true, datasets: [...this.datasets], metrics: this.metrics.map(({ name }) => name) };
  }

  /** The metrics are those that a run on these datasets proposes again. */
  private about(datasets: ReadonlySet<string>): Touched {
    return {
      everything: false,
      datasets: this.datasets.filter((name) => datasets.has(name)),
      metrics: datasets.size === 0 ? [] : this.metrics.filter((metric) => metricTouches(metric, datasets)).map(({ name }) => name),
    };
  }
}
