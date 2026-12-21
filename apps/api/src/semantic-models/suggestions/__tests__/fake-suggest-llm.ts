/**
 * A chat model stand-in for the SMS.2 suggestion tests: `withStructuredOutput`
 * answers with what `answer(prompt)` returns (as a tool call, with token
 * usage), and records every prompt and every schema name. No network.
 */
export interface FakeSuggestLlm {
  llm: any;
  prompts: string[];
  names: string[];
}

export function fakeSuggestLlm(answer: (prompt: string) => unknown, opts: { throws?: boolean } = {}): FakeSuggestLlm {
  const prompts: string[] = [];
  const names: string[] = [];
  const llm = {
    withStructuredOutput: (_schema: unknown, o: { name?: string } = {}) => ({
      invoke: async (messages: Array<{ content: string }>) => {
        const prompt = String(messages[0]?.content ?? '');
        prompts.push(prompt);
        names.push(o.name ?? '');
        if (opts.throws) throw new Error('provider unavailable');
        const parsed = answer(prompt);
        return {
          parsed,
          raw: {
            content: '',
            tool_calls: [{ name: o.name ?? 'answer', args: parsed }],
            usage_metadata: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
          },
        };
      },
    }),
    invoke: async () => {
      throw new Error('fake model: plain invoke not supported');
    },
  };
  return { llm, prompts, names };
}

export const grounded = (text: string, reason = 'Expanded abbreviation of the name') => ({ text, kind: 'grounded', reason });
export const creative = (text: string, reason = 'Plausible business term, not shown by the evidence') => ({ text, kind: 'creative', reason });
