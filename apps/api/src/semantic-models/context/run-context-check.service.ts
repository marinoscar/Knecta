import { Injectable, Logger, Optional } from '@nestjs/common';
import { requestBudgetSignal } from '../../common/request-budget';
import { LlmService } from '../../llm/llm.service';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { phasesOn, type RunShape } from '../agent/context-check';
import { assertPlansFit, contextContent, matchedSections, phasePlans, type ContextSource } from './context-content';
import { estimateContextTokens } from './context-window';
import type { TableReference } from '../sources/run-selection';
import { readPhaseWindows, type PhaseWindows } from './phase-windows';
import { NAMES_WAIT_IN_REQUEST_MS, SchemaTablesService } from './schema-tables.service';
import type { SectionVocabulary } from './sections/match-sections';

export interface RunToStart {
  context: readonly ContextSource[];
  /** Typed for this run only, beside the saved context. */
  own?: string | null;
  vocabulary: () => SectionVocabulary;
  /** Where the tables of the vocabulary are. */
  places: () => TableReference[];
  shape: RunShape;
}

/**
 * SCE.5 (#1339): refuses a run whose notes and general sections do not fit a
 * call (422 `CONTEXT_EXCEEDS_MODEL_WINDOW`) before a row of it exists. The run
 * decides the same again in `read_context`. Nothing is refused while the
 * window of a model is not known, and for the files nothing while the other
 * tables of the schemas are not: the run decides then.
 */
@Injectable()
export class RunContextCheckService {
  private readonly logger = new Logger(RunContextCheckService.name);

  constructor(
    private readonly llmService: LlmService,
    private readonly systemSettingsService: SystemSettingsService,
    @Optional() private readonly schemaTables?: SchemaTablesService,
  ) {}

  async assertFits({ context, own, vocabulary, places, shape }: RunToStart): Promise<void> {
    const content = contextContent(context, own);
    if (content.characters === 0) return;
    const settings = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel);
    const phases = phasesOn(
      { metricsMaxPerModel: settings.metrics.maxPerModel, verifierEnabled: settings.verifier.enabled, domainsEnabled: settings.domains.enabled },
      shape,
    );
    let windows: PhaseWindows;
    try {
      windows = await readPhaseWindows(this.llmService, this.systemSettingsService, undefined, phases);
    } catch (error) {
      // Without a provider the run says so itself
      this.logger.debug(`No model to check a context against (${(error as Error)?.name ?? 'Error'})`);
      return;
    }
    const plans = phasePlans(content.characters, phases, windows, settings.context);
    const tokens = estimateContextTokens(content.characters);
    if (!Object.values(plans).some((plan) => plan?.windowKnown && tokens > plan.budgetTokens)) return;
    // The notes go to every call, whatever the files are about
    assertPlansFit(plans, content.notes, []);
    if (content.documents.length === 0) return;
    const signal = requestBudgetSignal();
    const others = await this.schemaTables?.othersThan(places(), { waitMs: NAMES_WAIT_IN_REQUEST_MS, signal });
    if (others?.code) return;
    const { general } = await matchedSections(content.documents, vocabulary(), { others, signal });
    assertPlansFit(plans, content.notes, general);
  }
}
