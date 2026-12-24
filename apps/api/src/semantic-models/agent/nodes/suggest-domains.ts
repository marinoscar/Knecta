/**
 * `suggest_domains` (SMQ.19, #482): a business domain for every dataset,
 * after the relationships are proven. Step 1 reads the database schemas in
 * code; step 2 is one structured-output call (phase `domains`) that may keep,
 * rename, split or merge the schema domains, or leave a dataset unassigned
 * (`domains/suggest-domains.ts`). A failed call falls back to the schema
 * domains and is recorded on the run report.
 *
 * Skipped (recorded) when `semanticModel.domains.enabled` is off or the model
 * has fewer than two datasets.
 *
 * In a regeneration (SMQ.16) only the datasets in scope that have no domain
 * yet are placed, into the domains the model already has where they fit. A
 * domain or an assignment the model already holds is never changed by a run.
 *
 * Logs hold counts and reason codes only: never a description or a reason.
 */
import { Logger } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { fallbackModelName } from '../../sources/run-sources';
import { AgentStateType } from '../state';
import { SemanticModelsService } from '../../semantic-models.service';
import type { RunDomainsReport } from '../report/run-report';
import { domainDatasets, domainRelationshipPairs, readDomains } from '../../domains/domain-document';
import type { DomainAssignments, DomainEntry } from '../../domains/domain-document';
import { suggestDomains } from '../../domains/suggest-domains';
import type { PhaseWindow } from '../../context/context-window';

const logger = new Logger('SuggestDomains');

export interface SuggestDomainsSettings {
  /** `semanticModel.domains.enabled` */
  enabled: boolean;
  /** `semanticModel.domains.max` */
  max: number;
  /** The model of the `domains` phase and its context window. */
  window?: PhaseWindow;
}

/** What `suggest_domains` leaves in the state for `assemble_model` and the run report. */
export interface DomainProposal {
  /** New domains (status `suggested`). */
  domains: DomainEntry[];
  /** Domain per dataset this run placed. */
  assignments: DomainAssignments;
  report: RunDomainsReport;
}

export const DOMAINS_SKIPPED = {
  disabled: 'domains_disabled',
  tooFewDatasets: 'fewer_than_two_datasets',
  /** Regeneration: every dataset in scope already has a domain. */
  nothingToAssign: 'nothing_to_assign',
  /** Regeneration: the model has no domains yet; `POST /domains/suggest` suggests them for the whole model. */
  modelHasNoDomains: 'model_has_no_domains',
} as const;

function skipped(reason: string): DomainProposal {
  return {
    domains: [],
    assignments: {},
    report: { answer: 'skipped', suggested: 0, fromSchema: 0, fromAi: 0, unassignedDatasets: 0, droppedNames: 0, skippedReason: reason },
  };
}

export function createSuggestDomainsNode(
  llm: BaseChatModel,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  settings: SuggestDomainsSettings,
) {
  return async (state: AgentStateType) => {
    const skip = (reason: string) => {
      logger.log(`Run ${runId}: domains skipped (${reason})`);
      return { domainProposal: skipped(reason) };
    };
    if (!settings.enabled) return skip(DOMAINS_SKIPPED.disabled);

    const runDocument = { semantic_model: [{ datasets: state.datasets, relationships: state.relationships ?? [] }] };
    let datasets = domainDatasets(runDocument);
    let allDatasets: typeof datasets | undefined;
    let existingDomains: Array<{ name: string; description?: string; datasets: string[] }> | undefined;

    const ctx = state.regeneration;
    if (ctx) {
      const base = readDomains(ctx.base);
      datasets = datasets.filter((d) => !base.assignments[d.name]?.domain);
      if (datasets.length === 0) return skip(DOMAINS_SKIPPED.nothingToAssign);
      if (base.domains.length === 0) return skip(DOMAINS_SKIPPED.modelHasNoDomains);
      const placing = new Set(datasets.map((d) => d.name));
      allDatasets = [...domainDatasets(ctx.base).filter((d) => !placing.has(d.name)), ...datasets];
      existingDomains = base.domains.map((d) => ({
        name: d.name,
        description: d.description,
        datasets: Object.entries(base.assignments)
          .filter(([, a]) => a.domain === d.name)
          .map(([name]) => name),
      }));
    } else if (datasets.length < 2) {
      return skip(DOMAINS_SKIPPED.tooFewDatasets);
    }

    const result = await suggestDomains({
      llm,
      modelName: state.modelName || fallbackModelName(state.sources),
      datasets,
      relationships: domainRelationshipPairs(runDocument),
      instructions: state.instructions,
      window: settings.window,
      max: settings.max,
      allDatasets,
      existingDomains,
    });

    const tokensUsed = {
      prompt: state.tokensUsed.prompt + result.usage.prompt,
      completion: state.tokensUsed.completion + result.usage.completion,
      total: state.tokensUsed.total + result.usage.total,
    };
    emitProgress({ type: 'token_update', tokensUsed });

    await semanticModelsService
      .updateRunProgress(runId, {
        currentStep: 'suggest_domains',
        currentStepLabel: 'Suggesting Domains',
        completedTables: state.datasets.length,
        totalTables: state.selectedTables.length,
        failedTables: state.failedTables,
        percentComplete: 88,
        tokensUsed,
        steps: [],
      })
      .catch(() => {});

    const r = result.report;
    logger.log(
      `Run ${runId}: domains answer ${r.answer}${r.fallback ? ` (fallback ${r.fallback})` : ''}: ${r.suggested} suggested ` +
        `(${r.fromSchema} from schemas, ${r.fromAi} from the model), ${r.unassignedDatasets} datasets unassigned, ` +
        `${r.droppedNames} unknown names dropped, ${result.calls} call(s)`,
    );
    return {
      domainProposal: { domains: result.domains, assignments: result.assignments, report: r } as DomainProposal,
      tokensUsed,
    };
  };
}
