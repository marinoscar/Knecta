/**
 * The network edge of OpenAI for the AI usage proof (#1000): `fetch` to
 * api.openai.com is answered here, so the real clients, providers and recorder
 * read real response bodies. Each answered call is noted with the token counts
 * the response stated. Other hosts go to the real `fetch`. A chat call is a
 * Responses request, as of provider type `openai` (#1562).
 */
import { json, sse } from './openai-wire';

export interface FakeCall {
  kind: 'chat' | 'embedding';
  /** The structured output asked for, `text`, or `embedding`. */
  name: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  embeddingTokens: number;
  totalTokens: number;
}

export interface Gate {
  /** A chat call is waiting. */
  reached: Promise<void>;
  /** Chat calls that have arrived while the gate was closed. */
  waiting: () => number;
  release: () => void;
}

export class FakeOpenAi {
  readonly calls: FakeCall[] = [];
  promptsWithMarker = 0;
  answersWithMarker = 0;
  private realFetch?: typeof fetch;
  private gate: { open: Promise<void>; arrived: () => void; count: number } | null = null;
  private sent = 0;

  constructor(private readonly marker: string) {}

  install(): void {
    const real = (this.realFetch = globalThis.fetch);
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(typeof input === 'string' ? input : (input.url ?? input.href));
      if (url.hostname !== 'api.openai.com') return real(input, init);
      return this.answer(url.pathname, JSON.parse(String(init?.body ?? '{}')));
    }) as typeof fetch;
  }

  uninstall(): void {
    if (this.realFetch) globalThis.fetch = this.realFetch;
  }

  /** Holds every chat call from now on until `release`. */
  hold(): Gate {
    let release!: () => void;
    let arrived!: () => void;
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    const state = { open: new Promise<void>((resolve) => (release = resolve)), arrived, count: 0 };
    this.gate = state;
    return {
      reached,
      waiting: () => state.count,
      release: () => {
        this.gate = null;
        release();
      },
    };
  }

  /** Lets work that ends after its response write its last row. */
  async idle(): Promise<void> {
    let seen = -1;
    while (seen !== this.calls.length) {
      seen = this.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  private async answer(path: string, body: any): Promise<Response> {
    if (JSON.stringify(body).includes(this.marker)) this.promptsWithMarker += 1;
    if (path.endsWith('/embeddings')) return this.embeddings(body);
    if (!path.endsWith('/responses')) return json({ error: { message: `The fake does not know ${path}` } }, 404);
    const held = this.gate;
    if (held) {
      held.count += 1;
      held.arrived();
      await held.open;
    }
    return this.chat(body);
  }

  private embeddings(body: any): Response {
    const inputs: unknown[] = Array.isArray(body.input) ? body.input : [body.input];
    const tokens = 200 + 3 * inputs.length + (this.sent += 1);
    this.calls.push({
      kind: 'embedding',
      name: 'embedding',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      embeddingTokens: tokens,
      totalTokens: tokens,
    });
    const data = inputs.map((text, index) => {
      const vector = Float32Array.from({ length: 1536 }, (_, i) => ((String(text).length + i) % 13) / 13 + 0.01);
      const embedding = body.encoding_format === 'base64' ? Buffer.from(vector.buffer).toString('base64') : Array.from(vector);
      return { object: 'embedding', index, embedding };
    });
    return json({ object: 'list', model: body.model, data, usage: { prompt_tokens: tokens, total_tokens: tokens } });
  }

  private chat(body: any): Response {
    const format = body.text?.format?.type === 'json_schema' ? body.text.format : undefined;
    const forced = body.tool_choice?.name;
    const tool = forced ? body.tools.find((t: any) => t.name === forced) : undefined;
    const name: string = format?.name ?? forced ?? 'text';

    const n = (this.sent += 1);
    const prompt = 900 + 7 * n;
    const cached = 40 + n;
    const completion = 120 + 3 * n;
    const reasoning = 11 + n;
    this.calls.push({
      kind: 'chat',
      name,
      inputTokens: prompt - cached,
      cachedInputTokens: cached,
      outputTokens: completion - reasoning,
      reasoningTokens: reasoning,
      embeddingTokens: 0,
      totalTokens: prompt + completion,
    });
    const usage = {
      input_tokens: prompt,
      output_tokens: completion,
      total_tokens: prompt + completion,
      input_tokens_details: { cached_tokens: cached },
      output_tokens_details: { reasoning_tokens: reasoning },
    };

    const schema = format?.schema ?? tool?.parameters;
    const structured = schema ? JSON.stringify(this.structured(name, schema)) : null;
    const text = structured ?? `There are 3 customers. ${this.marker}`;
    if (text.includes(this.marker)) this.answersWithMarker += 1;
    const item =
      tool && !format
        ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, name: forced, arguments: text, status: 'completed' }
        : { type: 'message', id: `msg_${n}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
    const reply = {
      id: `resp_${n}`,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      model: body.model,
      status: 'completed',
      error: null,
      incomplete_details: null,
      output: [item],
      usage,
    };
    if (!body.stream) return json(reply);

    const part =
      item.type === 'function_call'
        ? [
            { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
            { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: text },
          ]
        : [
            { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
            { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: text },
          ];
    return sse([{ type: 'response.created', response: { ...reply, status: 'in_progress', output: [], usage: null } }, ...part, { type: 'response.completed', response: reply }]);
  }

  private structured(name: string, schema: any): unknown {
    const value = this.fill(schema, schema) as any;
    // A question the router answers with one query of its own
    if (value && typeof value === 'object' && 'route' in value) {
      value.route = 'simple';
      value.ambiguities = [];
      value.clarificationQuestions = [];
      value.followUpOf = null;
      if ('requiredConcepts' in value) value.requiredConcepts = [];
      value.query = {
        sql: 'SELECT count(*) AS n FROM customers',
        description: `Count of customers ${this.marker}`,
        datasetsUsed: ['customers'],
        relationshipsUsed: [],
        measureDatasets: ['customers'],
        groupByColumns: [],
        expectedColumns: ['n'],
        reconcileSql: null,
        chart: null,
        assumptions: [],
        timeWindow: null,
        filters: [],
      };
    }
    return value;
  }

  /** The smallest document of a JSON schema, with the marker in its texts. */
  private fill(schema: any, root: any): unknown {
    if (!schema) return null;
    if (schema.$ref) return this.fill(schema.$ref.slice(2).split('/').reduce((node: any, key: string) => node[key], root), root);
    const options = schema.anyOf ?? schema.oneOf;
    if (options) return this.fill(options.find((o: any) => o.type !== 'null'), root);
    if (schema.enum) return schema.enum[0];
    if ('const' in schema) return schema.const;
    const type = Array.isArray(schema.type) ? schema.type.find((t: string) => t !== 'null') : schema.type;
    if (type === 'object') {
      return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, value]) => [key, this.fill(value, root)]));
    }
    if (type === 'array') return Array.from({ length: schema.minItems ?? 0 }, () => this.fill(schema.items, root));
    if (type === 'string') return `Text ${this.marker}`.slice(0, schema.maxLength ?? 100);
    if (type === 'number' || type === 'integer') return schema.minimum ?? 0;
    if (type === 'boolean') return false;
    return null;
  }
}
