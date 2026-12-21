import { AgentStateType } from '../state';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { HumanMessage } from '@langchain/core/messages';
import { SemanticModelsService } from '../../semantic-models.service';
import { validateAndFixModel } from '../validation/structural-validator';
import { buildQualityReviewPrompt } from '../prompts/validate-prompt';
import { extractTokenUsage } from '../utils';
import { checkOssieDocument } from '../osi/ossie-document';
import { summarizeOssieProblems } from '../osi/ossie-schema-validator';
import {
  capList,
  MAX_REPORT_LIST,
  REVIEW_SKIPPED,
  RunReviewReport,
  truncateMessage,
} from '../report/run-report';
import { Logger } from '@nestjs/common';

const logger = new Logger('ValidateModel');

/** Largest model JSON (characters) the quality review is sent. */
export const QUALITY_REVIEW_MAX_CHARS = 100000;
/** Most review findings kept on the run report. */
const MAX_REVIEW_FINDINGS = 10;

/**
 * Parse the reviewer's answer. "QUALITY_OK" → no findings. "QUALITY_ISSUES:"
 * followed by a numbered or bulleted list → one finding per item.
 */
export function parseQualityReview(content: string): { message: string }[] {
  const text = content.trim();
  if (!text.startsWith('QUALITY_ISSUES')) return [];
  const body = text.replace(/^QUALITY_ISSUES:?/, '').trim();
  const items = body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim())
    .filter((line) => line.length > 0);
  const list = items.length > 0 ? items : [body || 'The quality review reported issues'];
  return list.slice(0, MAX_REVIEW_FINDINGS).map((message) => ({ message: truncateMessage(message) }));
}

export function createValidateModelNode(
  llm: BaseChatModel,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
) {
  return async (state: AgentStateType) => {
    if (!state.semanticModel) {
      return {
        error: 'No semantic model to validate',
        validation: { fatal: ['No semantic model was assembled'], warnings: [], autoFixes: [] },
        review: { ran: false, skippedReason: REVIEW_SKIPPED.noModel, findings: [] },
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
      `Structural validation of run ${runId}: ${result.fatalIssues.length} fatal, ${result.warnings.length} warnings, ${result.fixedIssues.length} auto-fixes`,
    );

    if (!result.isValid) {
      // Fatal issues: the graph routes to fail_run; no model becomes ready (SMQ.2)
      return {
        semanticModel: state.semanticModel,
        validation,
        review: { ran: false, skippedReason: REVIEW_SKIPPED.fatalIssues, findings: [] } as RunReviewReport,
        error: `Structural validation found ${result.fatalIssues.length} fatal issue(s): ${result.fatalIssues.slice(0, 3).join('; ')}`,
      };
    }

    // Step 1b: Ossie conformance (SMQ.4). Knecta-only values move into the
    // extensions block, the root gets its version, and the document must match
    // the vendored official schema. A failure is fatal: it becomes entries of
    // validation.fatal and the graph routes to fail_run with a report (SMQ.2).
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
      // Counts only in logs; pointers and messages go on the run report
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
        review: { ran: false, skippedReason: REVIEW_SKIPPED.fatalIssues, findings: [] } as RunReviewReport,
        error: `The generated model does not match the Ossie ${checked.schema.specVersion} schema: ${summarizeOssieProblems(checked.schema, 3)}`,
      };
    }
    const semanticModel = checked.document;

    // Step 2: LLM quality review (1 call max). Its outcome is recorded on the
    // run report; it never blocks the model.
    let tokensUsed = state.tokensUsed;
    let review: RunReviewReport;
    const modelJson = JSON.stringify(semanticModel, null, 2);
    if (modelJson.length >= QUALITY_REVIEW_MAX_CHARS) {
      review = { ran: false, skippedReason: REVIEW_SKIPPED.modelTooLarge, findings: [] };
      logger.log(`Quality review of run ${runId} skipped: model too large (${modelJson.length} characters)`);
    } else {
      try {
        const prompt = buildQualityReviewPrompt(modelJson);
        const response = await llm.invoke([new HumanMessage(prompt)]);

        const callTokens = extractTokenUsage(response);
        tokensUsed = {
          prompt: tokensUsed.prompt + callTokens.prompt,
          completion: tokensUsed.completion + callTokens.completion,
          total: tokensUsed.total + callTokens.total,
        };

        emitProgress({ type: 'token_update', tokensUsed });

        const content = typeof response.content === 'string'
          ? response.content
          : JSON.stringify(response.content);

        review = { ran: true, findings: parseQualityReview(content) };
        logger.log(`Quality review of run ${runId}: ${review.findings.length} finding(s)`);
      } catch (err: any) {
        review = { ran: false, skippedReason: REVIEW_SKIPPED.reviewError, findings: [] };
        logger.warn(`Quality review of run ${runId} failed (non-blocking): ${err?.name ?? 'error'}`);
      }
    }

    // Update progress
    await semanticModelsService.updateRunProgress(runId, {
      currentStep: 'validate_model',
      currentStepLabel: 'Validating Model',
      percentComplete: 95,
      tokensUsed,
      steps: [],
    }).catch(() => {});

    logger.log(`Validation of run ${runId} complete`);

    return {
      semanticModel,
      specValidation,
      validation,
      review,
      tokensUsed,
    };
  };
}
