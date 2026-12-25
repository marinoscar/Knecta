/**
 * The fake chat model of the Data Agent end-to-end specs (#450): a Standard
 * answer and every stage of a Deep research run, with calls that a test can
 * hold at a gate. Used by `research-e2e.pg` and `long-running/`.
 */
// Not `expect`: `long-running/` uses this model in a process without Jest
import { deepStrictEqual } from 'assert';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, AIMessageChunk, type BaseMessage } from '@langchain/core/messages';
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs';
import { RunnableLambda } from '@langchain/core/runnables';

const textOf = (m: BaseMessage) =>
  typeof m.content === 'string' ? m.content : JSON.stringify(m.content);

/** A one-shot gate: `entered` resolves when the model reaches it, `release()` lets the call go on. */
export interface Gate {
  entered: Promise<void>;
  release: () => void;
}

function newGate(): { gate: Gate; held: { entered: () => void; wait: Promise<void> } } {
  let entered!: () => void;
  let release!: () => void;
  const enteredPromise = new Promise<void>((r) => (entered = r));
  const wait = new Promise<void>((r) => (release = r));
  return { gate: { entered: enteredPromise, release }, held: { entered, wait } };
}

export const PARTIAL_ANSWER = 'The first part of the answer.';

// The turns of the investigation loop (#859). A join no relationship declares:
const INVENTED_JOIN = 'SELECT COUNT(*) AS n FROM knecta_bench.customers c JOIN knecta_bench.products p ON p.id = c.id';
export const PROBE_SQL = 'SELECT COUNT(*) AS n FROM knecta_bench.customers';
export const PROBE_PURPOSE = 'Look at the size of the table marker';

/**
 * A deterministic chat model that answers every stage of a Deep research run:
 * - the scope tool loop (`bindTools`): one turn that reads three concepts with
 *   `get_concept`, then a turn with no tool call;
 * - the investigation loop (`bindTools` with `submit`): one probe, one submit
 *   with an invented join, then the submit with the pack's reference SQL;
 * - the brief (structured, schema has `subQuestions`): two sub-questions whose
 *   texts are the pack's questions, so the sub-run SQL is the pack's reference SQL;
 * - the sub-run router (structured, schema has `route`): `simple` with that SQL;
 * - the reflection (structured, schema has `decision`): `continue`, optionally
 *   held at a gate (the "Answer now" test trips the abort signal while it waits);
 * - the report (plain text, streamed): the slot ids of every answered finding.
 * It counts calls and spends no token.
 */
export class FakeResearchLlm extends BaseChatModel {
  calls = 0;
  /** Per stage: how many calls the model answered. */
  readonly stages: Record<string, number> = {};
  private reflectGate: { entered: () => void; wait: Promise<void> } | null = null;
  private reportGate: { entered: () => void; wait: Promise<void> } | null = null;
  private routerGate: { entered: () => void; wait: Promise<void> } | null = null;
  private streamGate: { entered: () => void; wait: Promise<void> } | null = null;

  constructor(
    private readonly sqlFor: (subQuestion: string) => string | null,
    private readonly subQuestions: Array<{ id: string; text: string; concepts: string[] }>,
    private readonly usedBy: (sql: string) => { datasets: string[]; relationships: string[] }
  ) {
    super({});
  }

  _llmType(): string {
    return 'fake-research';
  }

  /** The next reflection call waits until `release()`. */
  holdNextReflection(): Gate {
    const { gate, held } = newGate();
    this.reflectGate = held;
    return gate;
  }

  /** The next report call waits until `release()`. */
  holdNextReport(): Gate {
    const { gate, held } = newGate();
    this.reportGate = held;
    return gate;
  }

  /** The next sub-run or Standard router call waits until `release()`. */
  holdNextRouter(): Gate {
    const { gate, held } = newGate();
    this.routerGate = held;
    return gate;
  }

  /** The next streamed text waits after its first piece until `release()`. */
  holdNextStream(): Gate {
    const { gate, held } = newGate();
    this.streamGate = held;
    return gate;
  }

  async *_streamResponseChunks(messages: BaseMessage[]): AsyncGenerator<ChatGenerationChunk> {
    const held = this.streamGate;
    this.streamGate = null;
    const { generations } = await this._generate(messages);
    const text = held ? PARTIAL_ANSWER : generations[0].text;
    yield new ChatGenerationChunk({
      text,
      message: new AIMessageChunk({ content: text, usage_metadata: this.usage() }),
    });
    if (held) {
      held.entered();
      await held.wait;
      yield new ChatGenerationChunk({
        text: ' never read',
        message: new AIMessageChunk({ content: ' never read' }),
      });
    }
  }

  private count(stage: string) {
    this.calls += 1;
    this.stages[stage] = (this.stages[stage] ?? 0) + 1;
  }

  private usage() {
    return { input_tokens: 500, output_tokens: 100, total_tokens: 600 };
  }

  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const system = messages.find((m) => m._getType() === 'system');
    const systemText = system ? textOf(system) : '';
    let text = 'Done.';
    if (systemText.includes('You write the final report of a research run')) {
      this.count('report');
      const gate = this.reportGate;
      if (gate) {
        this.reportGate = null;
        gate.entered();
        await gate.wait;
      }
      text = this.reportText(systemText);
    } else {
      this.count('text');
    }
    const message = new AIMessage({ content: text, usage_metadata: this.usage() });
    return { generations: [{ text, message }], llmOutput: {} };
  }

  /**
   * The report: a paragraph for each finding the prompt marks as having a
   * result, citing the finding's slot id. No figure is typed by the model.
   */
  private reportText(prompt: string): string {
    const answered: string[] = [];
    for (const m of prompt.matchAll(/### \[(f\d+)\][^\n]*\nPurpose:[^\n]*\nStatus: ([^\n]*)/g)) {
      if (!m[2].startsWith('not answerable')) answered.push(m[1]);
    }
    const unansweredLeft = !prompt.includes('## Not answered\n- (nothing)');
    const paragraphs = answered.map(
      (id) =>
        `[${id}] The query for this finding returned {{${id}.row_count}} row(s), and the checks on it are reported with the finding.`
    );
    return [
      answered.length
        ? 'The fixture warehouse answers the question; each finding below comes from one checked query.'
        : 'The research found nothing it could answer.',
      '## What we found',
      paragraphs.join('\n\n') || 'No result.',
      '## What we could not answer',
      unansweredLeft ? 'The parts listed above as not answered were not researched.' : 'Nothing.',
      '## Assumptions',
      '- None beyond the ones listed with each finding.',
    ].join('\n\n');
  }

  bindTools(tools: any): any {
    const names = tools.map((t: { name: string }) => t.name).sort();
    if (names.includes('submit')) {
      deepStrictEqual(names, ['probe_sql', 'retrieve', 'submit']);
      return this.investigate();
    }
    // The scope stage binds its four concept tools, nothing else (#848)
    deepStrictEqual(names, ['concept_hierarchy', 'concept_neighbourhood', 'get_concept', 'search_concepts']);
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.count('scope_tools');
      const done = messages.some((m) => m._getType() === 'tool');
      const toolCalls = done
        ? []
        : this.subQuestions
            .flatMap((sq) => sq.concepts)
            .filter((c, i, all) => all.indexOf(c) === i)
            .map((name, i) => ({
              name: 'get_concept',
              args: { name },
              id: `call_${i}`,
              type: 'tool_call' as const,
            }));
      return new AIMessage({
        content: done ? 'Concepts read.' : '',
        tool_calls: toolCalls,
        usage_metadata: this.usage(),
      });
    });
  }

  private investigate() {
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      this.count('investigate');
      const turn = messages.filter((m) => m._getType() === 'tool').length;
      const prompt = messages.map(textOf).join('\n');
      const subQuestion = this.subQuestions.find((sq) => prompt.includes(`## Your sub-question\n\n${sq.text}`))!;
      const submit = (sql: string) => ({ name: 'submit', args: { sql, measures: [], assumptions: [] } });
      const call = [
        { name: 'probe_sql', args: { sql: PROBE_SQL, purpose: PROBE_PURPOSE } },
        submit(INVENTED_JOIN),
        submit(this.sqlFor(subQuestion.text)!.trim()),
      ][turn];
      return new AIMessage({
        content: '',
        tool_calls: [{ ...call, id: `call_${turn}`, type: 'tool_call' as const }],
        usage_metadata: this.usage(),
      });
    });
  }

  withStructuredOutput(schema: any): any {
    const shape = schema?.shape ?? {};
    return RunnableLambda.from(async (messages: BaseMessage[]) => {
      const human = [...messages].reverse().find((m) => m._getType() === 'human');
      const raw = new AIMessage({ content: '', usage_metadata: this.usage() });

      if ('subQuestions' in shape) {
        this.count('brief');
        const concepts = [...new Set(this.subQuestions.flatMap((sq) => sq.concepts))];
        return {
          raw,
          parsed: {
            interpretation: 'Count the customers and the products of each category',
            concepts: concepts.map((name) => ({ name, role: 'entity' })),
            population: null,
            timeScope: null,
            subQuestions: this.subQuestions.map((sq) => ({
              id: sq.id,
              text: sq.text,
              purpose: 'Answer one part of the question',
              dependsOn: [],
              concepts: sq.concepts,
            })),
            noData: [],
            assumptions: [],
            alternatives: [],
          },
        };
      }

      if ('decision' in shape) {
        this.count('reflect');
        const gate = this.reflectGate;
        if (gate) {
          this.reflectGate = null;
          gate.entered();
          await gate.wait;
        }
        return {
          raw,
          parsed: {
            decision: 'continue',
            reason: 'The plan answers the question',
            add: [],
            drop: [],
          },
        };
      }

      this.count('sql');
      const routerGate = 'route' in shape ? this.routerGate : null;
      if (routerGate) {
        this.routerGate = null;
        routerGate.entered();
        await routerGate.wait;
      }
      const sql = this.sqlFor(human ? textOf(human).trim() : '');
      const used = this.usedBy(sql ?? 'SELECT 0');
      const query = {
        sql: sql ?? 'SELECT 0 AS unknown_question',
        description: 'Answer from the reference query',
        datasetsUsed: used.datasets,
        relationshipsUsed: used.relationships,
        measureDatasets: [],
        groupByColumns: [],
        expectedColumns: [],
        reconcileSql: null,
        chart: null,
        assumptions: [],
        timeWindow: null,
        filters: [],
      };
      if ('route' in shape) {
        return {
          raw,
          parsed: {
            route: 'simple',
            intent: 'Answer the sub-question',
            ambiguities: [],
            confidenceLevel: 'high',
            clarificationQuestions: [],
            followUpOf: null,
            query,
            requiredConcepts: [],
            requirements: [],
          },
        };
      }
      return { raw, parsed: query };
    });
  }
}
