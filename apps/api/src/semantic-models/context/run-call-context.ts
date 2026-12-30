/**
 * SCE.5 (#1339): the context of the calls of one run. `read_context` makes it
 * before the first of them; each prompt then asks for the context of its
 * tables. It counts what was sent for the run report: ids, codes and counts.
 */
import { RUN_STEPS, type RunStepKey } from '../runs/run-steps';
import type { CallContext, PromptContext } from './context-block';
import type { ContextContent, MatchedSection, MatchedSections, PhasePlans } from './context-content';
import { isSelected } from './context-content';
import type { SchemaNamesCode } from './schema-tables.service';
import { SectionIndex, callBudgetTokens, chooseSections, selectedPrefix, targetedBlock, wholeContext, type CallTable, type ChosenSections, type ContextMode, type ContextSection } from './context-selection';
import { estimateContextTokens } from './context-window';

/** `report.context` of a run. */
export interface RunContextReport {
  mode: ContextMode;
  estimatedTokens: number;
  /** The smallest known window of the phases that ran. */
  windowTokens: number | null;
  /** Typed parts. */
  notes: { parts: number };
  /** A file that was read in part counts as read. */
  files: { total: number; read: number; notRead: { partId: string; code: string }[] };
  /** Of the files; null when every call reads the whole context. */
  sections: { total: number; general: number; targeted: number } | null;
  /** Per step with selected calls, the targeted sections: sent to a call of the step, or held back from one and sent to none. */
  steps: { step: RunStepKey; calls: number; sent: number; heldBack: number }[];
  /**
   * Of the targeted sections, those about tables that are not in the run.
   * `namesCode`: why the other tables of its schemas are not all known; a
   * section about one of them was then sent as a general one.
   */
  notInRun: { sections: number; partIds: string[]; namesCode: SchemaNamesCode | null };
}

export interface RunCall {
  step: RunStepKey;
  /** The phase whose model answers. */
  phase: string;
  /** The tables the call is about; none for a call about no table. */
  tables: readonly CallTable[];
  /** Size of the prompt without its context (SCE.20); read only when sections are chosen. A call about no table has none to choose. */
  promptCharacters?: () => number;
}

interface StepCount {
  calls: number;
  sent: Set<string>;
  heldBack: Set<string>;
}

export class RunCallContext {
  private readonly whole: PromptContext;
  private readonly prefix: string;
  private readonly index: SectionIndex;
  private readonly steps = new Map<RunStepKey, StepCount>();
  private readonly phasesUsed = new Set<string>();

  constructor(
    private readonly content: ContextContent,
    private readonly plans: PhasePlans,
    /** Null when no phase selects. */
    private readonly sections: MatchedSections | null,
    private readonly runTables: readonly CallTable[],
  ) {
    this.whole = wholeContext(content.notes, content.documents);
    this.prefix = sections ? selectedPrefix(content.notes, sections.general, sections.textOf) : '';
    this.index = new SectionIndex(sections?.targeted ?? []);
  }

  /** What the prompt of a call starts with. The same call always gets the same text. */
  contextFor({ step, ...call }: RunCall): PromptContext {
    this.phasesUsed.add(call.phase);
    const chosen = this.choose(call);
    if (!chosen) return this.whole;
    return { ...chosen.context, onCall: () => this.called(step, chosen.sent, chosen.heldBack) };
  }

  /** The same text for a look at the size of a prompt that is not sent: it counts for nothing. */
  previewFor(call: Omit<RunCall, 'step'>): PromptContext {
    return this.choose(call)?.context ?? this.whole;
  }

  /** Null when the calls of the phase read the whole context. */
  private choose({ phase, tables, promptCharacters }: Omit<RunCall, 'step'>): (ChosenSections & { context: CallContext }) | null {
    const plan = this.plans[phase];
    if (!plan || !isSelected(plan) || !this.sections) return null;
    const chosen = chooseSections(this.index.about(tables), callBudgetTokens(plan, promptCharacters?.() ?? 0), this.prefix.length);
    const sections = [...chosen.sent, ...this.sections.general].map(({ id }) => id);
    return { ...chosen, context: { prefix: this.prefix, targeted: targetedBlock(chosen.sent, this.sections.textOf), sections } };
  }

  /** Every section a call can be given, with its text; none when every call reads the whole context. */
  *sectionTexts(): Generator<{ section: MatchedSection; text: string }> {
    if (!this.sections) return;
    const { general, targeted, textOf } = this.sections;
    for (const section of [...general, ...targeted]) yield { section, text: textOf(section) };
  }

  private called(step: RunStepKey, sent: readonly ContextSection[], heldBack: readonly ContextSection[]): void {
    const count = this.steps.get(step) ?? { calls: 0, sent: new Set<string>(), heldBack: new Set<string>() };
    count.calls++;
    for (const { id } of sent) count.sent.add(id);
    for (const { id } of heldBack) count.heldBack.add(id);
    this.steps.set(step, count);
  }

  /** What the run read, as it stands now. */
  report(): RunContextReport {
    const { content, sections } = this;
    const used = this.phasesUsed.size > 0 ? [...this.phasesUsed] : Object.keys(this.plans);
    const plans = used.flatMap((phase) => this.plans[phase] ?? []);
    const windows = plans.filter((plan) => plan.windowKnown).map((plan) => plan.window);
    const selected = !!sections && plans.some(isSelected);
    return {
      mode: selected ? 'selected' : 'whole',
      estimatedTokens: estimateContextTokens(content.characters),
      windowTokens: windows.length > 0 ? Math.min(...windows) : null,
      notes: { parts: content.noteParts },
      files: { total: content.documents.length + content.notRead.length, read: content.documents.length, notRead: content.notRead },
      sections: selected
        ? {
            total: sections.general.length + sections.targeted.length + sections.notInRun.length,
            general: sections.general.length,
            targeted: sections.targeted.length + sections.notInRun.length,
          }
        : null,
      steps: selected
        ? RUN_STEPS.definitions.flatMap(({ key: step }) => {
            const count = this.steps.get(step);
            if (!count) return [];
            const { calls, sent, heldBack } = count;
            return [{ step, calls, sent: sent.size, heldBack: [...heldBack].filter((id) => !sent.has(id)).length }];
          })
        : [],
      notInRun: selected ? this.notInRun(sections) : { sections: 0, partIds: [], namesCode: null },
    };
  }

  /** A regeneration knows the other tables of its model, and a join can bring one of them into a call. */
  private notInRun({ targeted, notInRun, namesCode }: MatchedSections): RunContextReport['notInRun'] {
    const about = new Set(this.index.about(this.runTables).map(({ id }) => id));
    for (const { sent, heldBack } of this.steps.values()) for (const id of [...sent, ...heldBack]) about.add(id);
    const others = [...targeted.filter(({ id }) => !about.has(id)), ...notInRun];
    return { sections: others.length, partIds: [...new Set(others.map(({ partId }) => partId))], namesCode };
  }
}

/** The context of a call of a run; without `read_context` (a test, a replay of one node) the text of the run. */
export const contextOfCall = (state: { context?: RunCallContext | null; instructions?: string | null }, call: RunCall): PromptContext =>
  state.context ? state.context.contextFor(call) : (state.instructions ?? null);

/**
 * The prompt of a call with its context first. `build` is asked for the prompt
 * without a context too, so that the two together fit the window.
 */
export function promptOfCall(
  state: Parameters<typeof contextOfCall>[0],
  call: Omit<RunCall, 'promptCharacters'>,
  build: (context: PromptContext) => string,
): { prompt: string; context: PromptContext } {
  const context = contextOfCall(state, { ...call, promptCharacters: () => build(null).length });
  return { prompt: build(context), context };
}
