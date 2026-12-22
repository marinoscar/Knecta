import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DataAgentService } from '../../data-agent/data-agent.service';
import { readTracesPurged } from '../../data-agent/diagnostics/types';

/**
 * The full LLM trace of one benchmark trial (BM.25, #281).
 *
 * Benchmark chats belong to the benchmark system user, so the owner-only Data
 * Agent traces route cannot serve them. This route admits a caller with
 * `benchmarks:read` and `data_agent:read` (checked by the controller), but
 * only for the trial's own chat and message, and only when that chat is a chat
 * of the same benchmark (`data_chats.benchmark_id`). Any other case is 404.
 *
 * Traces hold prompts, which can hold value-index values: they are returned,
 * never logged. The audit entry `benchmark.trace_viewed` holds ids only.
 *
 * Trace retention (DIAG.5, #519) deletes the traces of a trial like those of
 * any answer. The list is then empty (or partial for a day) and the response
 * carries `meta.purged: true`, `meta.purgedAt` and `meta.retentionDays`; a
 * trial whose traces are still stored answers the bare list as before.
 */
@Injectable()
export class BenchmarkTrialTraceService {
  private readonly logger = new Logger(BenchmarkTrialTraceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dataAgent: DataAgentService,
  ) {}

  async getTrialTraces(benchmarkId: string, trialId: string, callerId: string) {
    const notFound = () => new NotFoundException(`Trace of trial ${trialId} of benchmark ${benchmarkId} not found`);

    const trial = await this.prisma.benchmarkTrial.findFirst({
      where: { id: trialId, benchmarkId },
      select: { id: true, chatId: true, messageId: true },
    });
    if (!trial || !trial.chatId || !trial.messageId) throw notFound();

    const chat = await this.prisma.dataChat.findFirst({
      where: { id: trial.chatId, benchmarkId },
      select: { id: true },
    });
    if (!chat) throw notFound();

    const message = await this.prisma.dataChatMessage.findFirst({
      where: { id: trial.messageId, chatId: chat.id },
      select: { id: true, metadata: true },
    });
    if (!message) throw notFound();

    const traces = await this.dataAgent.listTracesForMessage(message.id);

    await this.audit(callerId, benchmarkId, {
      trialId: trial.id,
      chatId: chat.id,
      messageId: message.id,
      traceCount: traces.length,
    });

    const purge = readTracesPurged(message.metadata);
    if (!purge) return traces;
    // Already in the response envelope, so the transform interceptor passes it through
    return {
      data: traces,
      meta: {
        timestamp: new Date().toISOString(),
        purged: true as const,
        purgedAt: purge.purgedAt,
        retentionDays: purge.retentionDays,
      },
    };
  }

  /** Ids and a count only: never a prompt, a response or a value. */
  private async audit(actorUserId: string, benchmarkId: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId,
          action: 'benchmark.trace_viewed',
          targetType: 'benchmark',
          targetId: benchmarkId,
          meta: meta as any,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Audit benchmark.trace_viewed for ${benchmarkId} not written: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
