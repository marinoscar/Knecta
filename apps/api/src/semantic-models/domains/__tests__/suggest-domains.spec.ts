/** SMQ.19 (#482): the two steps of the domain suggestion, with a stubbed chat model. */
import { suggestDomains, SuggestDomainsInput } from '../suggest-domains';
import type { DomainDatasetInfo } from '../domain-document';

const info = (name: string, schema: string | null, description = `The ${name} table.`): DomainDatasetInfo => ({
  name,
  label: name,
  schema,
  table: name,
  description,
});

const DATASETS = [info('orders', 'Sales'), info('customers', 'Sales'), info('employees', 'HumanResources'), info('ErrorLog', 'dbo')];

/** A chat model whose structured call answers from a list (an Error entry throws). */
function stub(answers: unknown[]) {
  const prompts: string[] = [];
  let calls = 0;
  const llm: any = {
    withStructuredOutput: () => ({
      invoke: async (messages: any[]) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        const a = answers[Math.min(calls++, answers.length - 1)];
        if (a instanceof Error) throw a;
        return { parsed: a, raw: { content: '', usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
      },
    }),
  };
  return { llm, prompts, calls: () => calls };
}

const d = (name: string, datasets: string[], description = 'Desc') => ({
  name,
  description,
  datasets: datasets.map((n) => ({ name: n, reason: 'fits' })),
});

const run = (llm: any, extra: Partial<SuggestDomainsInput> = {}) =>
  suggestDomains({ llm, datasets: DATASETS, relationships: [{ from: 'orders', to: 'customers' }], max: 12, ...extra });

describe('suggestDomains (SMQ.19)', () => {
  it('marks a schema domain kept as it was `schema` and a renamed or split one `ai`', async () => {
    const { llm, calls } = stub([
      { domains: [d('Sales', ['orders', 'customers']), d('People operations', ['employees'])], unassigned: ['ErrorLog'] },
    ]);
    const r = await run(llm);
    expect(calls()).toBe(1);
    expect(r.domains.map((x) => [x.name, x.origin, x.status])).toEqual([
      ['Sales', 'schema', 'suggested'],
      ['People operations', 'ai', 'suggested'],
    ]);
    expect(r.report).toMatchObject({ answer: 'suggested', suggested: 2, fromSchema: 1, fromAi: 1, unassignedDatasets: 1, droppedNames: 0 });
    expect(r.report.fallback).toBeUndefined();
    expect(r.assignments.orders).toEqual({ domain: 'Sales', reason: 'fits' });
    expect(r.assignments.ErrorLog).toEqual({ domain: null });
    expect(r.usage).toEqual({ prompt: 10, completion: 5, total: 15 });
  });

  it('a schema domain with a different member set is `ai`', async () => {
    const { llm } = stub([{ domains: [d('Sales', ['orders']), d('Customers', ['customers'])], unassigned: [] }]);
    const r = await run(llm);
    expect(r.domains.find((x) => x.name === 'Sales')!.origin).toBe('ai');
  });

  it('runs on a single schema too (step 2 still runs)', async () => {
    const one = [info('a', 'public'), info('b', 'public')];
    const { llm, calls } = stub([{ domains: [d('Core', ['a', 'b'])], unassigned: [] }]);
    const r = await run(llm, { datasets: one, relationships: [] });
    expect(calls()).toBe(1);
    expect(r.domains).toEqual([{ name: 'Core', description: 'Desc', origin: 'ai', status: 'suggested' }]);
  });

  it('retries once after an invalid answer, with the error fed back, and then succeeds', async () => {
    const { llm, prompts, calls } = stub([{ domains: 'nope' }, { domains: [d('Sales', ['orders'])], unassigned: [] }]);
    const r = await run(llm);
    expect(calls()).toBe(2);
    expect(r.calls).toBe(2);
    expect(prompts[0]).not.toContain('previous answer was not valid');
    expect(prompts[1]).toContain('previous answer was not valid');
    expect(r.report.answer).toBe('suggested');
    expect(r.report.fallback).toBeUndefined();
  });

  it('falls back to the schema candidates after two invalid answers', async () => {
    const { llm, calls } = stub([{ domains: 'nope' }]);
    const r = await run(llm);
    expect(calls()).toBe(2);
    expect(r.report).toMatchObject({ answer: 'schema_only', fallback: 'invalid_response', fromAi: 0, fromSchema: 2, suggested: 2 });
    expect(r.domains.map((x) => [x.name, x.origin])).toEqual([['Sales', 'schema'], ['Human resources', 'schema']]);
    expect(r.assignments.employees.domain).toBe('Human resources');
    expect(r.assignments.ErrorLog.domain).toBeNull();
    expect(r.report.unassignedDatasets).toBe(1);
  });

  it('records llm_error when the call throws, and falls back', async () => {
    const { llm } = stub([new Error('provider down')]);
    const r = await run(llm);
    expect(r.report).toMatchObject({ answer: 'schema_only', fallback: 'llm_error' });
    expect(r.domains.length).toBe(2);
  });

  it('answers `failed` with the fallback when there is no schema candidate either', async () => {
    const { llm } = stub([new Error('down')]);
    const r = await run(llm, { datasets: [info('a', 'public'), info('b', 'public')] });
    expect(r.report).toMatchObject({ answer: 'failed', fallback: 'llm_error', suggested: 0 });
    expect(r.domains).toEqual([]);
  });

  it('reuses an existing domain by name (letter case ignored) instead of adding an entry', async () => {
    const { llm } = stub([{ domains: [d('sales', ['orders'])], unassigned: [] }]);
    const r = await run(llm, {
      datasets: [info('orders', 'Sales')],
      allDatasets: DATASETS,
      existingDomains: [{ name: 'Sales', description: 'x', datasets: ['customers'] }],
    });
    expect(r.domains).toEqual([]);
    expect(r.assignments.orders.domain).toBe('Sales');
  });

  it('builds the prompt from names, schemas, descriptions and relationship pairs', async () => {
    const ds: DomainDatasetInfo[] = [
      { name: 'orders', label: 'Orders', schema: 'Sales', table: 'orders', description: 'One row per order.' },
      { name: 'customers', label: 'Customers', schema: 'Sales', table: 'customers', description: 'People who buy.' },
    ];
    const { llm, prompts } = stub([{ domains: [d('Sales', ['orders', 'customers'])], unassigned: [] }]);
    await run(llm, { datasets: ds, relationships: [{ from: 'orders', to: 'customers' }] });
    const text = prompts.join('\n');
    expect(text).toContain('orders');
    expect(text).toContain('orders -> customers');
    // the input carries dataset-level facts only; the graph spec checks real samples and field names
  });
});
