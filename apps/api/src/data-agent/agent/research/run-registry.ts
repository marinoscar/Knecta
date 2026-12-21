import { Injectable, Logger } from '@nestjs/common';

/**
 * The Deep research runs in progress on this API instance (DA4.15, #348),
 * keyed by assistant message id. Each holds the run's `AbortController`:
 * "Answer now" (`POST .../messages/:messageId/answer-now`) aborts it, the
 * research budget sees the signal at its next check, the loop stops and the
 * report is written from what exists (DATA_AGENT_RESEARCH.md sections 5 and 7).
 *
 * Runs are in-process: the route works only on the instance that runs the
 * message. A handle is removed when its run ends, whatever the outcome.
 * Logs hold ids only.
 */
export interface ResearchRunHandle {
  messageId: string;
  chatId: string;
  userId: string;
  controller: AbortController;
  startedAt: number;
}

export type AnswerNowOutcome = 'stopping' | 'not_running' | 'already_stopping';

@Injectable()
export class ResearchRunRegistry {
  private readonly logger = new Logger(ResearchRunRegistry.name);
  private readonly runs = new Map<string, ResearchRunHandle>();

  /** Registers a run and returns its abort signal. A second run of the same message replaces the first handle. */
  register(input: { messageId: string; chatId: string; userId: string }): AbortSignal {
    const controller = new AbortController();
    this.runs.set(input.messageId, { ...input, controller, startedAt: Date.now() });
    return controller.signal;
  }

  /** Removes the handle of a run that ended. */
  unregister(messageId: string): void {
    this.runs.delete(messageId);
  }

  /** Whether a research run of this message is in progress here for this chat and owner. */
  isRunning(messageId: string, chatId: string, userId: string): boolean {
    const run = this.runs.get(messageId);
    return !!run && run.chatId === chatId && run.userId === userId;
  }

  /**
   * "Answer now": aborts the run's signal. `not_running` when this instance
   * runs no research run of the message for this chat and owner.
   */
  answerNow(messageId: string, chatId: string, userId: string): AnswerNowOutcome {
    const run = this.runs.get(messageId);
    if (!run || run.chatId !== chatId || run.userId !== userId) return 'not_running';
    if (run.controller.signal.aborted) return 'already_stopping';
    run.controller.abort();
    this.logger.log(`answer_now messageId=${messageId} chatId=${chatId}`);
    return 'stopping';
  }

  /** Number of runs in progress (tests, diagnostics). */
  get size(): number {
    return this.runs.size;
  }
}
