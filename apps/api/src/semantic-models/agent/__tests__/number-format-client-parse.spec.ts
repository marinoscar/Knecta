/**
 * #1490 and #1556: a missing or wrong `number_format` or field `instructions` never fails a call. The answer goes
 * through the real LangChain clients here (only the HTTP transport is stubbed),
 * because the OpenAI client parses a strict reply with the schema it was given,
 * before any code of ours reads it.
 */
import { ChatAnthropic } from '@langchain/anthropic';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import { DraftMetricsOutputSchema, finalizeMetricDraft } from '../../drafts/metric-draft';
import { DescribeFieldSchema, DescribeOutputSchema, validateDescribeAnswer } from '../describe/describe-output';
import { invokeDescribe } from '../describe/describe-table';
import { ProposedMetricSchema, ProposeMetricsOutputSchema, sanitiseProposedMetrics } from '../metrics/propose-metrics-output';
import { invokeProposeMetrics } from '../nodes/propose-metrics';
import { invokeStructured } from '../nodes/verify-model';
import { acceptProposedFormat, NumberFormatProposalSchema } from '../osi/number-format-proposal';

type Body = Record<string, any>;

function transport(reply: (body: Body) => object) {
  const bodies: Body[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    return new Response(JSON.stringify(reply(body)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { bodies, fetch: fetch as typeof globalThis.fetch };
}

function openAi(model: string, answer: unknown) {
  const { bodies, fetch } = transport((body) => {
    const text = JSON.stringify(answer);
    const message = body.tools
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: text } }],
        }
      : { role: 'assistant', content: text };
    return {
      id: 'c1',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message, finish_reason: body.tools ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
  });
  const llm = new ChatOpenAI({ apiKey: 'test', model, maxRetries: 0, configuration: { fetch } });
  return { llm: llm as unknown as BaseChatModel, bodies };
}

function anthropic(answer: unknown) {
  const { bodies, fetch } = transport((body) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-test',
    content: [{ type: 'tool_use', id: 'toolu_1', name: body.tools[0].name, input: answer }],
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }));
  const llm = new ChatAnthropic({ apiKey: 'test', model: 'claude-test', maxRetries: 0, clientOptions: { fetch } });
  return { llm: llm as unknown as BaseChatModel, bodies };
}

const PATHS = [
  ['OpenAI strict json_schema', (answer: unknown) => openAi('gpt-5', answer)],
  ['OpenAI tool call', (answer: unknown) => openAi('gpt-4', answer)],
  ['Anthropic tool call', anthropic],
] as const;

const VALID = { kind: 'amount', decimals: 2, currency: null, percent_scale: null, unit: null };
const BROKEN: [string, Record<string, unknown>][] = [
  ['the key is absent', {}],
  ['the kind is unknown', { number_format: { ...VALID, kind: 'money' } }],
  ['it is of the wrong type', { number_format: 'two decimals' }],
  ['a part is of the wrong type', { number_format: { ...VALID, decimals: '2' } }],
  ['a key inside it is absent', { number_format: { kind: 'amount' } }],
];

const describeAnswer = (format: Record<string, unknown>) => ({
  dataset: { name: 'orders', label: 'Orders', description: null, synonyms: [], instructions: null },
  fields: [{ name: 'amount', label: 'Amount', description: null, is_time: false, synonyms: [], ...format }],
});
const metric = (format: Record<string, unknown>) => ({
  name: 'revenue',
  expression: 'SUM(orders.amount)',
  description: null,
  question: 'What is the revenue?',
  datasets: ['orders'],
  synonyms: [],
  ...format,
});
const DOC = {
  semantic_model: [
    {
      name: 'm',
      datasets: [
        {
          name: 'orders',
          source: 'db.public.orders',
          fields: [{ name: 'amount', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'amount' }] } }],
        },
      ],
    },
  ],
};
const accept = (proposed: unknown) => acceptProposedFormat(proposed, { context: '', texts: ['amount'], numeric: true });

describe.each(PATHS)('number_format through %s', (_path, client) => {
  it.each(BROKEN)('describe keeps the field when %s', async (_case, format) => {
    const { llm, bodies } = client(describeAnswer(format));

    const { candidate } = await invokeDescribe(llm, 'describe');

    const read = validateDescribeAnswer(candidate, ['amount']);
    expect(read.ok && read.value.fields.map((f) => f.name)).toEqual(['amount']);
    expect(bodies).toHaveLength(1);
  });

  it.each(BROKEN)('proposing metrics keeps the metric when %s', async (_case, format) => {
    const { llm, bodies } = client({ metrics: [metric(format)] });

    const { candidate } = await invokeProposeMetrics(llm, 'propose');

    const read = sanitiseProposedMetrics(candidate, 5, [], accept);
    expect(read).toMatchObject({ ok: true, dropped: 0, metrics: [{ name: 'revenue' }] });
    expect(read.ok && read.metrics[0].numberFormat).toBeUndefined();
    // A wrong value still reaches the code that counts it; an absent one is nothing
    expect(read.ok && read.numberFormatsDropped).toBe('number_format' in format ? 1 : 0);
    expect(bodies).toHaveLength(1);
  });

  it.each(BROKEN)('the metric draft keeps its draft when %s', async (_case, format) => {
    const { llm, bodies } = client({ metrics: [{ ...metric(format), label: 'Revenue' }] });

    const { candidate } = await invokeStructured(llm, DraftMetricsOutputSchema, 'draft_metric', 'draft');

    const result = finalizeMetricDraft(candidate, { doc: DOC, form: null, takenNames: [] });
    expect(result?.drafts).toHaveLength(1);
    expect(result?.dropped).toEqual([]);
    expect(bodies).toHaveLength(1);
  });

  it('reads a valid format', async () => {
    const { llm } = client({ metrics: [metric({ number_format: VALID })] });

    const { candidate } = await invokeProposeMetrics(llm, 'propose');

    expect(sanitiseProposedMetrics(candidate, 5, [], accept)).toMatchObject({
      ok: true,
      metrics: [{ numberFormat: { kind: 'amount', decimals: 2 } }],
    });
  });

  it('sends the schema a plain nullable, required number_format gives', async () => {
    const plain = { number_format: NumberFormatProposalSchema };
    const pairs: [string, z.ZodTypeAny, z.ZodTypeAny][] = [
      [
        'describe_dataset',
        DescribeOutputSchema,
        DescribeOutputSchema.extend({ fields: z.array(DescribeFieldSchema.extend(plain)) }),
      ],
      [
        'propose_metrics',
        ProposeMetricsOutputSchema,
        ProposeMetricsOutputSchema.extend({
          metrics: z.array(ProposedMetricSchema.extend(plain)).describe('Business metrics; an empty list is a valid answer'),
        }),
      ],
      [
        'draft_metric',
        DraftMetricsOutputSchema,
        z.object({
          metrics: z
            .array(
              ProposedMetricSchema.extend({
                ...plain,
                label: z.string().max(200).nullable().describe('Short display name in plain words'),
              }),
            )
            .describe('The metric that was asked for; an empty list when the data does not hold it'),
        }),
      ],
    ];
    for (const [name, schema, expected] of pairs) {
      const { llm, bodies } = client({});
      for (const s of [schema, expected]) await invokeStructured(llm, s, name, 'x').catch(() => undefined);

      const sent = bodies.map((b) => b.response_format ?? b.tools);
      expect(sent[0]).toEqual(sent[1]);
      expect(JSON.stringify(sent[0])).toMatch(/"required":\[[^\]]*"number_format"/);
    }
  });
});

describe.each(PATHS)('field instructions through %s', (_path, client) => {
  it.each([
    ['the key is absent', {}],
    ['it is null', { instructions: null }],
    ['it is of the wrong type', { instructions: 42 }],
    ['it is a list', { instructions: ['US', 'USA'] }],
    ['it is too long', { instructions: 'x'.repeat(501) }],
    ['it is valid', { instructions: 'Include US and USA.' }],
  ] as [string, Record<string, unknown>][])('describe keeps the field when %s', async (_case, extra) => {
    const { llm, bodies } = client(describeAnswer({ number_format: null, ...extra }));

    const { candidate } = await invokeDescribe(llm, 'describe');

    const read = validateDescribeAnswer(candidate, ['amount']);
    expect(read.ok && read.value.fields.map((f) => f.name)).toEqual(['amount']);
    // What the model sent still reaches the code that decides on it
    expect(read.ok && read.value.fields[0].instructions).toEqual(extra.instructions);
    expect(bodies).toHaveLength(1);
  });

  it('sends the schema a plain nullable, required instructions gives', async () => {
    const instructions = z.string().nullable().describe(DescribeFieldSchema.shape.instructions.description!);
    const expected = DescribeOutputSchema.extend({ fields: z.array(DescribeFieldSchema.extend({ instructions })) });
    const { llm, bodies } = client({});

    for (const s of [DescribeOutputSchema, expected]) await invokeStructured(llm, s, 'describe_dataset', 'x').catch(() => undefined);

    const sent = bodies.map((b) => b.response_format ?? b.tools);
    expect(sent[0]).toEqual(sent[1]);
    expect(JSON.stringify(sent[0])).toMatch(/"required":\[[^\]]*"instructions"/);
  });
});
