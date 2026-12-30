/**
 * `verify_model` (SMQ.9, #317; replaces the SMQ.2 `validate_model` node and
 * its advisory quality review), in this order:
 *
 * 1. Structural validator (SMQ.2) and Ossie schema check (SMQ.4). A fatal
 *    issue routes the graph to `fail_run`.
 * 2. Deterministic consistency checks (`consistencyFindings`).
 * 3. One structured reviewer call (phase `verifier`) over a compact view of
 *    the model; per connected group of datasets when the view exceeds
 *    `semanticModel.verifier.tokenBudget`. Findings are tied to element keys;
 *    unknown keys are dropped and counted. A reviewer error, an invalid
 *    answer or a group over the budget is recorded as skipped with a reason.
 *
 * With `semanticModel.verifier.enabled` off only step 1 runs and the review is
 * recorded as skipped (`verifier_disabled`). The node runs at most twice: once
 * after `assemble_model`, once after a `repair_model` that changed something.
 * Logs hold ids, counts and reason codes only: never a description, a message
 * of the reviewer or a prompt.
 */
import { fallbackModelName, promptConnectionOfDataset, severalSources } from '../../sources/run-sources';
import { statedSourceKey } from '../../sources/dataset-source';
import { AgentStateType } from '../state';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { ZodTypeAny } from 'zod';
import { validateAndFixModel } from '../validation/structural-validator';
import { buildVerifierPrompt } from '../prompts/verify-prompt';
import { extractTokenUsage } from '../utils';
import { lengthWithoutContext } from '../../context/context-block';
import { promptOfCall } from '../../context/run-call-context';
import { promptBudgetTokens } from '../../context/context-selection';
import { tablesOfDatasets } from '../../context/sections/section-vocabulary';
import { ContextCall, PhaseWindow, endsAllCalls, estimateContextTokens, runWithContext } from '../../context/context-window';
import { checkOssieDocument } from '../osi/ossie-document';
import { summarizeOssieProblems } from '../osi/ossie-schema-validator';
import { candidateFromRaw } from '../describe/describe-table';
import { connectedDatasetGroups } from './propose-metrics';
import { definitionOf } from '../../elements/element-document';
import {
  ReviewerOutputSchema,
  VerifyFinding,
  buildElementIndex,
  combinePasses,
  compactView,
  consistencyFindings,
  sanitiseReviewerFindings,
  storedFinding,
} from '../verify/verify-findings';
import {
  capList,
  MAX_REPORT_LIST,
  REVIEW_SKIPPED,
  RunReviewReport,
  RunVerifyPass,
  truncateMessage,
} from '../report/run-report';
import { semanticModelSettingsSchema } from '../../../common/schemas/settings.schema';
import { Logger } from '@nestjs/common';
import { budgetCallOptions } from '../../../common/request-budget';

const logger = new Logger('VerifyModel');

export interface VerifierSettings {
  /** `semanticModel.verifier.enabled` */
  enabled: boolean;
  /** `semanticModel.verifier.tokenBudget` (estimated prompt tokens per reviewer call, the generation context left out) */
  tokenBudget: number;
  /** The model of the `verifier` phase and its context window. */
  window?: PhaseWindow;
}

export const DEFAULT_VERIFIER_SETTINGS: VerifierSettings = {
  enabled: semanticModelSettingsSchema.parse({}).verifier.enabled,
  tokenBudget: semanticModelSettingsSchema.parse({}).verifier.tokenBudget,
};

/** Review skip reasons added by SMQ.9 (`review.passes[].skippedReason`). */
export const REVIEWER_SKIPPED = {
  invalidResponse: 'invalid_response',
} as const;

/**
 * One structured call: structured output when the model supports it (the raw
 * message is read when the parsed answer is missing), plain text with a JSON
 * object otherwise. Throws on a provider error.
 */
export async function invokeStructured(
  llm: BaseChatModel,
  schema: ZodTypeAny,
  name: string,
  prompt: string,
  call?: ContextCall,
): Promise<{ candidate: unknown; raw: any }> {
  let structured: { invoke: (input: unknown, options?: { signal: AbortSignal }) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(schema, { name, includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling
  }
  if (structured) {
    const result = await runWithContext(llm, prompt, call, (message) => structured!.invoke([message], ...budgetCallOptions()));
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await runWithContext(llm, prompt, call, (message) => llm.invoke([message], ...budgetCallOptions()));
  return { candidate: candidateFromRaw(raw), raw };
}

/** Findings that name the source of their dataset; `doc` is null in a run with one source, which names none. */
function withSourceOf(findings: VerifyFinding[], doc: unknown): VerifyFinding[] {
  if (!doc) return findings;
  const keys = new Map<string, string | null>(((definitionOf(doc) as any)?.datasets ?? []).map((d: any) => [d?.name, statedSourceKey(d)]));
  return findings.map((f) => {
    const key = f.elementKind === 'dataset' || f.elementKind === 'field' ? keys.get(f.elementKey.split('.')[0]) : null;
    return key ? { ...f, sourceKey: key } : f;
  });
}

export function createVerifyModelNode(
  llm: BaseChatModel,
  runId: string,
  emitProgress: (event: object) => void,
  settings: VerifierSettings = DEFAULT_VERIFIER_SETTINGS,
) {
  return async (state: AgentStateType) => {
    const pass = (state.verifyPasses ?? 0) + 1;
    const previousPasses = state.review?.passes ?? [];
    if (!state.semanticModel) {
      return {
        error: 'No semantic model to validate',
        validation: { fatal: ['No semantic model was assembled'], warnings: [], autoFixes: [] },
        review: { ran: false, skippedReason: REVIEW_SKIPPED.noModel, findings: [] },
        verifyPasses: pass,
      };
    }

    // Step 1: Programmatic structural validation (no LLM)
    const result = validateAndFixModel(state.semanticModel);
    const validation = {
      fatal: result.fatalIssues,
      warnings: result.warnings,
      autoFixes: result.fixedIssues,
    };

    // Counts only: messages are kept on the run report, not in logs
    logger.log(
      `Structural validation of run ${runId} (pass ${pass}): ${result.fatalIssues.length} fatal, ${result.warnings.length} warnings, ${result.fixedIssues.length} auto-fixes`,
    );

    const fatalReview = (): RunReviewReport => ({
      ran: false,
      skippedReason: REVIEW_SKIPPED.fatalIssues,
      findings: [],
      ...(previousPasses.length ? { passes: previousPasses } : {}),
    });

    if (!result.isValid) {
      // Fatal issues: the graph routes to fail_run; no model becomes ready (SMQ.2)
      return {
        semanticModel: state.semanticModel,
        validation,
        review: fatalReview(),
        verifyPasses: pass,
        error: `Structural validation found ${result.fatalIssues.length} fatal issue(s): ${result.fatalIssues.slice(0, 3).join('; ')}`,
      };
    }

    // Step 1b: Ossie conformance (SMQ.4). Knecta-only values move into the
    // extensions block, the root gets its version, and the document must match
    // the vendored official schema. A failure is fatal.
    const checked = checkOssieDocument(state.semanticModel);
    const { normalization } = checked;
    if (normalization.versionAdded || normalization.knectaValuesMoved.values > 0) {
      logger.log(
        `Ossie normalization of run ${runId}: versionAdded=${normalization.versionAdded}, ` +
          `knectaValuesMoved=${normalization.knectaValuesMoved.values} on ${normalization.knectaValuesMoved.elements} elements`,
      );
    }
    const specValidation = {
      specVersion: checked.schema.specVersion,
      valid: checked.schema.valid,
      problems: checked.schema.problems,
      validatedAt: new Date().toISOString(),
    };
    if (!checked.schema.valid) {
      logger.error(
        `Ossie schema validation of run ${runId} failed with ${checked.schema.problems.length} problem(s)`,
      );
      const ossieFatal = capList(
        checked.schema.problems.map((p) =>
          truncateMessage(`Ossie schema: ${p.pointer || '/'} ${p.message}`),
        ),
        MAX_REPORT_LIST,
        'Ossie schema problems',
      );
      return {
        semanticModel: checked.document,
        specValidation,
        validation: { ...validation, fatal: [...validation.fatal, ...ossieFatal] },
        review: fatalReview(),
        verifyPasses: pass,
        error: `The generated model does not match the Ossie ${checked.schema.specVersion} schema: ${summarizeOssieProblems(checked.schema, 3)}`,
      };
    }
    const semanticModel = checked.document;

    if (!settings.enabled) {
      logger.log(`Verifier of run ${runId} switched off: structural and Ossie checks only`);
      return {
        semanticModel,
        specValidation,
        validation,
        review: { ran: false, skippedReason: REVIEW_SKIPPED.verifierDisabled, findings: [] } as RunReviewReport,
        verifyFindings: [],
        verifyPasses: pass,
      };
    }

    // Step 2: deterministic consistency checks
    const consistency = consistencyFindings(semanticModel, state.tableProfiles ?? [], pass);

    // Step 3: the reviewer, per connected group when the model is over the budget
    const index = buildElementIndex(semanticModel);
    const modelName = state.modelName || fallbackModelName(state.sources);
    const knownFor = (names?: Set<string>) =>
      consistency.findings
        .filter((f) => !f.informational)
        .filter((f) => !names || names.has(f.elementKey.split('.')[0]))
        .map((f) => ({ elementKey: f.elementKey, kind: f.kind, message: f.message }));
    const def = definitionOf(semanticModel) as any;
    const promptFor = (names?: Set<string>) => {
      const shown = (def?.datasets ?? []).filter((d: any) => !names || names.has(d.name));
      const call = { step: 'verify_and_save', phase: 'verifier', tables: tablesOfDatasets(shown, state.sources ?? []) } as const;
      const { prompt, context } = promptOfCall(state, call, (instructions) => buildVerifierPrompt({
        modelName,
        view: compactView(semanticModel, names, (d) => promptConnectionOfDataset(d, state.sources ?? [], { stated: true })),
        severalConnections: severalSources(state.sources),
        knownIssues: knownFor(names),
        instructions,
      }));
      // The context has its own limits: the budget is for the view of the model
      return { prompt, context, ownTokens: estimateContextTokens(lengthWithoutContext(prompt, context)) };
    };

    let prompts: (ReturnType<typeof promptFor> | null)[] = [promptFor()];
    // Also split when the context every call carries leaves less of the window than the budget
    if (prompts[0]!.ownTokens > promptBudgetTokens(settings.tokenBudget, settings.window, prompts[0]!.context)) {
      const groups = connectedDatasetGroups(def?.datasets ?? [], def?.relationships ?? []);
      if (groups.length > 1) prompts = groups.map((g) => promptFor(new Set(g.map((d) => d.name))));
      prompts = prompts.map((p) => (p!.ownTokens > settings.tokenBudget ? null : p));
    }

    let tokensUsed = state.tokensUsed;
    const reviewerFindings: VerifyFinding[] = [];
    const entry: RunVerifyPass = {
      pass,
      reviewer: 'ran',
      calls: 0,
      groups: prompts.length,
      groupsSkipped: prompts.filter((p) => p === null).length,
      failedCalls: 0,
      consistencyFindings: consistency.findings.length,
      reviewerFindings: 0,
      droppedFindings: 0,
      invalidFindings: 0,
      inconclusiveChecks: consistency.inconclusive,
    };
    let failureReason: string | undefined;
    for (const call of prompts) {
      if (call === null) continue;
      entry.calls += 1;
      try {
        const { candidate, raw } = await invokeStructured(llm, ReviewerOutputSchema, 'verify_model', call.prompt, {
          phase: 'verifier',
          ...settings.window,
          context: call.context,
          cache: prompts.filter((p) => p !== null).length > 1,
        });
        const usage = extractTokenUsage(raw ?? {});
        tokensUsed = {
          prompt: tokensUsed.prompt + usage.prompt,
          completion: tokensUsed.completion + usage.completion,
          total: tokensUsed.total + usage.total,
        };
        const sanitised = sanitiseReviewerFindings(candidate, index, pass);
        if (!sanitised.ok) {
          entry.failedCalls += 1;
          failureReason ??= REVIEWER_SKIPPED.invalidResponse;
          continue;
        }
        reviewerFindings.push(...sanitised.findings);
        entry.droppedFindings += sanitised.dropped;
        entry.invalidFindings += sanitised.invalid;
      } catch (err: any) {
        if (endsAllCalls(err)) throw err;
        entry.failedCalls += 1;
        failureReason ??= REVIEW_SKIPPED.reviewError;
        logger.warn(`Reviewer call ${entry.calls} of run ${runId} failed (${err?.name ?? 'Error'})`);
      }
    }
    emitProgress({ type: 'token_update', tokensUsed });

    const reviewed = entry.calls - entry.failedCalls;
    if (reviewed === 0) {
      entry.reviewer = 'skipped';
      entry.skippedReason = failureReason ?? REVIEW_SKIPPED.modelTooLarge;
    } else if (entry.failedCalls > 0 || entry.groupsSkipped > 0) {
      entry.reviewer = 'partial';
      entry.skippedReason = failureReason ?? REVIEW_SKIPPED.modelTooLarge;
    }
    entry.reviewerFindings = reviewerFindings.length;

    const current = withSourceOf([...consistency.findings, ...reviewerFindings], severalSources(state.sources) ? semanticModel : null);
    const findings = pass > 1 ? combinePasses(state.verifyFindings ?? [], current) : current;
    const passes = [...previousPasses, entry];
    const ran = passes.some((p) => p.reviewer !== 'skipped');
    const stored = findings.map(storedFinding);
    const review: RunReviewReport = {
      ran,
      ...(ran ? {} : { skippedReason: entry.skippedReason }),
      findings: stored.length > MAX_REPORT_LIST
        ? [...stored.slice(0, MAX_REPORT_LIST), { message: `+${stored.length - MAX_REPORT_LIST} more findings not listed` }]
        : stored,
      passes,
    };

    logger.log(
      `Verification of run ${runId} (pass ${pass}): reviewer ${entry.reviewer}${entry.skippedReason ? ` (${entry.skippedReason})` : ''}, ` +
        `${entry.calls} call(s), ${consistency.findings.length} consistency and ${reviewerFindings.length} reviewer finding(s), ` +
        `${entry.droppedFindings} dropped, ${findings.filter((f) => f.status === 'open').length} open`,
    );

    return {
      semanticModel,
      specValidation,
      validation,
      review,
      verifyFindings: findings,
      verifyPasses: pass,
      tokensUsed,
    };
  };
}
