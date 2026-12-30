/**
 * SCE.5 (#1339): a context in memory, taken apart for the calls that read it:
 * what a person typed, the documents, and the documents' sections once a call
 * needs them. A run uses it, and so can a draft that has no model yet. The
 * texts are never logged or audited.
 */
import type { ContextPlan, ContextSection, ContextShares, TextOf } from './context-selection';
import { assertGeneralFits, contextPlan } from './context-selection';
import { isBlank, joinContextParts, type ContextPartContent, type ContextPartKind } from './context-parts';
import { estimateContextTokens, type PhaseWindow } from './context-window';
import type { OtherTables, SchemaNamesCode } from './schema-tables.service';
import { pacer } from '../../common/utils/yield-to-event-loop';
import { sectionMatcher, type SectionVocabulary } from './sections/match-sections';
import { sectionHash, sectionIdOf, splitSections } from './sections/split-sections';

/** A part as it is read from a run, a model or a draft. */
export interface ContextSource extends ContextPartContent {
  id: string;
  /** Of a PDF Knecta read. */
  pageStarts?: readonly number[] | null;
  /** Why a file was not read. */
  readCode?: string | null;
}

export interface ContextContent {
  /** What the person typed, as one text. */
  notes: string;
  /** How many typed parts there are. */
  noteParts: number;
  /** The files that have a text, in order. */
  documents: ContextSource[];
  /** The files without one. */
  notRead: { partId: string; code: string }[];
  /** Characters of the whole context as one text: what its size is measured by. */
  characters: number;
}

/** `own`: what was typed for this one use, after the notes that are saved. */
export function contextContent(sources: readonly ContextSource[], own?: string | null): ContextContent {
  const typed = [...sources.filter((s) => s.kind === 'text').map((s) => s.text), own?.trim() ?? ''].filter((text) => !isBlank(text));
  const files = sources.filter((s) => s.kind !== 'text');
  const documents = files.filter((s) => !isBlank(s.text));
  const notes = typed.join('\n\n');
  const texts = [notes, joinContextParts(documents) ?? ''].filter((text) => text !== '');
  return {
    notes,
    noteParts: typed.length,
    documents,
    notRead: files.filter((s) => isBlank(s.text)).map(({ id, readCode }) => ({ partId: id, code: readCode ?? 'NO_TEXT' })),
    characters: texts.reduce((sum, text) => sum + text.length, 0) + Math.max(0, texts.length - 1) * 2,
  };
}

/** A section with what the provenance of an element says of it. */
export interface MatchedSection extends ContextSection {
  kind: ContextPartKind;
  /** Of a PDF. */
  pageFrom: number | null;
  pageTo: number | null;
}

/** The sections of a context with the tables each is about; the text of one by `textOf`. */
export interface MatchedSections {
  general: MatchedSection[];
  targeted: MatchedSection[];
  /** Those that name only tables of the schemas of the run that are not in it: no call gets one. */
  notInRun: MatchedSection[];
  /** Why the names of those tables are not all known: a section about another one is then in `general`. */
  namesCode: SchemaNamesCode | null;
  textOf: TextOf;
}

/** Splits and matches documents; other requests run in between. `others`: the tables of the same schemas that are not in the vocabulary. */
export async function matchedSections(
  documents: readonly ContextSource[],
  vocabulary: SectionVocabulary,
  { others, signal }: { others?: OtherTables; signal?: AbortSignal } = {},
): Promise<MatchedSections> {
  const match = sectionMatcher([...vocabulary, ...(others?.tables ?? [])]);
  const texts = new Map<string, string>();
  const general: MatchedSection[] = [];
  const targeted: MatchedSection[] = [];
  const notInRun: MatchedSection[] = [];
  const pause = pacer();
  for (const [part, { id: partId, kind, title, text, pageStarts }] of documents.entries()) {
    let position = 0;
    for (const section of splitSections({ kind, title, text, pageStarts: pageStarts ?? null })) {
      const id = sectionIdOf(partId, position, sectionHash(section.text));
      const { notInRun: elsewhere, ...matched } = match(section);
      texts.set(id, section.text);
      (elsewhere ? notInRun : matched.scope === 'general' ? general : targeted).push({
        id,
        partId,
        kind,
        title,
        order: [part, position++],
        heading: section.heading,
        pageFrom: section.pageFrom,
        pageTo: section.pageTo,
        chars: section.text.length,
        ...matched,
      });
      await pause();
      signal?.throwIfAborted();
    }
  }
  return { general, targeted, notInRun, namesCode: others?.code ?? null, textOf: ({ id }) => texts.get(id) ?? '' };
}

export type PhasePlans = Partial<Record<string, ContextPlan>>;

/** How each phase reads a context of this size, by the window of its model. */
export function phasePlans(characters: number, phases: readonly string[], windows: Partial<Record<string, PhaseWindow>>, shares: ContextShares): PhasePlans {
  const tokens = estimateContextTokens(characters);
  return Object.fromEntries(phases.map((phase) => [phase, contextPlan(tokens, windows[phase]?.windowTokens, shares, windows[phase]?.outputTokens)]));
}

/** 422 for the first phase whose calls cannot take the notes and the general sections. */
export function assertPlansFit(plans: PhasePlans, notes: string, general: readonly ContextSection[]): void {
  for (const plan of Object.values(plans)) if (plan) assertGeneralFits(plan, notes.length, general);
}

export const isSelected = (plan: ContextPlan | undefined): boolean => plan?.mode === 'selected';
