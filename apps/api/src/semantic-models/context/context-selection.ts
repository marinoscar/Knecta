/**
 * SCE.5 (#1339): how much of the context goes to a call, decided in code from
 * sizes and settings, so the same input always gives the same prompt
 * (docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md, sections 3.6 and 3.7).
 *
 * A small context goes whole to every call. A large one is selected per call:
 * the notes and the general sections, which are never cut, then the sections
 * about the tables of the call by rank, until the share of the context in a
 * call is used up, or the room the prompt of the call leaves in the window
 * (SCE.20, #1418). A section goes whole or not at all. Pure.
 */
import { DOCUMENTS_HEADING, TARGETED_HEADING, documentText, documentsBlock, fileLine, notesBlock, prefixLength, type PromptContext } from './context-block';
import { ContextExceedsModelWindowError, estimateContextTokens, type PhaseWindow } from './context-window';
import type { SectionMatch } from './sections/match-sections';

/** `semanticModel.context`: parts of the window of a model. */
export interface ContextShares {
  wholeShare: number;
  callShare: number;
}

/** Assumed when the window of a model is not known, for the choice between whole and selected only. */
export const ASSUMED_WINDOW_TOKENS = 120_000;

export type ContextMode = 'whole' | 'selected';

export interface ContextPlan {
  mode: ContextMode;
  /** Of the model of the phase, or the assumed one. */
  window: number;
  windowKnown: boolean;
  /** The largest context that goes whole to every call. */
  wholeTokens: number;
  /** The most a call gives to the context in selected mode. */
  budgetTokens: number;
  /** What the window keeps for the answer. */
  outputTokens?: number;
}

/** How the calls of a phase read a context of `contextTokens`. The one place that decides it. */
export function contextPlan(contextTokens: number, windowTokens: number | null | undefined, shares: ContextShares, outputTokens?: number): ContextPlan {
  const window = windowTokens || ASSUMED_WINDOW_TOKENS;
  const wholeTokens = Math.round(window * shares.wholeShare);
  return {
    mode: contextTokens <= wholeTokens ? 'whole' : 'selected',
    window,
    windowKnown: !!windowTokens,
    wholeTokens,
    budgetTokens: Math.round(window * shares.callShare),
    outputTokens,
  };
}

/** What a known window leaves beside the answer and `used` tokens of the call; below 0 when they are over it. */
const roomTokens = (window: number, outputTokens: number | undefined, used: number): number => window - (outputTokens ?? 0) - used;

/**
 * The most a call with a prompt of `promptCharacters` (without its context)
 * gives to the context: its share of the window, or less when the prompt and
 * the answer leave less. With an unknown window the share of the assumed one.
 */
export function callBudgetTokens(plan: ContextPlan, promptCharacters: number): number {
  if (!plan.windowKnown) return plan.budgetTokens;
  return Math.min(plan.budgetTokens, roomTokens(plan.window, plan.outputTokens, estimateContextTokens(promptCharacters)));
}

/**
 * The largest prompt, without its context, that is sent as one before a step
 * splits it: `limit`, or less when what every call carries of the context (the
 * notes and general sections, or all of a small one) leaves less of the window.
 */
export function promptBudgetTokens(limit: number, window: PhaseWindow | undefined, context: PromptContext): number {
  const carried = prefixLength(context);
  if (carried === 0 || !window?.windowTokens) return limit;
  return Math.max(0, Math.min(limit, roomTokens(window.windowTokens, window.outputTokens, estimateContextTokens(carried))));
}

/** A section of a file as the choice needs it: its text is read only when it is used. */
export interface ContextSection extends SectionMatch {
  id: string;
  partId: string;
  /** The name of the file. */
  title: string;
  /** Order of the file in the context, and of the section in the file. */
  order: readonly [part: number, section: number];
  heading: string | null;
  chars: number;
}

export type TextOf = (section: ContextSection) => string;

/** A table a call is about; `RunTable` and `VocabularyTable` fit. */
export interface CallTable {
  sourceKey?: string | null;
  schema: string;
  table: string;
}

/** Whether what goes to every call is within what a call gives to the context. */
export function generalFits(plan: ContextPlan, notesCharacters: number, general: readonly ContextSection[]): boolean {
  if (plan.mode === 'whole' || !plan.windowKnown) return true;
  return estimateContextTokens(general.reduce((sum, section) => sum + section.chars, notesCharacters)) <= plan.budgetTokens;
}

/**
 * 422 when what goes to every call is over what a call gives to the context.
 * With an unknown window nothing is refused: the assumed one only says how
 * much of the rest is sent.
 */
export function assertGeneralFits(plan: ContextPlan, notesCharacters: number, general: readonly ContextSection[]): void {
  if (generalFits(plan, notesCharacters, general)) return;
  const files = general.reduce((sum, section) => sum + section.chars, 0);
  const generalTokens = estimateContextTokens(notesCharacters + files);
  throw new ContextExceedsModelWindowError(
    { generalTokens, budgetTokens: plan.budgetTokens, window: plan.window },
    notesCharacters >= files ? 'notes' : 'files',
  );
}

/** Two sections that follow each other in their file: their texts join as they were. */
const follows = (previous: ContextSection | undefined, section: ContextSection) =>
  previous?.partId === section.partId && previous.order[1] + 1 === section.order[1];

/** The section a piece of a file belongs to, shown when the piece does not start at the top of the file. */
const placeOf = (section: ContextSection) => (section.order[1] > 0 ? section.heading : null);

const SEPARATOR = '\n\n';

/** Sections in the order given, each run of one file under its file line. */
function sectionsText(sections: readonly ContextSection[], textOf: TextOf): string {
  const runs: { first: ContextSection; texts: string[] }[] = [];
  sections.forEach((section, i) => {
    if (follows(sections[i - 1], section)) runs[runs.length - 1].texts.push(textOf(section));
    else runs.push({ first: section, texts: [textOf(section)] });
  });
  return runs.map(({ first, texts }) => documentText(first.title, texts.join(''), placeOf(first))).join(SEPARATOR);
}

/** The notes, then the general sections in document order. */
export function selectedPrefix(notes: string, general: readonly ContextSection[], textOf: TextOf): string {
  return notesBlock(notes) + documentsBlock(sectionsText(general, textOf), DOCUMENTS_HEADING);
}

export const targetedBlock = (sections: readonly ContextSection[], textOf: TextOf): string =>
  documentsBlock(sectionsText(sections, textOf), TARGETED_HEADING);

/** The whole context: the notes alone, exactly as they were typed, or with the documents under their own heading. */
export function wholeContext(notes: string, documents: readonly { title: string; text: string }[]): PromptContext {
  if (documents.length === 0) return notes || null;
  const text = documents.map((d) => documentText(d.title, d.text)).join(SEPARATOR);
  return { prefix: notesBlock(notes) + documentsBlock(text, DOCUMENTS_HEADING), targeted: '' };
}

const tableKey = (at: Pick<CallTable, 'schema' | 'table'>) => JSON.stringify([at.schema.toLowerCase(), at.table.toLowerCase()]);

/** Which targeted sections are about which tables, for many calls. */
export class SectionIndex {
  private readonly byTable = new Map<string, { section: ContextSection; sourceKey: string | null; matches: number }[]>();

  constructor(targeted: readonly ContextSection[]) {
    for (const section of targeted) {
      for (const target of section.targets) {
        const key = tableKey(target);
        const entries = this.byTable.get(key) ?? [];
        entries.push({ section, sourceKey: target.sourceKey, matches: target.matches });
        this.byTable.set(key, entries);
      }
    }
  }

  /**
   * The sections about any of the tables, most matches first, and in document
   * order when equal. A source that is not known matches any.
   */
  about(tables: readonly CallTable[]): ContextSection[] {
    const sources = new Map<string, Set<string | null>>();
    for (const table of tables) {
      const key = tableKey(table);
      sources.set(key, (sources.get(key) ?? new Set<string | null>()).add(table.sourceKey ?? null));
    }
    const matches = new Map<ContextSection, number>();
    for (const [key, asked] of sources) {
      for (const entry of this.byTable.get(key) ?? []) {
        if (entry.sourceKey !== null && !asked.has(null) && !asked.has(entry.sourceKey)) continue;
        matches.set(entry.section, (matches.get(entry.section) ?? 0) + entry.matches);
      }
    }
    return [...matches]
      .sort(([a, m], [b, n]) => n - m || a.order[0] - b.order[0] || a.order[1] - b.order[1])
      .map(([section]) => section);
  }
}

export interface ChosenSections {
  sent: ContextSection[];
  heldBack: ContextSection[];
}

/**
 * By rank, each section that still fits; a smaller one can fit after a larger
 * one did not. What counts is what the prompt gets, file lines included.
 */
export function chooseSections(ranked: readonly ContextSection[], budgetTokens: number, prefixCharacters: number): ChosenSections {
  let room = budgetTokens * 4 - prefixCharacters - (documentsBlock('x', TARGETED_HEADING).length - 1);
  const chosen: ChosenSections = { sent: [], heldBack: [] };
  for (const section of ranked) {
    const previous = chosen.sent[chosen.sent.length - 1];
    const line = follows(previous, section) ? 0 : fileLine(section.title, placeOf(section)).length + 1 + (previous ? SEPARATOR.length : 0);
    if (section.chars + line > room) {
      chosen.heldBack.push(section);
      continue;
    }
    chosen.sent.push(section);
    room -= section.chars + line;
  }
  return chosen;
}
