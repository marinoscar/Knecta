/**
 * What of the generation context a model call of a run was given (#1348): the
 * parts, or their sections (#1339), by id, with the tables they name. The provenance
 * of an element is made from this, never from what a model says it used. Ids
 * and names only: a text is read once, to find the names in it. Pure.
 */
import type { OSIDataset } from '../agent/osi/types';
import { evidenceTableOf } from '../evidence/run-tables';
import { isQueryDataset } from '../sources/dataset-source';
import { QUERY_TABLE_SCHEMA, type RunSource, type RunTable } from '../sources/run-sources';
import type { PromptContext } from './context-block';
import type { MatchedSection } from './context-content';
import type { ContextPartKind } from './context-parts';
import type { RunContextPart } from './run-context.service';
import { pacer } from '../../common/utils/yield-to-event-loop';
import { sectionMatcher, type MatchableSection, type SectionTarget } from './sections/match-sections';
import { selectionVocabulary, type SelectedTable } from './sections/section-vocabulary';

/** A part of the context, or one section of it. */
export interface GivenSection {
  kind: 'note' | 'document' | 'sql_file';
  /** Absent for a text that is no part of the model's context (`RunContextPart.unsaved`). */
  partId?: string;
  /** Absent for a whole part. */
  sectionId?: string;
  /** Of a PDF. */
  pageFrom?: number;
  pageTo?: number;
  /** The tables and columns its text names. */
  targets: Omit<SectionTarget, 'matches'>[];
}

/** A table a call is about; a query dataset as a run names it, in the schema `(query)`. */
export type CallTable = Pick<RunTable, 'sourceKey' | 'schema' | 'table'> & { database?: string | null };

export type ProvenanceStep = 'describe_datasets' | 'generate_relationships' | 'cross_source_relationships' | 'propose_metrics';

/** One model call and what of the context it was given. */
export interface GivenCall {
  step: ProvenanceStep;
  tables: CallTable[];
  sections: readonly GivenSection[];
}

const KINDS: Readonly<Record<ContextPartKind, GivenSection['kind']>> = { text: 'note', file: 'document', sql: 'sql_file' };

/**
 * The parts of the context of a run, and the sections its calls choose from
 * when they do not read it whole, each with what it names of `tables`. The
 * columns are known only now that the tables are profiled, so what a section
 * names is looked up again. Other work runs in between.
 */
export async function givenSections(
  parts: readonly RunContextPart[],
  tables: readonly SelectedTable[],
  sections: Iterable<{ section: MatchedSection; text: string }> = [],
): Promise<GivenSection[]> {
  if (parts.length === 0) return [];
  // A text that names every table is still about each of them
  const match = sectionMatcher(selectionVocabulary(tables), { generalShare: 1 });
  const targetsOf = (section: MatchableSection) => match(section).targets.map(({ matches: _matches, ...target }) => target);
  const pause = pacer();
  const given: GivenSection[] = [];
  for (const { id, kind, title, text, unsaved } of parts) {
    given.push({ kind: KINDS[kind], ...(unsaved ? {} : { partId: id }), targets: targetsOf({ heading: title, text }) });
    await pause();
  }
  for (const { section, text } of sections) {
    const { id, partId, kind, heading, pageFrom, pageTo } = section;
    given.push({
      kind: KINDS[kind],
      partId,
      sectionId: id,
      ...(pageFrom === null ? {} : { pageFrom }),
      ...(pageTo === null ? {} : { pageTo }),
      targets: targetsOf({ heading, text }),
    });
    await pause();
  }
  return given;
}

/**
 * What a call was given of the context, told from the very context its prompt
 * starts with: every part, or the notes and the sections that were chosen for
 * it. The one place that knows it.
 */
export function sectionsOfCall({ contextGiven = [] }: { contextGiven?: GivenSection[] }, context: PromptContext): readonly GivenSection[] {
  const chosen = typeof context === 'object' ? context?.sections : undefined;
  if (!chosen) return contextGiven.filter((s) => s.sectionId === undefined);
  const known = new Map(contextGiven.map((s) => [s.sectionId, s]));
  return [...contextGiven.filter((s) => s.kind === 'note' && s.sectionId === undefined), ...chosen.flatMap((id) => known.get(id) ?? [])];
}

/** The record of a call, for the state of the run. `context`: what its prompt starts with. */
export const givenCall = (state: { contextGiven?: GivenSection[] }, step: ProvenanceStep, tables: CallTable[], context: PromptContext): GivenCall => ({
  step,
  tables,
  sections: sectionsOfCall(state, context),
});

/** The table of a dataset as a call names it; null when its source cannot be told. */
export function callTableOf(dataset: OSIDataset, sources: readonly RunSource[]): CallTable | null {
  if (isQueryDataset(dataset)) return { sourceKey: '', schema: QUERY_TABLE_SCHEMA, table: dataset.name };
  const table = evidenceTableOf(dataset, sources);
  return table && { sourceKey: table.sourceKey, database: table.database, schema: table.schema, table: table.name };
}

export const callTablesOf = (datasets: readonly OSIDataset[], sources: readonly RunSource[]): CallTable[] => datasets.flatMap((d) => callTableOf(d, sources) ?? []);

/** Whether two names mean one table. A source or a database that is not known matches any, and a query dataset is known by its name. */
export const isSameTable = (a: { sourceKey: string | null; database?: string | null; schema: string; table: string }, b: CallTable): boolean =>
  a.schema.toLowerCase() === b.schema.toLowerCase() &&
  a.table.toLowerCase() === b.table.toLowerCase() &&
  (!a.database || !b.database || a.database === b.database) &&
  (!a.sourceKey || !b.sourceKey || a.schema === QUERY_TABLE_SCHEMA || a.sourceKey === b.sourceKey);
