import type { PrismaService } from '../../prisma/prisma.service';

/**
 * The history window of Answers (ANS.4, #975; docs/specs/ANSWERS.md): what the
 * Answers routes show goes back `dataAgent.diagnostics.retentionDays` days, as
 * the traces do (`TraceRetentionService`). It hides, it deletes nothing. An
 * answer whose review has `keep_traces` is shown however old it is.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 404 code: the answer is older than the history window and nobody keeps it. */
export const ANSWER_OUTSIDE_HISTORY = 'ANSWER_OUTSIDE_HISTORY';

/** The oldest time still shown; null when `retentionDays` is 0 (keep everything). */
export function historyCutoff(now: Date, retentionDays: number): Date | null {
  return retentionDays > 0 ? new Date(now.getTime() - retentionDays * DAY_MS) : null;
}

/** A window that leaves something out of the period that was asked for. */
export interface HistoryWindow {
  /** The cutoff: older answers are left out. */
  from: Date;
  /** The older answers that a review keeps. */
  keptMessageIds: readonly string[];
}

/** The period with `from` moved to the cutoff; one that ends before the cutoff becomes empty. */
export function clampPeriod(period: { from: Date; to: Date }, history: HistoryWindow | null): { from: Date; to: Date } {
  if (!history || history.from <= period.from) return period;
  return { from: history.from < period.to ? history.from : period.to, to: period.to };
}

/**
 * The history window of one ontology or, with null, of every one. Null when it
 * leaves nothing out: everything is kept (`retentionDays` 0), or the period
 * starts inside it. `chatId` limits the kept answers that are read to one chat.
 */
export async function readHistoryWindow(
  prisma: PrismaService,
  retentionDays: number,
  { ontologyId, from, chatId }: { ontologyId: string | null; from?: Date; chatId?: string },
): Promise<HistoryWindow | null> {
  const cutoff = historyCutoff(new Date(), retentionDays);
  if (!cutoff || (from && from >= cutoff)) return null;
  const kept = await prisma.dataAgentAnswerReview.findMany({
    where: {
      ...(ontologyId === null ? {} : { ontologyId }),
      ...(chatId ? { chatId } : {}),
      keepTraces: true,
      message: { createdAt: { lt: cutoff } },
    },
    select: { messageId: true },
  });
  return { from: cutoff, keptMessageIds: (kept ?? []).map((r) => r.messageId) };
}

/** The period asked for: `to` is now unless given, `from` is `days` before it. A `from` in the future gives an empty period. */
export function periodOrLastDays({ from, to }: { from?: Date; to?: Date }, days: number): { from: Date; to: Date } {
  const end = to ?? new Date(Math.max(Date.now(), from?.getTime() ?? 0));
  return { from: from ?? new Date(end.getTime() - days * DAY_MS), to: end };
}
