/**
 * Answers of a data source kept in memory for a while, per process (#1349).
 * Two requests for the same key at the same time share one read. An answer
 * that `keep` refuses, and an error, is asked for again.
 */
export class Remembered<T> {
  private readonly answers = new Map<string, { until: number; value: T }>();
  private readonly running = new Map<string, Promise<T>>();

  constructor(
    private readonly keptMs: number,
    private readonly keep: (value: T) => boolean = () => true,
    private readonly maxAnswers = 500,
  ) {}

  get(key: string, read: () => Promise<T>): Promise<T> {
    const known = this.answers.get(key);
    if (known && known.until > Date.now()) return Promise.resolve(known.value);
    const running = this.running.get(key);
    if (running) return running;
    const started = read()
      .then((value) => {
        if (this.keep(value)) this.put(key, value);
        return value;
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, started);
    return started;
  }

  private put(key: string, value: T): void {
    const now = Date.now();
    for (const [other, { until }] of this.answers) if (until <= now) this.answers.delete(other);
    if (this.answers.size >= this.maxAnswers) this.answers.delete(this.answers.keys().next().value!);
    this.answers.set(key, { until: now + this.keptMs, value });
  }
}
