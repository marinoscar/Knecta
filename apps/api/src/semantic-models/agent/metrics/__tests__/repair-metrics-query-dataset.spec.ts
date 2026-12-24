/**
 * #673: the repair prompt of a metric whose dry run read a query dataset. The
 * message of the database can quote the statement, and the statement holds the
 * person's query: the prompt gets the kind and the code of the error and the
 * metric's own formula, never the message. A metric over tables alone keeps
 * its message.
 */
import { Logger } from '@nestjs/common';
import { oneSource } from '../../__tests__/helpers/generation-stubs';
import { createCheckMetricsNode } from '../../nodes/check-metrics';
import { setDatasetQuery } from '../../../sources/dataset-source';
import { dryRunErrorKind, STATEMENT_REFUSED } from '../dry-run-error-kind';

const MARKER = 'query_marker_673';
const QUERY = `SELECT o.customer_id, o.order_id, o.amount FROM public.orders o WHERE o.note <> '${MARKER}'`;
const TABLE_TEXT = 'TABLE_ERROR_TEXT';
/** What PostgreSQL answers: the message, then the line of the statement, which here is the person's query. */
const QUERY_MESSAGE = `column o.missing does not exist LINE 3: ...FROM public.orders o WHERE o.note <> '${MARKER}' ^ HINT: Perhaps you meant o.amount`;

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string, dataType = 'numeric') => ({ name, expression: expr(name), ai_context: { synonyms: [], data_type: dataType } });
const metric = (name: string, expression: string) => ({ name, expression, description: '', question: 'Q?', datasets: [], synonyms: [] });

function datasets() {
  const paid: any = { name: 'paid_orders', source: QUERY, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('customer_id', 'text'), field('amount')] };
  setDatasetQuery(paid, QUERY, ['shop']);
  const customers = { name: 'customers', source: 'db.public.customers', primary_key: ['customer_id'], fields: [field('customer_id', 'text'), field('credit'), field('debit')] };
  return [customers, paid];
}

async function check(proposedMetrics: any[], failure: (sql: string) => { error: string; code?: string | number }) {
  const prompts: string[] = [];
  const sent: string[] = [];
  const llm: any = {
    withStructuredOutput: () => ({
      invoke: async (m: any[]) => {
        prompts.push(String(m[0].content));
        return { parsed: { metrics: [] }, raw: { content: '' } };
      },
    }),
  };
  const discovery: any = {
    validateQuery: async (_c: string, sql: string) => {
      sent.push(sql);
      return { data: /bad_fn/i.test(sql) ? { ok: false, ...failure(sql) } : { ok: true } };
    },
    executeQuery: async () => ({ data: { columns: [], rows: [[1]], rowCount: 1 } }),
  };
  const state: any = {
    proposedMetrics,
    metricsProposal: { answer: 'proposed' },
    datasets: datasets(),
    relationships: [{ name: 'paid_to_customers', from: 'paid_orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
    tableProfiles: [],
    foreignKeys: [],
    ...oneSource([], { database: 'db', dbType: 'postgresql' }),
    failedTables: [],
    tokensUsed: { prompt: 1, completion: 1, total: 2 },
  };
  const service: any = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
  const node = createCheckMetricsNode(discovery, service, 'run', { dryRunEnabled: true }, { llm, emitProgress: jest.fn() });
  return { out: (await node(state)) as any, prompts, sent };
}

const OF_QUERY = metric('paid_ratio', 'SUM(bad_fn(paid_orders.amount)) / COUNT(DISTINCT paid_orders.customer_id)');
const OF_BOTH = metric('paid_to_credit', 'SUM(bad_fn(paid_orders.amount)) / SUM(customers.credit)');
const OF_TABLE = metric('credit_ratio', 'SUM(bad_fn(customers.credit)) / SUM(customers.debit)');

describe('the repair prompt of a metric over a query dataset (#673)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const l of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, l).mockImplementation(((m: any) => void logs.push(String(m))) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  const failure = (sql: string) => (sql.includes(MARKER) ? { error: QUERY_MESSAGE, code: '42703' } : { error: `function bad_fn(numeric) does not exist ${TABLE_TEXT}`, code: '42883' });

  it('sends the kind and the code of the error and the formula, and no word of the message that quotes the query', async () => {
    const { prompts, sent, out } = await check([OF_QUERY, OF_BOTH, OF_TABLE], failure);
    // The statements of the first two did hold the query, so the database could quote it
    expect(sent.filter((s) => s.includes(MARKER))).toHaveLength(2);
    expect(prompts).toHaveLength(1);
    const [prompt] = prompts;
    expect(prompt).toContain('### paid_ratio');
    expect(prompt).toContain('### paid_to_credit');
    expect(prompt).toContain('paid_orders.amount');
    expect(prompt.match(/Error from the database: undefined column \(SQLSTATE 42703\)/g)).toHaveLength(2);
    expect(prompt).not.toContain(MARKER);
    expect(prompt).not.toContain('public.orders');
    expect(prompt).not.toContain('o.note');
    expect(prompt).not.toContain('Perhaps you meant');
    expect(prompt).not.toContain('LINE 3');
    expect(JSON.stringify([out, logs])).not.toContain(MARKER);
  });

  it('a metric over tables alone still gets the message of the database', async () => {
    const { prompts } = await check([OF_QUERY, OF_TABLE], failure);
    expect(prompts[0]).toContain(`Error from the database: function bad_fn(numeric) does not exist ${TABLE_TEXT}`);
    expect(prompts[0]).not.toContain(MARKER);
  });

  it('without a code, the kind is told from fixed words and nothing of the message is copied', async () => {
    const { prompts } = await check([OF_QUERY], () => ({ error: `Unknown function BAD_FN in '${QUERY}'` }));
    expect(prompts[0]).toContain('Error from the database: undefined function\n');
    expect(prompts[0]).not.toContain(MARKER);
    expect(prompts[0]).not.toContain('public.orders');
  });

  it('a message that says nothing known gives a fixed sentence', async () => {
    const { prompts } = await check([OF_QUERY], () => ({ error: `${QUERY} went wrong` }));
    expect(prompts[0]).toContain(`Error from the database: ${STATEMENT_REFUSED}\n`);
    expect(prompts[0]).not.toContain(MARKER);
  });
});

describe('dryRunErrorKind', () => {
  it.each([
    ['whatever', '42703', 'undefined column (SQLSTATE 42703)'],
    ['whatever', '42883', 'undefined function (SQLSTATE 42883)'],
    ['whatever', '22012', 'division by zero (SQLSTATE 22012)'],
    ['whatever', '42P99', 'syntax error or access rule violation (SQLSTATE 42P99)'],
    ['invalid identifier X', 904, 'undefined column (error code 904)'],
    ['SQL compilation error: syntax error line 1 at position 9', '001003', 'syntax error (error code 001003)'],
    ['Binder Error: something', undefined, STATEMENT_REFUSED],
    [undefined, undefined, STATEMENT_REFUSED],
  ])('%s with code %s is "%s"', (message, code, expected) => {
    expect(dryRunErrorKind(message, code)).toBe(expected);
  });

  it('never returns a code that is not a code, or a word in quotes', () => {
    // The words in quotes are not read, and what is not a code is not printed
    expect(dryRunErrorKind(`refused near 'syntax error ${MARKER}'`, `x'; ${MARKER}`)).toBe(STATEMENT_REFUSED);
    expect(dryRunErrorKind(`"division by zero" ${MARKER}`, '99999999')).toBe(STATEMENT_REFUSED);
  });
});
