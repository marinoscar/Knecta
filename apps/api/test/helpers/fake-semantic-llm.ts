/**
 * The fake chat model of the semantic-model agent: it answers each structured
 * call from a gold model, with known mistakes (see
 * `benchmark-generated-semantics.pg`). Also used by `long-running/`.
 */
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';

export const IN = 1000;
export const OUT = 200;

/**
 * A chat model that answers the agent's structured calls by their name. Each
 * call goes through `invoke`, so the run counts its tokens as a provider's.
 */
export class FakeSemanticLlm extends BaseChatModel {
  /** The name of every call, in order. */
  readonly names: string[] = [];
  constructor(private readonly answer: (name: string, prompt: string) => unknown) {
    super({});
  }
  get calls(): number {
    return this.names.length;
  }
  _llmType(): string {
    return 'fake-semantic';
  }
  async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions']
  ): Promise<ChatResult> {
    const name = (options as { fakeCall?: string }).fakeCall ?? 'unstructured';
    this.names.push(name);
    const prompt = messages
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
      .join('\n');
    const text = JSON.stringify(this.answer(name, prompt));
    const message = new AIMessage({
      content: text,
      usage_metadata: { input_tokens: IN, output_tokens: OUT, total_tokens: IN + OUT },
    });
    return { generations: [{ text, message }], llmOutput: {} };
  }
  withStructuredOutput(_schema: unknown, options?: { name?: string }): any {
    return RunnableLambda.from(async (messages: BaseMessage[], config) => {
      const raw = await this.invoke(messages, { ...config, fakeCall: options?.name } as any);
      return { raw, parsed: JSON.parse(raw.content as string) };
    });
  }
}

/** The answers for a suite's gold model, by the name of the structured call. */
export function goldAnswers(gold: () => any) {
  /** A metric as `propose_metrics` returns it: columns named `dataset.field`, as its prompt asks. */
  const metric = (name: string, expression: string, dataset: string) => ({
    name,
    expression,
    datasets: [dataset],
    description: name.replace(/_/g, ' '),
    question: `What is the ${name.replace(/_/g, ' ')}?`,
    synonyms: [],
  });

  function answer(call: string, prompt: string): unknown {
    const def: { datasets: any[] } = gold().semantic_model[0];
    if (call === 'describe_dataset') {
      const name = /^Table: (?:\w+\.)?(\w+)$/m.exec(prompt)![1];
      const dataset = def.datasets.find((d) => d.name === name)!;
      return {
        dataset: {
          name,
          label: name,
          description: dataset.description,
          synonyms: [],
          instructions: null,
        },
        fields: (dataset.fields ?? []).map((f: any) => ({
          name: f.name,
          label: f.name,
          description: f.description,
          is_time: f.dimension?.is_time === true,
          synonyms: [],
        })),
      };
    }
    // SMQ.7: declared foreign keys are always kept and proven; the fake picks
    // no other candidate (so the undeclared manager join is missed) and
    // proposes one wrong join, which the proof rejects.
    if (call === 'generate_relationships') {
      return {
        selected_candidate_ids: [],
        proposed_relationships: [
          {
            from: 'orders',
            from_columns: ['store_id'],
            to: 'employees',
            to_columns: ['employee_id'],
          },
        ],
        model_metrics: [],
        model_ai_context: null,
      };
    }
    if (call === 'suggest_domains')
      return { domains: [], unassigned: def.datasets.map((d) => d.name) };
    if (call === 'propose_metrics') {
      return {
        metrics: [
          // Gold's gross_revenue and units_sold by result: every quantity is positive
          metric(
            'gross_revenue',
            'SUM(CASE WHEN order_items.quantity > 0 THEN order_items.line_total ELSE 0 END)',
            'order_items'
          ),
          metric(
            'units',
            'SUM(CASE WHEN order_items.quantity > 0 THEN order_items.quantity ELSE 0 END)',
            'order_items'
          ),
          // Wrong: no gold metric has this value
          metric(
            'average_stock',
            'AVG(CASE WHEN inventory.units_on_hand > 0 THEN inventory.units_on_hand END)',
            'inventory'
          ),
          // A default aggregation, not a metric (SMQ.8)
          metric('line_quantity', 'SUM(order_items.quantity)', 'order_items'),
        ],
      };
    }
    // SMQ.9: the verify_model reviewer finds nothing (no repair pass)
    if (call === 'verify_model') return { findings: [] };
    throw new Error(`Unexpected model call: ${call}`);
  }

  return answer;
}
