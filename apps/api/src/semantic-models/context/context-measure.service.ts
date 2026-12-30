import { Injectable, Logger } from '@nestjs/common';
import { LlmService, type SemanticModelPhaseKey } from '../../llm/llm.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RunShape, phasesOn } from '../agent/context-check';
import type { MeasureContextBody } from '../dto/generation-context.dto';
import { joinContextParts, textAsParts } from './context-parts';
import { isSelected, phasePlans } from './context-content';
import type { ContextMode } from './context-selection';
import { readPhaseWindows, type PhaseWindows } from './phase-windows';
import { ESTIMATE_METHOD, estimateContextTokens } from './context-window';

export interface ContextMeasure {
  characters: number;
  /** An estimate: Knecta ships no tokenizer. */
  tokensEstimate: number;
  estimateMethod: typeof ESTIMATE_METHOD;
  /** Smallest known window among the models that read the context; null when none is known. */
  modelWindowTokens: number | null;
  /** Part of that window the context takes (over 1 when it does not fit). */
  share: number | null;
  /** Null when it cannot be said: a model whose window is not known. */
  fitsOneCall: boolean | null;
  /** Whole to every call, or a part per call as soon as one phase reads it so; null while no window is known. */
  mode: ContextMode | null;
  limits: ContextLimits;
  perRunCalls: number | null;
  /** In selected mode the most the calls can read of the context. */
  perRunTokensEstimate: number | null;
}

/** What holds for the phase whose model has the smallest window. */
export interface ContextLimits {
  windowTokens: number;
  /** False: the window is the one assumed for a model whose window is not known. */
  windowKnown: boolean;
  /** The largest context that goes whole to every call. */
  wholeTokens: number;
  /** The most one call gets of a larger context. */
  callTokens: number;
}

/** SMC.7 (#642): sizes a context. Reads settings only; stores, sends and logs nothing of it. */
@Injectable()
export class ContextMeasureService {
  private readonly logger = new Logger(ContextMeasureService.name);

  constructor(
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
  ) {}

  async measure(body: MeasureContextBody): Promise<ContextMeasure> {
    const characters = joinContextParts(body.parts ?? textAsParts(body.text))?.length ?? 0;
    const tokensEstimate = estimateContextTokens(characters);

    const settings = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel);
    const { tables, columns } = body;
    const phases = phasesOn(
      { metricsMaxPerModel: settings.metrics.maxPerModel, verifierEnabled: settings.verifier.enabled, domainsEnabled: settings.domains.enabled },
      { tables: tables ?? Number.MAX_SAFE_INTEGER, includeMetrics: true, isRegeneration: false } satisfies RunShape,
    );

    const byPhase = await this.windows(body.provider, phases);
    const windows = phases.map((phase) => byPhase[phase]?.windowTokens ?? null);
    const known = windows.filter((w): w is number => w !== null);
    const window = known.length > 0 ? Math.min(...known) : null;
    const plans = phasePlans(characters, phases, byPhase, settings.context);
    const planOf = (phase: SemanticModelPhaseKey) => plans[phase]!;
    const smallest = phases.map(planOf).reduce((a, b) => (b.window < a.window ? b : a));
    const fits = window === null ? null : tokensEstimate <= window;

    let perRunCalls: number | null = null;
    let perRunTokensEstimate: number | null = null;
    if (tables !== undefined && columns !== undefined) {
      // The columns per table are not sent: as many for each table
      const describeCalls = tables * Math.max(1, Math.ceil(columns / Math.max(1, tables) / settings.describe.columnsPerCall));
      perRunCalls = tables === 0 ? 0 : describeCalls + phases.length - 1;
      const perCall = (phase: SemanticModelPhaseKey) => (isSelected(planOf(phase)) ? Math.min(tokensEstimate, planOf(phase).budgetTokens) : tokensEstimate);
      perRunTokensEstimate =
        tables === 0 ? 0 : phases.reduce((sum, phase) => sum + (phase === 'describe' ? describeCalls : 1) * perCall(phase), 0);
    }
    return {
      characters,
      tokensEstimate,
      estimateMethod: ESTIMATE_METHOD,
      modelWindowTokens: window,
      share: window === null ? null : Math.round((tokensEstimate / window) * 10_000) / 10_000,
      fitsOneCall: fits && known.length < windows.length ? null : fits,
      mode: window === null ? null : Object.values(plans).some(isSelected) ? 'selected' : 'whole',
      limits: {
        windowTokens: smallest.window,
        windowKnown: smallest.windowKnown,
        wholeTokens: smallest.wholeTokens,
        callTokens: smallest.budgetTokens,
      },
      perRunCalls,
      perRunTokensEstimate,
    };
  }

  /** The window of the model of each phase; none without a configured provider. */
  private async windows(requested: string | undefined, phases: readonly SemanticModelPhaseKey[]): Promise<PhaseWindows> {
    try {
      return await readPhaseWindows(this.llmService, this.systemSettingsService, requested, phases);
    } catch (error) {
      this.logger.debug(`No model to measure a context against (${(error as Error)?.name ?? 'Error'})`);
      return {};
    }
  }
}
