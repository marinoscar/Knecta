/**
 * The relationship step with an OpenAI model (#946): the real client builds the
 * request and only `fetch` is faked. Before the fix the client refused the
 * schema, so the step asked again in plain text, with no `response_format`.
 */
import { Logger } from '@nestjs/common';
import { ChatOpenAI } from '@langchain/openai';
import { createGenerateRelationshipsNode } from '../nodes/generate-relationships';
import { CrossSourceSelectionSchema } from '../relationships/cross-source/selection';
import { RelationshipSelectionSchema } from '../relationships/relationship-proposals';
import type { AgentStateType } from '../state';

const dataset = (name: string, columns: string[]) => ({
  name,
  source: `mydb.public.${name}`,
  primary_key: ['id'],
  fields: columns.map((column) => ({ name: column })),
});

const state = {
  datasets: [dataset('orders', ['id', 'customer_id']), dataset('customers', ['id'])],
  relationshipCandidates: [
    {
      fromSchema: 'public',
      fromTable: 'orders',
      fromColumns: ['customer_id'],
      toSchema: 'public',
      toTable: 'customers',
      toColumns: ['id'],
      source: 'naming_pattern',
    },
  ],
  sources: [],
  junctionTables: [],
  modelName: 'Shop',
  instructions: null,
  osiSpecText: '',
  tokensUsed: { prompt: 0, completion: 0, total: 0 },
} as unknown as AgentStateType;

describe('generate relationships with OpenAI', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends one request with response_format and reads the null fields', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const bodies: any[] = [];
    const fakeFetch = async (_url: unknown, init?: { body?: unknown }) => {
      bodies.push(JSON.parse(String(init?.body)));
      const content = JSON.stringify({ selected_candidate_ids: ['c1'], proposed_relationships: null, model_ai_context: null });
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          object: 'chat.completion',
          created: 0,
          model: 'gpt-4.1',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, refusal: null } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const llm = new ChatOpenAI({
      apiKey: 'test-key',
      model: 'gpt-4.1',
      maxRetries: 0,
      configuration: { fetch: fakeFetch as typeof fetch },
    });

    const result = await createGenerateRelationshipsNode(llm, () => undefined)(state);

    expect(bodies).toHaveLength(1);
    expect(bodies[0].response_format).toMatchObject({
      type: 'json_schema',
      json_schema: { name: 'generate_relationships', strict: true },
    });
    expect(warn).not.toHaveBeenCalled();
    expect(result.relationshipProposals).toEqual([expect.objectContaining({ id: 'c1', from: 'orders', to: 'customers' })]);
    expect(result.modelAiContext).toBeNull();
    expect(result.relationshipDetail).toMatchObject({ retried: false, selectionFailed: false });
  });
});

describe('RelationshipSelectionSchema reads nothing as the default', () => {
  const empty = { selected_candidate_ids: [], proposed_relationships: [], model_ai_context: null };

  it.each([
    ['missing', {}],
    ['null', { selected_candidate_ids: null, proposed_relationships: null, model_ai_context: null }],
    ['a context of nulls', { model_ai_context: { instructions: null, synonyms: null } }],
    ['an empty context', { model_ai_context: {} }],
  ])('%s', (_case, answer) => {
    expect(RelationshipSelectionSchema.parse(answer)).toEqual(empty);
  });

  it.each([
    [{ instructions: 'Use net amounts', synonyms: null }, { instructions: 'Use net amounts' }],
    [{ synonyms: ['sales'] }, { synonyms: ['sales'] }],
  ])('leaves a null or missing property of the context out: %j', (given, read) => {
    expect(RelationshipSelectionSchema.parse({ model_ai_context: given }).model_ai_context).toStrictEqual(read);
  });

  it.each([
    ['empty', {}],
    [
      'filled',
      {
        selected_candidate_ids: ['c1'],
        proposed_relationships: [{ from: 'orders', from_columns: ['customer_id'], to: 'customers', to_columns: ['id'] }],
        model_ai_context: { instructions: 'Use net amounts', synonyms: null },
      },
    ],
  ])('parses its own result to the same value (%s)', (_case, answer) => {
    const once = RelationshipSelectionSchema.parse(answer);

    expect(RelationshipSelectionSchema.parse(once)).toStrictEqual(once);
  });
});

describe('CrossSourceSelectionSchema reads nothing as the default', () => {
  const empty = { context_links: [], context_exclusions: [], proposed_relationships: [] };

  it.each([
    ['missing', {}],
    ['null', { context_links: null, context_exclusions: null, proposed_relationships: null }],
    ['partly null', { context_links: [], context_exclusions: null }],
  ])('%s', (_case, answer) => {
    expect(CrossSourceSelectionSchema.parse(answer)).toEqual(empty);
  });

  it('reads missing and null columns of a pair as none', () => {
    const read = CrossSourceSelectionSchema.parse({
      context_exclusions: [{ from: 'orders', from_columns: null, to: 'tickets' }],
    });

    expect(read.context_exclusions).toEqual([{ from: 'orders', from_columns: [], to: 'tickets', to_columns: [] }]);
  });

  it('parses its own result to the same value', () => {
    const once = CrossSourceSelectionSchema.parse({
      context_links: [{ from: 'orders', from_columns: ['customer_id'], to: 'tickets', to_columns: null }],
    });

    expect(CrossSourceSelectionSchema.parse(once)).toStrictEqual(once);
  });
});
