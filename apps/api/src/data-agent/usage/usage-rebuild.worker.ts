import { Injectable, Logger } from '@nestjs/common';
import { ago } from '../../common/jobs/job-timing';
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { diagnosticsCountSql, diagnosticsScopeSql } from '../diagnostics/admin-diagnostics.sql';
import { AnswerUsageRecorder, type EndedAnswer } from './answer-usage.recorder';
import { USAGE_DERIVE_VERSION } from './usage-codes';
import { UsageModelFactsReader } from './usage-model-facts';
import type { UsageRebuildJob } from './usage-rebuild.job';
import { rebuildPageSql, USAGE_REBUILD_PAGE_SIZE, type RebuildPageRow } from './usage-rebuild.sql';
import type { UsageModelFacts } from './usage.types';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Not one of the records that were due could be written. */
export class UsageRebuildFailedError extends Error {}

interface PageResult {
  written: number;
  failed: number;
  /** The ontology is being deleted: nothing more can be written. */
  deleting: boolean;
}

/**
 * The work of a usage rebuild (QU.4, #1055): reads the stored answers of an
 * ontology and writes the records that are missing or out of date.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Rebuild".
 */
@Injectable()
export class UsageRebuildWorker {
  private readonly logger = new Logger(UsageRebuildWorker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly recorder: AnswerUsageRecorder,
    private readonly modelFacts: UsageModelFactsReader,
  ) {}

  async run(job: UsageRebuildJob, ontologyId: string): Promise<void> {
    const [{ total }] = await this.prisma.$queryRaw<{ total: number }[]>(diagnosticsCountSql(diagnosticsScopeSql(ontologyId, {})));
    await job.stepStarted('read_answers', total);

    let failed = 0;
    let last: RebuildPageRow | null = null;
    for (;;) {
      // A cancel stops the work here, between two pages
      await job.prove();
      const { enabled, retentionDays } = await this.recorder.settings();
      if (!enabled) return job.end('cancelled');

      const rows: RebuildPageRow[] = await this.prisma.$queryRaw<RebuildPageRow[]>(rebuildPageSql(ontologyId, last));
      const page = await this.recordPage(job, ontologyId, rows, retentionDays === 0 ? null : ago(retentionDays * DAY_MS));
      failed += page.failed;
      job.pageDone(rows.length, page.written);
      if (page.deleting) return job.end('cancelled');
      if (rows.length < USAGE_REBUILD_PAGE_SIZE) break;
      last = rows[rows.length - 1];
    }
    if (failed > 0 && job.snapshot().counts.recordsWritten === 0) throw new UsageRebuildFailedError('No usage record could be written');
    await job.stepEnded('read_answers', 'done');
  }

  /** One answer that fails is skipped: the next rebuild tries it again. */
  private async recordPage(job: UsageRebuildJob, ontologyId: string, rows: RebuildPageRow[], cutoff: Date | null): Promise<PageResult> {
    const result: PageResult = { written: 0, failed: 0, deleting: false };
    const model = await this.modelFacts.factsOf(ontologyId);
    const due = rows.filter((row) => (!cutoff || row.createdAt >= cutoff) && isDue(row, model));
    if (due.length === 0) return result;

    const answers = await this.readAnswers(ontologyId, due.map((row) => row.messageId));
    const questions = await this.recorder.questionsOf(answers);
    let firstError: unknown;
    for (const answer of answers) {
      // The process stops: nothing more is written. A cancel waits for the end of the page
      if (job.isClosed) await job.prove();
      try {
        if (await this.recorder.recordStored(answer, questions.get(answer.messageId) ?? null, model)) result.written++;
        else return { ...result, deleting: true };
      } catch (error) {
        firstError ??= error;
        result.failed++;
      }
    }
    if (result.failed > 0) this.logger.warn(`Usage rebuild ${job.id}: ${result.failed} answers of a page not recorded (${errorKind(firstError)})`);
    return result;
  }

  private async readAnswers(ontologyId: string, messageIds: string[]): Promise<EndedAnswer[]> {
    const messages = await this.prisma.dataChatMessage.findMany({
      where: { id: { in: messageIds } },
      select: { id: true, chatId: true, status: true, metadata: true, createdAt: true, chat: { select: { ownerId: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return messages.map(({ id, chatId, status, metadata, createdAt, chat }) => ({
      messageId: id,
      chatId,
      ontologyId,
      ownerId: chat.ownerId,
      status,
      metadata,
      answeredAt: createdAt,
    }));
  }
}

/** No record, one of an older version, or one written when the model could not be read and now can. */
function isDue({ deriveVersion, patternGaps }: RebuildPageRow, model: UsageModelFacts | null): boolean {
  if (deriveVersion === null || deriveVersion < USAGE_DERIVE_VERSION) return true;
  return model !== null && (patternGaps ?? []).includes('time_fields_unknown');
}
