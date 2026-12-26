import { Logger } from '@nestjs/common';
import { emitInvalidOutputRetry, traceStructured } from '../utils/data-agent-tracer';
import { endsNodeRetries, isLlmTimeoutError } from '../utils/activity';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { z } from 'zod';
import type { EmitFn } from '../graph';
import type { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTokenUsage } from '../utils/token-tracker';
import { ResearchBudgetStopError } from './budget';
import { buildReflectPrompt, type ReflectPromptInput } from './prompts/reflect.prompt';
import type { ResearchReflectDecision, ResearchStop } from './types';

/**
 * Research reflection (DA4.11, #344; docs/specs/DATA_AGENT_RESEARCH.md
 * sections 2 and 7). One structured call after each sub-run or batch: phase
 * and purpose `research_reflect` (one retry, `research_reflect_retry`).
 *
 * The node only returns the model's decision, cleaned in code (empty lists
 * for the decisions that take none). The investigate loop applies it: an
 * `add` goes through Locate, a concept not in the brief needs one more scope
 * tool call within the cap, ids that do not exist are refused.
 *
 * When the call fails twice the loop continues with the plan (`fallback`,
 * recorded on the reflection and as a caveat). When the budget refuses the
 * call, `stopped` carries the cap. Logs hold counts and the decision only.
 */

const logger = new Logger('ResearchReflect');

const MAX_REFLECT_ATTEMPTS = 2;

export const ReflectOutputSchema = z.object({
  decision: z.enum(['continue', 'add', 'drop', 'stop']),
  reason: z.string().describe('Short reason in plain words'),
  add: z
    .array(
      z.object({
        text: z.string().describe('The new sub-question, answerable by one query'),
        purpose: z.string(),
        dependsOn: z.array(z.string()).describe('Ids of sub-questions whose result this one needs'),
        concepts: z.array(z.string()).describe('Concept names from the brief'),
        substitutesFor: z
          .string()
          .nullable()
          .optional()
          .describe('Only for a replacement on another measure: the id of the sub-question that was not answered; else null'),
        measure: z
          .string()
          .nullable()
          .optional()
          .describe('Only with "substitutesFor": the measure used in place of the one asked, by name with its unit or definition, never a value; else null'),
      }),
    )
    .describe('Only with "add"; else empty'),
  drop: z.array(z.string()).describe('Only with "drop": ids of planned sub-questions; else empty'),
  restate: z
    .array(
      z.object({
        id: z.string().describe('Id of a planned sub-question that needed a result that was not found'),
        text: z.string().describe('Its new text, askable without that result; it says what it now covers'),
      }),
    )
    .nullable()
    .optional()
    .describe('Only when a result a planned sub-question needs was not found; else empty'),
});

export type ReflectOutput = z.infer<typeof ReflectOutputSchema>;

export interface ResearchReflectDeps {
  /** The `research_reflect` phase model (`resolveGraphModels(deps).researchReflect`). */
  llm: any;
  emit: EmitFn;
  /** The budget-wrapped tracer (`budget.wrapTracer(tracer)`): the call is checked and counted. */
  tracer: DataAgentTracer;
}

export interface ResearchReflectResult {
  decision: ResearchReflectDecision;
  reason: string;
  add: ReflectOutput['add'];
  drop: string[];
  /** Planned sub-questions to ask without a result that was not found (#1140); never with `stop`. */
  restate: Array<{ id: string; text: string }>;
  /** The call failed twice: the loop continues with the plan. */
  fallback: boolean;
  /** The budget refused the call. */
  stopped?: ResearchStop;
  tokensUsed: { prompt: number; completion: number; total: number };
}

export function createResearchReflectNode(deps: ResearchReflectDeps) {
  return async (input: ReflectPromptInput & { afterSubQuestionIds: string[] }): Promise<ResearchReflectResult> => {
    const started = Date.now();
    deps.emit({ type: 'phase_start', phase: 'research_reflect', description: 'Reviewing the findings so far' });
    const tokens = { prompt: 0, completion: 0, total: 0 };
    const messages = [
      new SystemMessage(buildReflectPrompt(input)),
      new HumanMessage('Decide what the research does next.'),
    ];

    let output: ReflectOutput | null = null;
    let stopped: ResearchStop | undefined;
    try {
      const structured = deps.llm.withStructuredOutput(ReflectOutputSchema, { name: 'research_reflect', includeRaw: true });
      for (let attempt = 1; attempt <= MAX_REFLECT_ATTEMPTS && !output; attempt++) {
        if (attempt > 1) emitInvalidOutputRetry(deps.tracer, 'research_reflect', attempt, MAX_REFLECT_ATTEMPTS);
        try {
          const { response } = await traceStructured<any>(deps.tracer, 
            { phase: 'research_reflect', purpose: attempt === 1 ? 'research_reflect' : 'research_reflect_retry', structuredOutput: true },
            messages,
            structured,
          );
          const usage = extractTokenUsage(response?.raw);
          tokens.prompt += usage.prompt;
          tokens.completion += usage.completion;
          tokens.total += usage.total;
          const parsed = ReflectOutputSchema.safeParse(response?.parsed);
          if (parsed.success) output = parsed.data;
        } catch (err) {
          if (err instanceof ResearchBudgetStopError) {
            stopped = err.stop;
            break;
          }
          // A model call past its time limit fails the run (DA5.1)
          if (isLlmTimeoutError(err)) throw err;
          if (endsNodeRetries(err)) break;
        }
      }
    } catch (err) {
      if (isLlmTimeoutError(err)) throw err;
      output = null;
    }

    const result: ResearchReflectResult = output
      ? {
          decision: output.decision,
          reason: output.reason,
          add: output.decision === 'add' ? output.add : [],
          drop: output.decision === 'drop' ? output.drop : [],
          restate: output.decision === 'stop' ? [] : (output.restate ?? []),
          fallback: false,
          tokensUsed: tokens,
        }
      : {
          decision: 'continue',
          reason: stopped ? `stopped: ${stopped.cap}` : 'the reflection call returned no decision; the plan continues',
          add: [],
          drop: [],
          restate: [],
          fallback: !stopped,
          ...(stopped ? { stopped } : {}),
          tokensUsed: tokens,
        };

    deps.emit({
      type: 'phase_artifact',
      phase: 'research_reflect',
      artifact: {
        afterSubQuestionIds: input.afterSubQuestionIds,
        decision: result.decision,
        added: result.add.length,
        dropped: result.drop,
        ...(result.restate.length ? { restated: result.restate.map((r) => r.id) } : {}),
        fallback: result.fallback,
      },
    });
    deps.emit({ type: 'token_update', phase: 'research_reflect', tokensUsed: tokens });
    deps.emit({ type: 'phase_complete', phase: 'research_reflect' });
    logger.log(
      `Reflection after ${input.afterSubQuestionIds.join(',')}: ${result.decision}` +
        `${result.fallback ? ' (fallback)' : ''}${stopped ? ` stopped=${stopped.cap}` : ''}, ` +
        `add=${result.add.length} drop=${result.drop.length} restate=${result.restate.length} in ${Date.now() - started} ms`,
    );
    return result;
  };
}
