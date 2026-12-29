import { createConcurrencyLimiter } from '../../semantic-models/agent/utils/concurrency';

type Limiter = ReturnType<typeof createConcurrencyLimiter>;

/**
 * The turns of the processes that read or write one kind of file, for the
 * whole API process: at most `processes` at a time, and at most one for the
 * work of one person, whose other work waits in a line of its own and not in
 * the line for the processes (#1286). Other work that must take turns uses it too.
 */
export class ProcessTurns {
  private readonly turn: Limiter;
  /** An entry lives while the person has work. */
  private readonly owners = new Map<string, { turn: Limiter; calls: number }>();

  constructor(processes: number) {
    this.turn = createConcurrencyLimiter(processes);
  }

  /** `work` must reject, not throw, or the turn is lost: make it `async`. */
  async run<T>(owner: string | undefined, work: () => Promise<T>): Promise<T> {
    if (owner === undefined) return this.turn(work);
    const own = this.owners.get(owner) ?? { turn: createConcurrencyLimiter(1), calls: 0 };
    this.owners.set(owner, own);
    own.calls++;
    try {
      return await own.turn(() => this.turn(work));
    } finally {
      if (--own.calls === 0) this.owners.delete(owner);
    }
  }
}
