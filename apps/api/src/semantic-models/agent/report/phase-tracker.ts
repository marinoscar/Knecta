/**
 * Per-phase cost of a generation run (SMQ.2): model calls, tokens, warehouse
 * queries and time, one entry per graph node, for `report.phases`.
 *
 * The graph runs its nodes one after another, so a call is attributed to the
 * phase that is running when it ends. Model calls are seen through a LangChain
 * callback attached to the chat model of the run and to the fields it builds its
 * bound models from (so structured output and bound retries count too); warehouse queries through a counting wrapper
 * around the discovery service.
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { Callbacks } from '@langchain/core/callbacks/manager';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { usageOfLlmOutput } from '../../utils/run-usage';
import type { RunPhaseReport, RunPhaseStatus } from './run-report';

interface Tally {
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  warehouseQueries: number;
}

const emptyTally = (): Tally => ({ llmCalls: 0, promptTokens: 0, completionTokens: 0, warehouseQueries: 0 });

export class PhaseTracker extends BaseCallbackHandler {
  name = 'SemanticModelPhaseTracker';
  /** A call is counted before it returns: never later, in a phase that has begun since. */
  awaitHandlers = true;
  private current: string | null = null;
  private readonly tallies = new Map<string, Tally>();

  private tally(phase: string | null): Tally {
    const key = phase ?? '(none)';
    let t = this.tallies.get(key);
    if (!t) {
      t = emptyTally();
      this.tallies.set(key, t);
    }
    return t;
  }

  begin(phase: string): void {
    this.current = phase;
    this.tallies.set(phase, emptyTally());
  }

  /** Close the phase and return its entry. */
  end(phase: string, status: RunPhaseStatus, ms: number): RunPhaseReport {
    const t = this.tally(phase);
    if (this.current === phase) this.current = null;
    return { name: phase, status, ...t, ms };
  }

  countWarehouseQuery(): void {
    this.tally(this.current).warehouseQueries += 1;
  }

  async handleLLMEnd(output: any): Promise<void> {
    const usage = usageOfLlmOutput(output);
    const t = this.tally(this.current);
    t.llmCalls += 1;
    t.promptTokens += usage.promptTokens;
    t.completionTokens += usage.completionTokens;
  }

  /**
   * Add this tracker to the callbacks of a chat model. The OpenAI clients build
   * a new model from their constructor fields for `bindTools`,
   * `withStructuredOutput` and `withConfig`, so the fields get it as well
   * (#1009). The fields and lists are replaced, never changed in place: another
   * model may hold the same ones. Attaching twice counts once.
   */
  attachTo(llm: BaseChatModel): void {
    const target = llm as any;
    target.callbacks = this.addedTo(target.callbacks);
    if (target.fields) target.fields = { ...target.fields, callbacks: this.addedTo(target.fields.callbacks) };
  }

  /** `callbacks` with this tracker in it once: a new list or manager. */
  private addedTo(callbacks: Callbacks | undefined): Callbacks {
    if (!callbacks) return [this];
    const handlers: unknown[] = Array.isArray(callbacks) ? callbacks : callbacks.handlers;
    if (handlers.includes(this)) return callbacks;
    return Array.isArray(callbacks) ? [...callbacks, this] : callbacks.copy([this]);
  }

  /**
   * A view of `service` that counts each method call as one warehouse query.
   * Every discovery method runs a catalogue or data query on the warehouse.
   */
  countingProxy<T extends object>(service: T): T {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const tracker = this;
    return new Proxy(service, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          tracker.countWarehouseQuery();
          return value.apply(target, args);
        };
      },
    });
  }
}
