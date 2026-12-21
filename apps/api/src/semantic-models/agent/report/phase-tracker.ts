/**
 * Per-phase cost of a generation run (SMQ.2): model calls, tokens, warehouse
 * queries and time, one entry per graph node, for `report.phases`.
 *
 * The graph runs its nodes one after another, so a call is attributed to the
 * phase that is running when it ends. Model calls are seen through a LangChain
 * callback attached to the chat model of the run (it fires for structured
 * output and bound retries too); warehouse queries through a counting wrapper
 * around the discovery service.
 */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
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

  /** Add this tracker to the callbacks of a chat model (calls through `withStructuredOutput` and `bind` included). */
  attachTo(llm: BaseChatModel): void {
    const existing = (llm as any).callbacks;
    if (!existing) {
      (llm as any).callbacks = [this];
    } else if (Array.isArray(existing)) {
      if (!existing.includes(this)) (llm as any).callbacks = [...existing, this];
    } else if (typeof existing.addHandler === 'function') {
      existing.addHandler(this, true);
    }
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
