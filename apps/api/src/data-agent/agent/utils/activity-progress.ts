/** At most one write per this time. */
export const PROGRESS_INTERVAL_MS = 1000;

/**
 * Stores the activity of a running answer when its phase changes (#817), so
 * that a reader who does not see the stream can show it. Changes that come
 * faster than one a second are stored together. A write that fails is left
 * out: the next one, or the end of the answer, holds the same events.
 */
export class ActivityProgress {
  private phase?: string;
  private due = false;
  private writing = false;
  private closed = false;
  private lastWriteAt = 0;
  private timer?: NodeJS.Timeout;

  constructor(private readonly write: () => Promise<unknown>) {}

  /** Every event of the run, once it is recorded. */
  note(event: { type: string; phase?: unknown; subQuestionId?: unknown }): void {
    if (event.type !== 'activity') return;
    const phase = `${String(event.subQuestionId ?? '')}/${String(event.phase)}`;
    if (phase === this.phase) return;
    this.phase = phase;
    this.due = true;
    this.schedule();
  }

  /** The answer ended. A write under way does no harm: it applies only while the answer is live. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private schedule(): void {
    if (this.closed || !this.due || this.writing || this.timer) return;
    this.timer = setTimeout(() => void this.run(), Math.max(0, this.lastWriteAt + PROGRESS_INTERVAL_MS - Date.now()));
    this.timer.unref();
  }

  private async run(): Promise<void> {
    this.timer = undefined;
    this.due = false;
    this.writing = true;
    this.lastWriteAt = Date.now();
    await this.write().catch(() => undefined);
    this.writing = false;
    this.schedule();
  }
}
