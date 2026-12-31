import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import { ChatResult } from '@langchain/core/outputs';
import type { ColumnProfile, TableProfile } from '../../profile/table-profile';
import { columnKind } from '../../../../discovery/table-profile-sql';
import {
  ALL_EMPTY_DESCRIPTION,
  buildDataset,
  countFieldsWithoutSynonyms,
  MAX_SYNONYMS,
  humanizeName,
  sanitizeSynonyms,
  validateDescribeAnswer,
} from '../describe-output';
import { describeTable } from '../describe-table';
import { createDescribeDatasetsNode } from '../../nodes/describe-datasets';
import { NO_PROGRESS } from '../../run-progress';
import { oneSource } from '../../__tests__/helpers/generation-stubs';
import { checkOssieDocument } from '../../osi/ossie-document';
import { knectaValue } from '../../osi/knecta-extensions';
import { batchColumns, buildDescribeDatasetPrompt } from '../../prompts/describe-dataset-prompt';

function column(name: string, dataType = 'character varying', extra: Partial<ColumnProfile> = {}): ColumnProfile {
  return {
    name,
    dataType,
    kind: columnKind(dataType),
    isPrimaryKey: false,
    isNullable: true,
    comment: null,
    status: 'profiled',
    distinctCount: 10,
    emptyCount: 0,
    emptyShare: 0,
    isUnique: false,
    allEmpty: false,
    min: null,
    max: null,
    dateFormat: null,
    sampleValues: [],
    ...extra,
  };
}

function profile(columns: ColumnProfile[], extra: Partial<TableProfile> = {}): TableProfile {
  return {
    table: 'sales.orders',
    schema: 'sales',
    name: 'orders',
    status: 'profiled',
    comment: null,
    rowCountEstimate: 100,
    sampledRows: 100,
    sampleRowsLimit: 1000,
    columns,
    foreignKeys: [],
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    warehouseQueries: 3,
    ...extra,
  };
}

/** The column evidence section of a describe prompt (the examples below it are not columns). */
function evidenceOf(prompt: string): string {
  const start = prompt.indexOf('## Column evidence');
  const end = prompt.indexOf('## Rules');
  return start >= 0 && end > start ? prompt.slice(start, end) : prompt;
}

/** A valid answer for the columns named in a prompt's evidence lines. */
function answerFor(prompt: string, opts: { omit?: string[]; extra?: string[] } = {}) {
  const names = [...evidenceOf(prompt).matchAll(/^\{"name":"([^"]+)"/gm)].map((m) => m[1]);
  return {
    dataset: { name: 'orders', label: 'Orders', description: 'Customer orders.', synonyms: ['sales orders'], instructions: null },
    fields: [...names.filter((n) => !opts.omit?.includes(n)), ...(opts.extra ?? [])].map((n) => ({
      name: n,
      label: humanizeName(n),
      description: `The ${n} of the order.`,
      is_time: n.endsWith('_date'),
      synonyms: [],
    })),
  };
}

type Responder = (prompt: string, call: number) => string | Error;

/** A chat model without tool calling: the describe step falls back to JSON text. No network. */
class StubChatModel extends BaseChatModel {
  prompts: string[] = [];
  constructor(private readonly responder: Responder) {
    super({});
  }
  _llmType(): string {
    return 'stub';
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    const prompt = messages.map((m) => String(m.content)).join('\n');
    this.prompts.push(prompt);
    const out = this.responder(prompt, this.prompts.length);
    if (out instanceof Error) throw out;
    const message = new AIMessage({ content: out, usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } });
    return { generations: [{ text: out, message }], llmOutput: {} };
  }
}

/** A model with structured output that answers through a tool call. */
function structuredModel(responder: (prompt: string) => unknown) {
  const prompts: string[] = [];
  const model = {
    prompts,
    withStructuredOutput: jest.fn(() => ({
      invoke: async (messages: BaseMessage[]) => {
        const prompt = String(messages[0].content);
        prompts.push(prompt);
        const args = responder(prompt);
        return { raw: { content: '', tool_calls: [{ name: 'describe_dataset', args }], usage_metadata: { input_tokens: 7, output_tokens: 3, total_tokens: 10 } }, parsed: null };
      },
    })),
    invoke: jest.fn(),
  };
  return model;
}

const opts = { databaseName: 'shop', modelName: 'Shop', columnsPerCall: 40 };

describe('validateDescribeAnswer', () => {
  it('accepts a complete answer, drops invented names and keeps the column spelling', () => {
    const v = validateDescribeAnswer(
      { ...answerFor('{"name":"ID"\n{"name":"status"', { extra: ['made_up'] }) },
      ['id', 'status'],
    );
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.unknownFields).toEqual(['made_up']);
    expect(v.value.fields.map((f) => f.name)).toEqual(['id', 'status']);
  });

  it('reports schema errors and missing columns', () => {
    const bad = validateDescribeAnswer({ dataset: { name: 'orders' }, fields: [] }, ['id']);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/dataset\.label/);
    const missing = validateDescribeAnswer(answerFor('{"name":"id"'), ['id', 'status']);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toMatch(/missing: status/);
      expect(missing.value?.fields).toHaveLength(1);
    }
  });
});

describe('buildDataset', () => {
  it('builds every field in column order with code-decided keys and is_time', () => {
    const p = profile([
      column('id', 'integer', { isPrimaryKey: true }),
      column('order_date', 'date'),
      column('created_txt', 'character varying', { dateFormat: 'YYYY-MM-DD' }),
      column('note_code', 'character varying'),
      column('legacy', 'text', { allEmpty: true, emptyShare: 1 }),
      column('invoice_no', 'character varying', { isUnique: true }),
    ], { uniqueKeyCandidates: ['invoice_no'], declaredUniqueKeys: [['note_code', 'created_txt']] });
    const answer = {
      dataset: { name: 'something_else', label: 'Orders', description: null, synonyms: ['orders', 'Sales', 'sales', ''], instructions: null },
      fields: [
        { name: 'id', label: 'Order ID', description: 'Key.', is_time: true, synonyms: ['order number', 'Order ID', 'id'] },
        { name: 'order_date', label: 'Order Date', description: null, is_time: false, synonyms: [] },
        { name: 'created_txt', label: 'Created', description: 'Creation date as text.', is_time: true, synonyms: [] },
        { name: 'note_code', label: 'Note Code', description: 'Code.', is_time: true, synonyms: [] },
        { name: 'legacy', label: 'Legacy', description: 'Something old.', is_time: false, synonyms: [] },
      ],
    };
    const { dataset, needsReview } = buildDataset(p, 'shop', answer);
    expect(dataset).toMatchObject({
      name: 'orders',
      source: 'shop.sales.orders',
      primary_key: ['id'],
      unique_keys: [['note_code', 'created_txt'], ['invoice_no']],
      label: 'Orders',
    });
    expect(dataset.description).toBeUndefined();
    expect((dataset.ai_context as any).synonyms).toEqual(['Sales']);
    expect(dataset.fields!.map((f) => f.name)).toEqual(['id', 'order_date', 'created_txt', 'note_code', 'legacy', 'invoice_no']);
    const f = Object.fromEntries(dataset.fields!.map((x) => [x.name, x]));
    expect(f.id.dimension).toBeUndefined(); // the model said is_time, the type says no
    expect(f.order_date.dimension).toEqual({ is_time: true }); // the type says yes
    expect(f.created_txt.dimension).toEqual({ is_time: true }); // text with a date format, and the model agrees
    expect(f.note_code.dimension).toBeUndefined(); // no date format: not a time
    // The label is kept (it is usually the word a user types); the raw column name is dropped
    expect((f.id.ai_context as any).synonyms).toEqual(['order number', 'Order ID']);
    expect(f.order_date.description).toBeUndefined();
    expect(f.legacy.description).toBe(ALL_EMPTY_DESCRIPTION);
    expect(f.invoice_no.label).toBe('Invoice No');
    expect(needsReview).toEqual([
      { elementKey: 'orders.legacy', reasonCode: 'all_empty' },
      { elementKey: 'orders.invoice_no', reasonCode: 'not_described' },
    ]);
  });

  it('sanitises synonyms', () => {
    expect(sanitizeSynonyms(['  a  b ', 'A B', 'x'.repeat(150), 'name'], 'name')).toEqual(['a b', 'x'.repeat(100)]);
    expect(sanitizeSynonyms(Array.from({ length: 20 }, (_, i) => `s${i}`))).toHaveLength(10);
  });

  it('counts fields without synonyms', () => {
    const p = profile([column('ord_dt', 'date'), column('cust_id', 'integer'), column('x7_flag', 'integer')]);
    const { dataset } = buildDataset(p, 'shop', {
      dataset: { name: 'orders', label: 'Orders', description: null, synonyms: [], instructions: null },
      fields: [
        { name: 'ord_dt', label: 'Order Date', description: 'Order date.', is_time: true, synonyms: ['order date'] },
        { name: 'cust_id', label: 'Customer ID', description: 'Customer.', is_time: false, synonyms: ['cust_id'] },
        { name: 'x7_flag', label: 'X7 Flag', description: null, is_time: false, synonyms: [] },
      ],
    });
    // cust_id's only synonym is its raw name, so it ends up empty
    expect(countFieldsWithoutSynonyms(dataset)).toBe(2);
    expect(countFieldsWithoutSynonyms({ name: 'x', source: 'x', primary_key: [] } as any)).toBe(0);
  });
});

describe('sanitizeSynonyms (SMS.5)', () => {
  it('keeps a synonym equal to the label', () => {
    expect(sanitizeSynonyms(['Order Date', 'purchase date'], 'ord_dt')).toEqual(['Order Date', 'purchase date']);
  });

  it('drops the raw column name, ignoring case, whitespace and underscores', () => {
    expect(sanitizeSynonyms(['ord_dt', 'ORD DT', ' Ord  Dt ', 'ord-dt', 'order date'], 'ord_dt')).toEqual(['order date']);
    expect(sanitizeSynonyms(['order date', 'Order_Date'], 'order_date')).toEqual([]);
  });

  it('drops duplicates, ignoring case, whitespace and underscores, keeping the first spelling', () => {
    expect(sanitizeSynonyms(['Net Revenue', 'net revenue', 'net_revenue', '  NET   REVENUE ', 'net sales'], 'net_amt'))
      .toEqual(['Net Revenue', 'net sales']);
  });

  it('drops empty entries and caps the list', () => {
    expect(sanitizeSynonyms(['', '   ', undefined as any, 'customer'], 'cust_id')).toEqual(['customer']);
    const many = Array.from({ length: MAX_SYNONYMS + 5 }, (_, i) => `term ${i}`);
    expect(sanitizeSynonyms(many, 'col')).toHaveLength(MAX_SYNONYMS);
    expect(sanitizeSynonyms(undefined, 'col')).toEqual([]);
  });
});

describe('describe prompt', () => {
  it('asks for evidence-based answers, no invented synonyms and no metrics', () => {
    const p = profile([column('status', 'character varying', { sampleValues: ['Open', 'Closed'] })], { comment: 'Customer orders' });
    const prompt = buildDescribeDatasetPrompt({ profile: p, databaseName: 'shop', modelName: 'Shop', batch: batchColumns(p.columns, 40)[0] });
    expect(prompt).toContain('Do not guess');
    expect(prompt).toContain('Never guess a meaning for a synonym');
    expect(prompt).toContain('never give a synonym that belongs to a different column');
    expect(prompt).toContain('Table comment: Customer orders');
    expect(prompt).toContain('"values":["Open","Closed"]');
    expect(prompt).not.toMatch(/at least \d+/i);
    expect(prompt).not.toMatch(/metric/i);
    expect(prompt).not.toContain('OSI Specification');
  });

  it('asks for 0-5 business synonyms: alternate terms, expanded abbreviations, domain words (SMS.5)', () => {
    const p = profile([column('ord_dt', 'date')]);
    const prompt = buildDescribeDatasetPrompt({ profile: p, databaseName: 'shop', modelName: 'Shop', batch: batchColumns(p.columns, 40)[0] });
    expect(prompt).toContain('0 to 5 words or short phrases a business user would type');
    expect(prompt).toContain('common alternate business terms');
    expect(prompt).toContain('the expanded form of an abbreviation (ord_dt → "order date")');
    expect(prompt).toContain('domain words (net_amt → "net revenue")');
    expect(prompt).toContain('The label itself is a valid synonym');
    expect(prompt).not.toContain('A synonym only when the name, a comment');
    // The examples follow the rule: the opaque column still gets no synonyms
    expect(prompt).toContain('"synonyms":["net amount","net revenue","net sales"]');
    expect(prompt).toContain('{"name":"x7_flag","label":"X7 Flag","description":null,"is_time":false,"synonyms":[],"number_format":null,"instructions":null}');
  });

  it('batches columns', () => {
    const cols = Array.from({ length: 100 }, (_, i) => column(`c${i}`));
    const batches = batchColumns(cols, 40);
    expect(batches.map((b) => b.columns.length)).toEqual([40, 40, 20]);
    expect(batches.map((b) => `${b.index}/${b.count}`)).toEqual(['1/3', '2/3', '3/3']);
  });
});

describe('describeTable', () => {
  it('describes a table of 100 columns in batches with every field present', async () => {
    const cols = Array.from({ length: 100 }, (_, i) => column(`col_${String(i).padStart(3, '0')}`));
    const llm = new StubChatModel((prompt) => JSON.stringify(answerFor(prompt)));
    const res = await describeTable(llm as any, profile(cols), opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.batches).toBe(3);
    expect(res.calls).toBe(3);
    expect(res.retries).toBe(0);
    expect(res.dataset.fields).toHaveLength(100);
    expect(res.dataset.fields!.map((f) => f.name)).toEqual(cols.map((c) => c.name));
    expect(res.dataset.fields!.every((f) => f.description?.startsWith('The '))).toBe(true);
    // The table summary is repeated in every batch, each batch lists only its columns
    expect(llm.prompts.every((p) => p.includes('This is part') && p.includes('All column names of the table'))).toBe(true);
    expect(llm.prompts[2]).toContain('{"name":"col_099"');
    expect(llm.prompts[2]).not.toContain('{"name":"col_000"');
    expect(res.tokens.total).toBe(45);
  });

  it('keeps the synonyms a fake model gives for obvious columns (ord_dt, cust_id, net_amt) (SMS.5)', async () => {
    const SYNONYMS: Record<string, string[]> = {
      ord_dt: ['Order Date', 'order date', 'purchase date', 'ord_dt'],
      cust_id: ['Customer ID', 'customer', 'CUST ID'],
      net_amt: ['Net Amount', 'net revenue', 'net_sales', 'net sales'],
    };
    const LABELS: Record<string, string> = { ord_dt: 'Order Date', cust_id: 'Customer ID', net_amt: 'Net Amount' };
    const llm = new StubChatModel((prompt) => {
      const a = answerFor(prompt);
      return JSON.stringify({
        ...a,
        fields: a.fields.map((f) => ({ ...f, label: LABELS[f.name] ?? f.label, synonyms: SYNONYMS[f.name] ?? [] })),
      });
    });
    const p = profile([column('ord_dt', 'date'), column('cust_id', 'integer'), column('net_amt', 'numeric')]);
    const res = await describeTable(llm as any, p, opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const syn = Object.fromEntries(res.dataset.fields!.map((f) => [f.name, (f.ai_context as any).synonyms]));
    expect(syn.ord_dt).toEqual(['Order Date', 'purchase date']);
    expect(syn.cust_id).toEqual(['Customer ID', 'customer']);
    expect(syn.net_amt).toEqual(['Net Amount', 'net revenue', 'net_sales']);
    expect(countFieldsWithoutSynonyms(res.dataset)).toBe(0);
  });

  it('uses structured output when the model supports it', async () => {
    const llm = structuredModel((prompt) => answerFor(prompt));
    const res = await describeTable(llm as any, profile([column('id', 'integer'), column('status')]), opts);
    expect(res.ok).toBe(true);
    expect(llm.withStructuredOutput).toHaveBeenCalled();
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(res.tokens.total).toBe(10);
  });

  it('retries once with the validation error fed back, then succeeds', async () => {
    const llm = new StubChatModel((prompt, call) =>
      call === 1 ? JSON.stringify({ dataset: { name: 'orders' }, fields: [] }) : JSON.stringify(answerFor(prompt)),
    );
    const res = await describeTable(llm as any, profile([column('id', 'integer'), column('status')]), opts);
    expect(res.ok).toBe(true);
    expect(res.retries).toBe(1);
    expect(llm.prompts).toHaveLength(2);
    expect(llm.prompts[0]).not.toContain('Your previous answer was rejected');
    expect(llm.prompts[1]).toContain('Your previous answer was rejected');
    expect(llm.prompts[1]).toMatch(/dataset\.label/);
  });

  it('fails the table with invalid_response after one retry', async () => {
    const llm = new StubChatModel(() => 'I cannot help with that');
    const res = await describeTable(llm as any, profile([column('id', 'integer')]), opts);
    expect(res).toMatchObject({ ok: false, reasonCode: 'invalid_response', calls: 2, retries: 1 });
    expect(llm.prompts[1]).toContain('The answer was not a JSON object.');
  });

  it('fails the table with llm_error when the call fails twice, and retries a transient error', async () => {
    const failing = new StubChatModel(() => new Error('provider down'));
    const res = await describeTable(failing as any, profile([column('id', 'integer')]), opts);
    expect(res).toMatchObject({ ok: false, reasonCode: 'llm_error', calls: 2, retries: 1 });

    const flaky = new StubChatModel((prompt, call) => (call === 1 ? new Error('timeout') : JSON.stringify(answerFor(prompt))));
    const ok = await describeTable(flaky as any, profile([column('id', 'integer')]), opts);
    expect(ok).toMatchObject({ ok: true, retries: 1, calls: 2 });
  });

  it('fills columns still missing after the retry and lists them for review', async () => {
    const llm = new StubChatModel((prompt) => JSON.stringify(answerFor(prompt, { omit: ['status'], extra: ['ghost'] })));
    const res = await describeTable(llm as any, profile([column('id', 'integer'), column('status')]), opts);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.retries).toBe(1);
    expect(res.dataset.fields!.map((f) => f.name)).toEqual(['id', 'status']);
    expect(res.needsReview).toEqual([{ elementKey: 'orders.status', reasonCode: 'not_described' }]);
  });
});

describe('number format proposals in a describe call (NF.6)', () => {
  const proposed = { kind: 'year', decimals: null, currency: null, percent_scale: null, unit: null };
  const describeWith = async (col: ColumnProfile) =>
    describeTable(
      structuredModel((prompt) => {
        const answer = answerFor(prompt);
        return { ...answer, fields: answer.fields.map((f) => ({ ...f, number_format: proposed })) };
      }) as any,
      profile([col]),
      opts,
    );

  it('gives the smallest and largest value of a numeric column in the prompt, and asks for the format', () => {
    const col = column('fiscal_year', 'integer', { min: '1990', max: '2024' });
    const prompt = buildDescribeDatasetPrompt({ profile: profile([col]), databaseName: 'shop', modelName: 'Shop', batch: batchColumns([col], 40)[0] });
    expect(prompt).toContain('"range":["1990","2024"]');
    expect(prompt).toContain('"number_format" says how a number is written');
  });

  it('stores a format the profile bears out and drops one it contradicts', async () => {
    const good = await describeWith(column('fiscal_year', 'integer', { min: '1990', max: '2024' }));
    const bad = await describeWith(column('fiscal_year', 'integer', { min: '1', max: '2024' }));
    if (!good.ok || !bad.ok) throw new Error('describe failed');
    expect(knectaValue(good.dataset.fields![0], 'number_format')).toEqual({ kind: 'year' });
    expect(good.numberFormats).toEqual({ accepted: 1, dropped: 0 });
    expect(knectaValue(bad.dataset.fields![0], 'number_format')).toBeUndefined();
    expect(bad.numberFormats).toEqual({ accepted: 0, dropped: 1 });
    expect(bad.dataset.fields![0].description).toBe('The fiscal_year of the order.');
  });
});

describe('field instructions in a describe call (#1556)', () => {
  const INSTRUCTIONS = 'The same country is stored as United States, US and USA. Include every form of the country asked for.';
  const country = column('country', 'text', {
    distinctCount: 3,
    sampleValues: ['United States'],
    describeValues: ['United States', 'US', 'USA'],
  });

  /** A model that adds `extra` to every field of a valid answer. */
  const answering = (extra: Record<string, unknown>) =>
    structuredModel((prompt) => {
      const answer = answerFor(prompt);
      return { ...answer, fields: answer.fields.map((f) => ({ ...f, ...extra })) };
    });

  const describeWith = async (extra: Record<string, unknown>, col: ColumnProfile = country) => {
    const llm = answering(extra);
    const res = await describeTable(llm as any, profile([col]), opts);
    if (!res.ok) throw new Error('describe failed');
    return { llm, dataset: res.dataset, aiContext: res.dataset.fields![0].ai_context as Record<string, unknown> };
  };

  it('shows every value of the column and stores the instruction on the field, in a valid Ossie document', async () => {
    const { llm, dataset, aiContext } = await describeWith({ instructions: `  ${INSTRUCTIONS}  ` });

    expect(evidenceOf(llm.prompts[0])).toContain('"values":["United States","US","USA"]');
    expect(aiContext.instructions).toBe(INSTRUCTIONS);
    const document = { version: '0.1.1', semantic_model: [{ name: 'Shop', datasets: [dataset] }] };
    expect(checkOssieDocument(document).schema).toMatchObject({ valid: true });
  });

  it.each([
    ['missing', {}],
    ['null', { instructions: null }],
    ['blank', { instructions: '   ' }],
    ['of the wrong type', { instructions: ['US', 'USA'] }],
    ['501 characters long', { instructions: 'x'.repeat(501) }],
  ])('stores no instruction, without a retry, when it is %s', async (_case, extra) => {
    const { llm, aiContext } = await describeWith(extra);

    expect(aiContext).not.toHaveProperty('instructions');
    expect(llm.prompts).toHaveLength(1);
  });

  it('keeps an instruction of 500 characters', async () => {
    const { aiContext } = await describeWith({ instructions: 'x'.repeat(500) });

    expect(aiContext.instructions).toBe('x'.repeat(500));
  });

  it('drops an instruction for a column whose values the model was not shown', async () => {
    const { llm, aiContext } = await describeWith({ instructions: INSTRUCTIONS }, column('country', 'text'));

    expect(evidenceOf(llm.prompts[0])).not.toContain('"values":');
    expect(aiContext).not.toHaveProperty('instructions');
    expect(llm.prompts).toHaveLength(1);
  });

  it('the node stores only sampleValues as sample_data and counts the fields with an instruction', async () => {
    const values = Array.from({ length: 20 }, (_, i) => `Region ${i + 1}`);
    const region = column('region', 'text', { distinctCount: 20, sampleValues: values.slice(0, 5), describeValues: values });
    const llm = structuredModel((prompt) => {
      const answer = answerFor(prompt);
      return { ...answer, fields: answer.fields.map((f) => ({ ...f, instructions: f.name === 'region' ? INSTRUCTIONS : null })) };
    });
    const node = createDescribeDatasetsNode(llm as any, NO_PROGRESS, jest.fn(), { columnsPerCall: 40 });

    const state = {
      ...oneSource(['public.orders']),
      modelName: 'Shop',
      tableProfiles: [profile([column('id', 'integer'), region], { table: 'public.orders', schema: 'public' })],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    };
    const result = await node(state as any);

    expect(evidenceOf(llm.prompts[0])).toContain(JSON.stringify(values));
    const field = result.datasets[0].fields!.find((f) => f.name === 'region')!;
    expect(field.ai_context).toMatchObject({ sample_data: values.slice(0, 5), instructions: INSTRUCTIONS });
    expect(result.describeReport.fieldsWithInstructions).toBe(1);
  });
});
