/**
 * Recorded model answers for the generation replay (SMQ.10, #318), and the
 * chat model stand-ins that replay or record them. The generation graph
 * calls the model four ways: `describe_dataset` (structured, one call per
 * table), `generate_relationships` (structured, one call), `propose_metrics`
 * (structured, one call), the quality review `verify_model` (structured,
 * ReviewerOutputSchema) and, only when a finding carries a suggested fix,
 * `repair_model` (structured, RepairOutputSchema). The replay answers each
 * from the file; a call the file has no answer for throws, so a
 * change to the graph that adds or renames a call fails the spec loudly.
 */
import * as fs from 'fs';
import * as path from 'path';

export interface RecordedAnswers {
  format: 1;
  /**
   * `hand_recorded_stub`: written by hand to be consistent with the fixture
   * schema, not produced by a model. `model`: captured from a real model
   * (`record.ts`).
   */
  source: 'hand_recorded_stub' | 'model';
  note: string;
  suite: { key: string; version: number };
  recordedWith?: { provider: string; model: string; at: string };
  /** One `describe_dataset` answer per table name. */
  describe: Record<string, unknown>;
  relationships: unknown;
  metrics: unknown;
  /** The `verify_model` answer, in the ReviewerOutputSchema shape (`{ findings: [...] }`). */
  review: unknown;
  /** The `repair_model` answer (RepairOutputSchema), only recorded when a repair call happened. */
  repair?: unknown;
  /**
   * The `suggest_domains` answer (SuggestDomainsOutputSchema, SMQ.19). Answers
   * recorded before SMQ.19 have none: the replay then answers "no domain",
   * which is a valid answer.
   */
  domains?: unknown;
}

export const ANSWERS_PATH = path.join(__dirname, 'answers', 'knecta-fixture.json');

export function loadAnswers(file = ANSWERS_PATH): RecordedAnswers {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as RecordedAnswers;
}

const usage = { usage_metadata: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };

function promptOf(messages: Array<{ content: unknown }>): string {
  return messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
}

/** The table a `describe_dataset` prompt is about (`Table: schema.table`). */
export function describedTable(prompt: string): string | null {
  return /^Table: (?:[\w"]+\.)*"?(\w+)"?\s*$/m.exec(prompt)?.[1] ?? null;
}

/** A chat model that answers from recorded answers. `calls` counts the calls per kind. */
export function replayModel(answers: RecordedAnswers) {
  const calls: Record<string, number> = {};
  const count = (k: string) => (calls[k] = (calls[k] ?? 0) + 1);
  const model: any = {
    calls,
    bind: () => model,
    invoke: async () => {
      count('(plain invoke)');
      throw new Error('No recorded answer for a plain-text model call');
    },
    withStructuredOutput: (_schema: unknown, opts?: { name?: string }) => ({
      invoke: async (messages: Array<{ content: unknown }>) => {
        const name = opts?.name ?? '(unnamed)';
        count(name);
        let parsed: unknown;
        if (name === 'describe_dataset') {
          const table = describedTable(promptOf(messages));
          parsed = table ? answers.describe[table] : undefined;
          if (parsed === undefined) throw new Error(`No recorded describe_dataset answer for table ${table ?? '(unknown)'}`);
        } else if (name === 'generate_relationships') {
          parsed = answers.relationships;
        } else if (name === 'propose_metrics') {
          parsed = answers.metrics;
        } else if (name === 'verify_model') {
          parsed = answers.review;
          if (parsed === undefined) throw new Error('No recorded verify_model answer');
        } else if (name === 'repair_model') {
          parsed = answers.repair;
          if (parsed === undefined) throw new Error('No recorded repair_model answer, but the graph called repair_model');
        } else if (name === 'suggest_domains') {
          parsed = answers.domains ?? { domains: [], unassigned: [] };
        } else {
          throw new Error(`No recorded answer for the structured call ${name}`);
        }
        return { parsed: JSON.parse(JSON.stringify(parsed)), raw: { content: '', ...usage } };
      },
    }),
  };
  return model;
}

/**
 * Wraps a real chat model and captures its answers in the recorded shape
 * (`record.ts`). Answers pass through unchanged.
 */
export function recordingModel(real: any, sink: Partial<RecordedAnswers> & { describe: Record<string, unknown> }) {
  const wrap = (inner: any): any => ({
    bind: (args: unknown) => wrap(inner.bind(args)),
    invoke: (messages: unknown) => inner.invoke(messages),
    withStructuredOutput: (schema: unknown, opts?: { name?: string }) => {
      const structured = inner.withStructuredOutput(schema, opts);
      return {
        invoke: async (messages: Array<{ content: unknown }>) => {
          const res = await structured.invoke(messages);
          if (opts?.name === 'describe_dataset') {
            const table = describedTable(promptOf(messages));
            if (table) sink.describe[table] = res.parsed;
          } else if (opts?.name === 'generate_relationships') sink.relationships = res.parsed;
          else if (opts?.name === 'propose_metrics') sink.metrics = res.parsed;
          else if (opts?.name === 'verify_model') sink.review = res.parsed;
          else if (opts?.name === 'repair_model') sink.repair = res.parsed;
          else if (opts?.name === 'suggest_domains') sink.domains = res.parsed;
          return res;
        },
      };
    },
  });
  return wrap(real);
}
