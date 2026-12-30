/**
 * The schema-only control arm (BM.18, #255; docs/specs/BENCHMARKS.md §14).
 *
 * Benchmark-only. Answers one benchmark question from the question and the
 * frozen schema dump of the suite database, to measure what the ontology
 * adds (the scorecard's ontology lift):
 *
 * - ONE model call (plus at most one repair call inside `runValidatedQuery`).
 *   No tools, no ontology, no semantic model, no verified examples, no value
 *   index. It never lists datasets, explores relationships or writes Cypher.
 * - The reply is SQL or an explicit "cannot answer". The SQL goes through
 *   `runValidatedQuery` like all agent SQL: read-only validator, dry run, at
 *   most one repair, then execution with the row cap.
 * - Calls are traced with `DataAgentTracer` and written to `llm_traces` on the
 *   trial's assistant message, like any other answer.
 * - It emits the events a Data Agent run emits (`llm_call_*`, `tool_start` /
 *   `tool_end` / `tool_error` for `query_database`, `message_complete` or
 *   `message_error`), so the trial executor grades and measures both arms
 *   with the same code.
 *
 * Only `TrialExecutor` calls it, for an arm whose `mode` is `schema_only`.
 * No controller, SSE route or MCP tool reaches it
 * (`test/architecture/benchmark-control-arm.spec.ts`).
 *
 * Logs hold ids, counts and outcomes only: never the question, SQL or a value.
 */
import { Injectable, Logger, Optional } from '@nestjs/common';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService, type AnswerModel } from '../../llm/llm.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { DataAgentService } from '../../data-agent/data-agent.service';
import { LiveAnswersService } from '../../data-agent/live-answers.service';
import { answerModelRecord } from '../../data-agent/agent/answer-model';
import { DataAgentTracer } from '../../data-agent/agent/utils/data-agent-tracer';
import { runValidatedQuery } from '../../data-agent/agent/utils/validated-query';
import type { EmitFn } from '../../data-agent/agent/graph';
import { SuiteRegistry } from '../suites/suite-registry';
import { buildControlPrompt, buildControlRepairPrompt, parseControlReply } from './control-prompt';
import { utcDay } from '../../data-agent/agent/prompts/output-rules.prompt';
import { traceErrorText } from '../../llm/credential-redaction';

/** The model settings the control arm uses: the arm's `sql` phase (code generation). */
export const CONTROL_MODEL_PHASE = 'sql' as const;

export interface ControlRunInput {
  suiteKey: string;
  messageId: string;
  question: string;
  connectionId: string;
  databaseName?: string | null;
  /** The provider and model the arm names. */
  model: AnswerModel;
  /** `dataAgent.llm.maxOutputTokens` (DA6.1), the same limit as the agent's calls; 0 or absent = none. */
  maxOutputTokens?: number;
  onEvent: EmitFn;
}

/** What `run` ended with; the same facts are in the emitted events and the message. */
export interface ControlRunResult {
  outcome: 'answer' | 'cannot_answer' | 'error';
  sql: string | null;
  repaired: boolean;
  llmCalls: number;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

@Injectable()
export class ControlArmService {
  private readonly logger = new Logger(ControlArmService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly discoveryService: DiscoveryService,
    private readonly dataAgentService: DataAgentService,
    private readonly suiteRegistry: SuiteRegistry,
    @Optional() private readonly liveAnswers?: LiveAnswersService,
  ) {}

  /** With signs of life, as any answer: a long trial is not taken for one its process left behind (#819). */
  async run(input: ControlRunInput): Promise<ControlRunResult> {
    const work = () => this.answer(input);
    return this.liveAnswers ? this.liveAnswers.whileAnswering(input.messageId, work) : work();
  }

  private async answer(input: ControlRunInput): Promise<ControlRunResult> {
    const { messageId, onEvent: emit } = input;
    const startedAt = Date.now();
    emit({ type: 'message_start', startedAt });

    const schemaDump = this.suiteRegistry.load(input.suiteKey).schemaDump;
    const connection = await this.prisma.dataConnection.findUnique({
      where: { id: input.connectionId },
      select: { dbType: true },
    });
    const databaseType = connection?.dbType ?? 'postgresql';

    const { config, info } = await this.llmService.resolvePhaseConfig(input.model.ref, input.model.config, CONTROL_MODEL_PHASE);
    const model = await this.llmService.getChatModel(input.model.ref, config, { maxOutputTokens: input.maxOutputTokens });
    const answerModel = answerModelRecord(input.model);
    const tracer = new DataAgentTracer(messageId, input.model.provider.type, info.model, info.temperature, emit, { default: info });

    const finish = async (
      result: ControlRunResult,
      content: string,
      metadata: Record<string, unknown>,
      status: 'complete' | 'failed',
    ): Promise<ControlRunResult> => {
      const traces = tracer.getTraces();
      // Awaited (the agent persists fire-and-forget): the executor reads the rows next.
      await this.dataAgentService
        .persistTraces(messageId, traces)
        .catch((err) => this.logger.error(`Control arm: failed to persist LLM traces of ${messageId}: ${messageOf(err)}`));
      const fullMetadata = {
        benchmarkControl: { mode: 'schema_only', repaired: result.repaired },
        ...metadata,
        answerModel,
        tokensUsed: traces.reduce(
          (t, x) => ({ prompt: t.prompt + x.promptTokens, completion: t.completion + x.completionTokens, total: t.total + x.totalTokens }),
          { prompt: 0, completion: 0, total: 0 },
        ),
        durationMs: Date.now() - startedAt,
        startedAt,
        llmCallCount: traces.length,
      };
      await this.dataAgentService.updateAssistantMessage(messageId, content, fullMetadata, status);
      // An error is `metadata.error` of the final message, as in a Data Agent run.
      emit({ type: 'text', content });
      emit({ type: 'message_complete', content, metadata: fullMetadata, status });
      this.logger.log(`Control arm ${messageId}: ${result.outcome}, ${traces.length} LLM call(s)${result.repaired ? ', repaired' : ''}`);
      return result;
    };

    // ── The one model call ──
    const today = utcDay();
    const prompt = buildControlPrompt({ databaseType, schemaDump, today });
    const messages = [new SystemMessage(prompt.system), new HumanMessage(input.question)];
    let replyText: string;
    try {
      const { trace } = await tracer.trace(
        { phase: 'control', purpose: 'control_sql', structuredOutput: false },
        messages,
        () => model.invoke(messages),
      );
      replyText = trace.responseContent;
    } catch (err) {
      // A provider failure: the trace row records it; the executor classifies it.
      const traces = tracer.getTraces();
      await this.dataAgentService.persistTraces(messageId, traces).catch(() => undefined);
      const error = `LLM call failed: ${traceErrorText(err)}`;
      await this.dataAgentService
        .updateAssistantMessage(messageId, error, { benchmarkControl: { mode: 'schema_only' }, answerModel, error, llmCallCount: traces.length }, 'failed')
        .catch(() => undefined);
      emit({ type: 'message_error', message: error });
      return { outcome: 'error', sql: null, repaired: false, llmCalls: traces.length };
    }

    const reply = parseControlReply(replyText);
    if (reply.status === 'invalid') {
      const error = `invalid_control_output: ${reply.reason}`;
      return finish({ outcome: 'error', sql: null, repaired: false, llmCalls: 1 }, `The control arm's reply could not be read (${reply.reason}).`, { error }, 'failed');
    }
    if (reply.status === 'cannot_answer') {
      return finish(
        { outcome: 'cannot_answer', sql: null, repaired: false, llmCalls: 1 },
        `Cannot answer from the schema: ${reply.reason}`,
        { cannotAnswer: { reason: reply.reason } },
        'complete',
      );
    }

    // ── Read-only validator, dry run, at most one repair, execution ──
    emit({ type: 'tool_start', phase: 'control', stepId: 1, name: 'query_database', args: { sql: reply.sql } });
    const outcome = await runValidatedQuery({
      discoveryService: this.discoveryService,
      connectionId: input.connectionId,
      databaseName: input.databaseName ?? undefined,
      sql: reply.sql,
      onValidationError: (error) =>
        emit({ type: 'tool_error', phase: 'control', stepId: 1, name: 'query_database', error }),
      repair: async (failedSql, error) => {
        const repairPrompt = buildControlRepairPrompt({ databaseType, schemaDump, today, sql: failedSql, error });
        const repairMessages = [new SystemMessage(repairPrompt.system), new HumanMessage(input.question)];
        const { trace } = await tracer.trace(
          { phase: 'control', purpose: 'control_sql_repair', structuredOutput: false },
          repairMessages,
          () => model.invoke(repairMessages),
        );
        const fixed = parseControlReply(trace.responseContent);
        if (fixed.status !== 'answer') return null;
        emit({ type: 'tool_start', phase: 'control', stepId: 1, name: 'query_database', args: { sql: fixed.sql } });
        return fixed.sql;
      },
    });
    const llmCalls = tracer.getTraces().length;

    if (!outcome.ok) {
      emit({ type: 'tool_error', phase: 'control', stepId: 1, name: 'query_database', error: outcome.error, warehouse: outcome.metrics });
      const error = `query_failed (${outcome.stage}): ${outcome.error}`;
      return finish(
        { outcome: 'error', sql: null, repaired: outcome.repaired, llmCalls },
        `The control arm's query failed ${outcome.stage === 'validate' ? 'its dry run' : 'on the database'}${outcome.repaired ? ' after one repair' : ''}.`,
        { error, queryStage: outcome.stage },
        'failed',
      );
    }

    emit({
      type: 'tool_end',
      phase: 'control',
      stepId: 1,
      name: 'query_database',
      result: `${outcome.result.rowCount} rows returned`,
      warehouse: outcome.metrics,
    });
    return finish(
      { outcome: 'answer', sql: outcome.sql, repaired: outcome.repaired, llmCalls },
      `The query returned ${outcome.result.rowCount} row(s)${outcome.result.truncated ? ' (truncated)' : ''}.`,
      {
        toolCalls: [{ phase: 'control', stepId: 1, name: 'query_database', args: { sql: outcome.sql }, result: `${outcome.result.rowCount} rows` }],
        // Nothing fails silently: a truncated result is recorded.
        truncated: outcome.result.truncated === true,
      },
      'complete',
    );
  }
}
