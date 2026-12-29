import { Injectable, Logger } from '@nestjs/common';
import { LlmService } from '../../llm/llm.service';
import { contextWindowOf } from '../../llm/registered-model-facts';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RunShape, phasesOn } from '../agent/context-check';
import { resolveSemanticModelAgentConfig } from '../domains/domains-llm';
import type { MeasureContextBody } from '../dto/generation-context.dto';
import { joinContextParts, textAsParts } from './context-parts';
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
  perRunCalls: number | null;
  perRunTokensEstimate: number | null;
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

    const windows = await this.windows(body.provider, phases);
    const known = windows.filter((w): w is number => w !== null);
    const window = known.length > 0 ? Math.min(...known) : null;
    const fits = window === null ? null : tokensEstimate <= window;

    let perRunCalls: number | null = null;
    if (tables !== undefined && columns !== undefined) {
      // The columns per table are not sent: as many for each table
      const describeCalls = tables * Math.max(1, Math.ceil(columns / Math.max(1, tables) / settings.describe.columnsPerCall));
      perRunCalls = tables === 0 ? 0 : describeCalls + phases.length - 1;
    }
    return {
      characters,
      tokensEstimate,
      estimateMethod: ESTIMATE_METHOD,
      modelWindowTokens: window,
      share: window === null ? null : Math.round((tokensEstimate / window) * 10_000) / 10_000,
      fitsOneCall: fits && known.length < windows.length ? null : fits,
      perRunCalls,
      perRunTokensEstimate: perRunCalls === null ? null : perRunCalls * tokensEstimate,
    };
  }

  /** The window of the model of each phase; null for one that is not known, or without a configured provider. */
  private async windows(requested: string | undefined, phases: ReturnType<typeof phasesOn>): Promise<Array<number | null>> {
    try {
      const { provider, agentConfig, facts } = await resolveSemanticModelAgentConfig(this.llmService, this.systemSettingsService, requested);
      return await Promise.all(
        phases.map(async (phase) => {
          const { info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, phase);
          return contextWindowOf(provider, info?.model, facts);
        }),
      );
    } catch (error) {
      this.logger.debug(`No model to measure a context against (${(error as Error)?.name ?? 'Error'})`);
      return [];
    }
  }
}
