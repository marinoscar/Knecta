import { Logger } from '@nestjs/common';
import { SourceChoiceService } from '../../sources/source-choice';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { analyzeDatasetQuery } from '../../sources/dataset-query';
import { setDatasetQuery } from '../../sources/dataset-source';
import { fakeSuggestLlm, type FakeSuggestLlm } from '../../suggestions/__tests__/fake-suggest-llm';
import { DatasetQueryDraftService } from '../dataset-query-draft.service';
import { QUERY_DRAFT_RATE_LIMIT } from '../dataset-query-draft.types';
import { asAdmin } from '../../../../test/helpers/people';

/**
 * QDS.5 (#671): the dataset query draft with a model stand-in. No live model
 * call and no warehouse: the catalog is a stub of the discovery service.
 */
const MODEL_ID = 'm-1';
const USER_ID = 'u-1';
const CONTEXT = 'An active customer has ordered in the last 12 months.';
const REQUEST = 'Customers with the name of their account manager';

/** Data values of the fixture: in the model document and behind the discovery methods that read rows. None may reach a prompt. */
const VALUES = ['Zafiro Premium', 'Valentina Rojas', 'mateo.herrera@example.com', '4815162342', 'Guadalajara'];

const SOURCE = { key: 'shop-warehouse', connectionId: 'c-1', connectionName: 'Shop warehouse', dbType: 'postgresql', databaseName: 'shop' };
const OTHER_SOURCE = { key: 'crm', connectionId: 'c-2', connectionName: 'CRM', dbType: 'postgresql', databaseName: 'crm' };

function doc() {
  const field = (name: string, sample: string[]) => ({
    name,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
    ai_context: { data_type: 'text', sample_data: sample },
  });
  return {
    semantic_model: [
      {
        name: 'shop',
        datasets: [
          {
            name: 'customers',
            source: 'shop.public.customers',
            description: `Customers, for example ${VALUES[1]}`,
            fields: [field('name', [VALUES[1]]), field('email', [VALUES[2]]), field('tier', [VALUES[0]])],
          },
        ],
      },
    ],
  };
}

const column = (name: string, dataType: string, extra: Record<string, unknown> = {}) => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  // A default is a value: it never enters the prompt
  defaultValue: VALUES[4],
  ...extra,
});
const id = () => column('id', 'integer', { isNullable: false, isPrimaryKey: true });

const COLUMNS: Record<string, ReturnType<typeof column>[]> = {
  customers: [id(), column('name', 'text'), column('email', 'character varying', { comment: 'Sign-in address' }), column('tier', 'text'), column('account_manager_id', 'integer')],
  employees: [id(), column('full_name', 'text'), column('office', 'text')],
  orders: [id(), column('customer_id', 'integer'), column('total', 'numeric')],
  audit_log: [id(), column('happened_at', 'timestamp without time zone')],
};
const TABLE_COMMENTS: Record<string, string> = { customers: 'One row per customer' };

const GOOD_SQL = ['SELECT c.id,', '       c.name,', '       e.full_name AS account_manager', 'FROM public.customers c', 'JOIN public.employees e ON e.id = c.account_manager_id'].join(
  '\n',
);
const answer = (sql: string | null, extra: Record<string, unknown> = {}) => ({
  sql,
  explanation: 'One row per customer with the name of the account manager, joined on the account manager key.',
  write_requested: false,
  ...extra,
});

describe('DatasetQueryDraftService (QDS.5)', () => {
  let store: any;
  let traces: any[];
  let fake: FakeSuggestLlm;
  let llmService: any;
  let agentService: any;
  let discovery: any;
  let sources: any;
  let settings: any;
  let tables: string[];
  let service: DatasetQueryDraftService;

  /** The model answers with each entry in turn; the last one repeats. */
  function answers(...list: unknown[]) {
    let call = 0;
    fake = fakeSuggestLlm(() => list[Math.min(call++, list.length - 1)]);
    llmService.getChatModel.mockResolvedValue(fake.llm);
  }

  const audits = () => store.auditEvent.rows as any[];

  beforeEach(async () => {
    store = createFakePrisma();
    traces = [];
    store.llmTrace = {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `trace-${traces.length + 1}`, ...data };
        traces.push(row);
        return { id: row.id };
      }),
    };
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: doc(), modelVersion: 3, generationContext: CONTEXT } });

    tables = ['audit_log', 'customers', 'employees', 'orders'];
    const rows = jest.fn(async () => ({ data: { columns: ['name'], rows: [VALUES] } }));
    discovery = {
      supportsCatalog: jest.fn(async () => true),
      listSchemas: jest.fn(async () => ({ data: [{ name: 'public', database: 'shop' }] })),
      listTables: jest.fn(async (_c: string, _d: string, schema: string) => ({
        data: tables.map((name) => ({ name, schema, database: 'shop', type: 'TABLE', rowCountEstimate: 4815162342, ...(TABLE_COMMENTS[name] ? { comment: TABLE_COMMENTS[name] } : {}) })),
      })),
      listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: COLUMNS[table] ?? [id(), column('label', 'text')] })),
      getForeignKeys: jest.fn(async () => ({
        data: [
          { constraintName: 'orders_customer_fk', fromSchema: 'public', fromTable: 'orders', fromColumns: ['customer_id'], toSchema: 'public', toTable: 'customers', toColumns: ['id'] },
          { constraintName: 'customers_manager_fk', fromSchema: 'public', fromTable: 'customers', fromColumns: ['account_manager_id'], toSchema: 'public', toTable: 'employees', toColumns: ['id'] },
        ],
      })),
      listUniqueConstraints: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: table === 'customers' ? [['email']] : [] })),
      // Everything that reads rows or runs SQL: never called by a draft
      getSampleData: rows,
      getColumnStats: rows,
      getColumnValueOverlap: rows,
      getDistinctColumnValues: rows,
      getTopColumnValues: rows,
      getTopValuesOfColumns: rows,
      countUniqueColumns: rows,
      profileColumnStats: rows,
      runRelationshipProof: rows,
      executeQuery: rows,
      validateQuery: rows,
    };
    sources = { sourcesOf: jest.fn(async () => [SOURCE]) };
    settings = {};
    llmService = {
      resolveSemanticModelPhaseConfig: jest.fn(async () => ({ config: { temperature: 0.2 }, info: { model: 'gpt-test', reasoningEffort: null, temperature: 0.2 } })),
      getChatModel: jest.fn(),
    };
    agentService = { resolveAgentConfig: jest.fn(async () => ({ provider: 'openai', agentConfig: { temperature: 0.2 } })) };
    const systemSettings: any = { getSettings: jest.fn(async () => settings) };
    service = new DatasetQueryDraftService(store, llmService, agentService, systemSettings, discovery, sources, new SourceChoiceService(store, { connectionsToUse: async () => [], assertNewSources: async () => undefined } as never));
    answers(answer(GOOD_SQL));
  });

  afterEach(() => jest.restoreAllMocks());

  const draft = (body: Record<string, unknown> = {}) => service.draft(MODEL_ID, { request: REQUEST, ...body } as any, asAdmin(USER_ID));
  const rejection = async (promise: Promise<unknown>) => {
    const err: any = await promise.then(
      () => null,
      (e) => e,
    );
    expect(err).not.toBeNull();
    return { status: err.getStatus(), ...(err.getResponse() as Record<string, any>) };
  };

  describe('a draft', () => {
    it('chooses its context for the stated window of the model (#1389)', async () => {
      const facts = [{ provider: 'openai', model: 'gpt-test', contextWindow: 48_000, prices: null }];
      agentService.resolveAgentConfig.mockResolvedValue({ provider: 'openai', agentConfig: undefined, facts });
      const open = jest.fn(async () => ({ forTables: async () => null, forDatasets: async () => null }));
      (service as any).modelContext = { open };
      await draft();
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ semanticModelId: MODEL_ID, model: 'gpt-test', windowTokens: 48_000 }));
    });

    it('returns a query that passes the dataset query rules, with the tables it reads and an explanation', async () => {
      const res = await draft();

      expect(res.sql).toBe(GOOD_SQL);
      expect(analyzeDatasetQuery(res.sql!, 'postgresql', { sources: [SOURCE] }).ok).toBe(true);
      expect(res.reads).toEqual([
        { sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'customers' },
        { sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'employees' },
      ]);
      expect(res.explanation).toContain('account manager');
      expect(res.changed).toEqual([]);
      expect(res.problems).toEqual([]);
      expect(res.traceId).toBe('trace-1');
      expect(fake.prompts).toHaveLength(1);
    });

    it('strips a code fence and a trailing semicolon from the answer', async () => {
      answers(answer(`\`\`\`sql\n${GOOD_SQL};\n\`\`\``));
      expect((await draft()).sql).toBe(GOOD_SQL);
    });

    it('never reads a row or runs a statement', async () => {
      await draft({ currentSql: 'SELECT c.id FROM public.customers c' });
      expect(discovery.getSampleData).not.toHaveBeenCalled();
      expect(discovery.listColumns).toHaveBeenCalled();
    });

    it('stores one trace on the queryDraft phase, linked to the model', async () => {
      await draft();
      expect(llmService.resolveSemanticModelPhaseConfig).toHaveBeenCalledWith('openai', expect.anything(), 'queryDraft');
      expect(traces).toHaveLength(1);
      expect(traces[0]).toMatchObject({
        semanticModelId: MODEL_ID,
        phase: 'queryDraft',
        purpose: 'draft_dataset_query',
        callIndex: 0,
        provider: 'openai',
        model: 'gpt-test',
        structuredOutput: true,
      });
      expect(traces[0].promptMessages[0].content).toBe(fake.prompts[0]);
      expect(fake.names).toEqual(['draft_dataset_query']);
    });

    it('stores nothing but the trace and the audit entry', async () => {
      const before = JSON.stringify(store.semanticModel.rows);
      await draft();
      expect(JSON.stringify(store.semanticModel.rows)).toBe(before);
      expect(store.semanticModelElement.rows).toEqual([]);
    });
  });

  describe('the prompt', () => {
    it('holds the request, the saved context first, the dialect, the rules and the catalog as names', async () => {
      await draft({ history: [{ role: 'user', text: 'Only customers of the north region' }, { role: 'assistant', text: 'The catalog has no region.' }] });
      const prompt = fake.prompts[0];

      expect(prompt.startsWith(`## Instructions and Business Context from the user\n${CONTEXT}`)).toBe(true);
      expect(prompt).toContain(`## Request\n${REQUEST}`);
      expect(prompt).toContain('Person: Only customers of the north region');
      expect(prompt).toContain('Assistant: The catalog has no region.');
      expect(prompt).toContain('PostgreSQL dialect');
      expect(prompt).toMatch(/a single SELECT, which may start with WITH/);
      expect(prompt).toMatch(/Write every table with its schema/);
      expect(prompt).toMatch(/No function in FROM except generate_series and unnest/);
      expect(prompt).toMatch(/Never INSERT, UPDATE, DELETE/);
      expect(prompt).toContain('Catalog of database shop (names only; you see no data)');

      expect(prompt).toContain('public.customers (table): One row per customer');
      expect(prompt).toContain('  primary key: (id)');
      expect(prompt).toContain('  unique: (email)');
      expect(prompt).toContain('  foreign key: (account_manager_id) -> public.employees (id)');
      expect(prompt).toContain('    email character varying -- Sign-in address');
      expect(prompt).toContain('    account_manager_id integer');
      expect(prompt).toContain('public.employees (table)');
      expect(prompt).toContain('    full_name text');
    });

    it('asks for the context of the tables the catalog block shows, and starts the prompt with what it gets (SCE.5)', async () => {
      const forTables = jest.fn(async () => ({ prefix: 'PREFIX_MARK\n\n', targeted: 'TARGETED_MARK\n\n' }));
      const open = jest.fn(async () => ({ forTables, forDatasets: jest.fn() }));
      const sources_ = new SourceChoiceService(store, { assertNewSources: async () => undefined } as never);
      service = new DatasetQueryDraftService(store, llmService, agentService, { getSettings: async () => settings } as any, discovery, sources, sources_, {
        open,
      } as any);
      await service.draft(MODEL_ID, { request: REQUEST }, asAdmin(USER_ID));
      expect(open).toHaveBeenCalledWith({ semanticModelId: MODEL_ID, context: CONTEXT, contextUsed: 'model', provider: 'openai', model: 'gpt-test', windowTokens: null, statedWindow: null, person: asAdmin(USER_ID) });
      expect(forTables).toHaveBeenCalledTimes(1);
      const asked = (forTables.mock.calls[0] as any[])[0];
      expect(asked.map((t: any) => `${t.sourceKey} ${t.schema}.${t.table}`).sort()).toEqual(tables.map((t) => `${SOURCE.key} public.${t}`).sort());
      expect(fake.prompts[0].startsWith('PREFIX_MARK\n\nTARGETED_MARK\n\n## Task\n')).toBe(true);
      // SCE.20: with the size of the prompt that is sent, without its context
      expect((forTables.mock.calls[0] as any[])[1]).toBe(fake.prompts[0].length - 'PREFIX_MARK\n\nTARGETED_MARK\n\n## Task\n'.length);
    });

    it('holds no data value of the fixture', async () => {
      await draft({ currentSql: 'SELECT c.id FROM public.customers c' });
      answers(answer('DELETE FROM public.customers'), answer(GOOD_SQL));
      await draft();

      expect(fake.prompts.length).toBeGreaterThan(0);
      for (const prompt of [...fake.prompts, ...traces.map((t) => t.promptMessages[0].content)]) {
        for (const value of VALUES) expect(prompt).not.toContain(value);
        // No sample, statistic or row count either
        expect(prompt).not.toMatch(/sample|rows:|estimate/i);
      }
    });

    it('puts the tables that match the request before the others', async () => {
      await draft({ request: 'Totals of the orders' });
      const prompt = fake.prompts[0];
      // orders by its name, customers one foreign key away, then the rest of the catalog
      expect(prompt.indexOf('public.orders (table)')).toBeLessThan(prompt.indexOf('public.customers (table)'));
      expect(prompt.indexOf('public.customers (table)')).toBeLessThan(prompt.indexOf('public.audit_log (table)'));
    });

    it('names the tables considered in the explanation when the catalog was cut', async () => {
      tables = [...tables, ...Array.from({ length: 60 }, (_, i) => `staging_${String(i).padStart(2, '0')}`)];
      const res = await draft();

      const blocks = fake.prompts[0].match(/^public\.\w+ \(table\)/gm) ?? [];
      expect(blocks).toHaveLength(40);
      expect(fake.prompts[0]).toContain('24 more tables of the source are not listed here');
      expect(res.explanation).toContain('The catalog was cut to fit: 40 of 64 tables were considered (public.customers, ');
      expect(res.explanation).toContain('public.employees');
    });

    it('reads the columns of a bounded number of tables', async () => {
      tables = [...tables, ...Array.from({ length: 200 }, (_, i) => `staging_${i}`)];
      await draft();
      expect(discovery.listColumns.mock.calls.length).toBe(80);
      expect(discovery.listUniqueConstraints.mock.calls.length).toBe(40);
    });
  });

  describe('the check of the answer', () => {
    it('never returns a reply that deletes: one retry that names the problem, then no query', async () => {
      answers(answer('DELETE FROM public.customers WHERE tier IS NULL'));
      const res = await draft();

      expect(res.sql).toBeNull();
      expect(res.problems.map((p) => p.code)).toEqual(['writes_data']);
      expect(res.problems[0]).toMatchObject({ line: 1, column: 1 });
      expect(res.reads).toEqual([]);
      expect(res.changed).toEqual([]);
      expect(JSON.stringify(res)).not.toMatch(/DELETE/i);
      expect(res.traceId).toBe('trace-2');

      expect(fake.prompts).toHaveLength(2);
      expect(fake.prompts[1].startsWith(fake.prompts[0])).toBe(true);
      expect(fake.prompts[1]).toContain('## Your previous answer was refused');
      expect(fake.prompts[1]).toContain('- writes_data at line 1, column 1');
      expect(traces.map((t) => [t.phase, t.callIndex])).toEqual([
        ['queryDraft', 0],
        ['queryDraft', 1],
      ]);
    });

    it('never returns a write hidden behind a SELECT', async () => {
      answers(answer('SELECT 1; DELETE FROM public.customers'), answer('WITH gone AS (DELETE FROM public.customers RETURNING id) SELECT id FROM gone'));
      const res = await draft();
      expect(res.sql).toBeNull();
      expect(res.problems.length).toBeGreaterThan(0);
      expect(fake.prompts).toHaveLength(2);
    });

    it('returns the query of the retry when it passes', async () => {
      answers(answer('DELETE FROM public.customers'), answer(GOOD_SQL));
      const res = await draft();
      expect(res.sql).toBe(GOOD_SQL);
      expect(res.problems).toEqual([]);
      expect(res.traceId).toBe('trace-2');
      expect(audits()[0].meta).toMatchObject({ outcome: 'drafted', calls: 2 });
    });

    it('refuses a table the catalog does not hold, with the nearest name', async () => {
      answers(answer('SELECT c.id\nFROM public.custmers c'));
      const res = await draft();

      expect(res.sql).toBeNull();
      expect(res.problems).toEqual([{ code: 'unknown_table', line: 2, column: 6, table: 'public.custmers', suggestion: 'public.customers' }]);
      expect(fake.prompts[1]).toContain('unknown_table at line 2, column 6: public.custmers is not a table the query may read (the catalog has public.customers)');
    });

    it('refuses a table without a schema and a schema the database does not have', async () => {
      answers(answer('SELECT id FROM customers'), answer('SELECT id FROM sales.customers'));
      const res = await draft();
      expect(res.sql).toBeNull();
      expect(res.problems).toEqual([expect.objectContaining({ code: 'unknown_table', table: 'sales.customers', suggestion: 'public.customers' })]);
      expect(fake.prompts[1]).toContain('unknown_table at line 1');
    });

    it('does not call a table missing when its schema could not be listed', async () => {
      discovery.listSchemas.mockResolvedValue({ data: [{ name: 'public', database: 'shop' }, { name: 'sales', database: 'shop' }] });
      discovery.listTables.mockImplementation(async (_c: string, _d: string, schema: string) => {
        if (schema === 'sales') throw new Error('permission denied for schema sales');
        return { data: tables.map((name) => ({ name, schema, database: 'shop', type: 'TABLE' })) };
      });
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      answers(answer('SELECT id FROM sales.invoices'));
      const res = await draft();
      expect(res.sql).toBe('SELECT id FROM sales.invoices');
      expect(fake.prompts).toHaveLength(1);
    });

    it('answers a request to change data with no query and write_requested', async () => {
      answers(answer('DELETE FROM public.customers WHERE tier IS NULL', { write_requested: true, explanation: 'A dataset query can only read, so nothing is deleted.' }));
      const res = await draft({ request: 'Delete the inactive customers' });

      expect(res).toEqual({
        sql: null,
        explanation: 'A dataset query can only read, so nothing is deleted.',
        reads: [],
        changed: [],
        problems: [{ code: 'write_requested', line: 1, column: 1 }],
        traceId: 'trace-1',
      });
      expect(fake.prompts).toHaveLength(1);
      expect(audits()[0].meta).toMatchObject({ outcome: 'write_requested', problemCodes: ['write_requested'] });
    });

    it('answers with no query and no problem when the model writes none', async () => {
      answers(answer(null, { explanation: 'The catalog has no table of invoices.' }));
      const res = await draft({ request: 'Invoices per month' });
      expect(res).toMatchObject({ sql: null, explanation: 'The catalog has no table of invoices.', problems: [] });
      expect(audits()[0].meta).toMatchObject({ outcome: 'no_query', calls: 1 });
    });
  });

  describe('refining a query', () => {
    const CURRENT = ['SELECT c.id,', '       c.name', 'FROM public.customers c'].join('\n');

    it('returns the changed query with the lines that changed', async () => {
      const res = await draft({ request: 'add the account manager', currentSql: CURRENT });

      expect(res.sql).toBe(GOOD_SQL);
      expect(res.changed).toEqual([{ line: 2 }, { line: 3 }, { line: 5 }]);
      const prompt = fake.prompts[0];
      expect(prompt).toContain(`## Current query\n\`\`\`sql\n${CURRENT}\n\`\`\``);
      expect(prompt).toMatch(/Keep the person's current query\. Change only what the request asks for/);
      expect(audits()[0].meta).toMatchObject({ refine: true });
    });

    it('sends the tables of the current query first, whatever the request says', async () => {
      await draft({ request: 'add the office', currentSql: 'SELECT a.id FROM public.audit_log a' });
      const prompt = fake.prompts[0];
      expect(prompt.indexOf('public.audit_log (table)')).toBeLessThan(prompt.indexOf('public.employees (table)'));
    });

    it('refuses a current query over the length limit', async () => {
      settings = { semanticModel: { queryDatasets: { maxQueryLength: 1000 } } };
      const res = await rejection(draft({ currentSql: `SELECT ${'c.id, '.repeat(200)}c.id FROM public.customers c` }));
      expect(res).toMatchObject({ status: 422, code: 'QUERY_TOO_LONG' });
      expect(fake.prompts).toHaveLength(0);
    });
  });

  describe('audit and logs', () => {
    it('audits ids, the outcome and counts: never the request or a query', async () => {
      const logs: string[] = [];
      for (const m of ['log', 'warn', 'error', 'debug'] as const) {
        jest.spyOn(Logger.prototype, m).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')));
      }
      const CURRENT = "SELECT c.id FROM public.customers c WHERE c.tier = 'Zafiro Premium'";
      await draft({ request: 'add the account manager for Valentina Rojas', currentSql: CURRENT, history: [{ role: 'user', text: 'customers of Guadalajara' }] });
      answers(answer('DELETE FROM public.customers'));
      await draft();

      expect(audits()).toHaveLength(2);
      expect(audits()[0]).toMatchObject({ actorUserId: USER_ID, action: 'semantic_model.dataset_query_drafted', targetType: 'semantic_model', targetId: MODEL_ID });
      expect(audits()[0].meta).toEqual({
        semanticModelId: MODEL_ID,
        sourceKeys: ['shop-warehouse'],
        tableCount: 4,
        catalogTables: 4,
        refine: true,
        historyTurns: 1,
        outcome: 'drafted',
        calls: 1,
        problemCodes: [],
        traceId: 'trace-1',
      });
      expect(audits()[1].meta).toMatchObject({ outcome: 'refused', calls: 2, problemCodes: ['writes_data'], refine: false });

      const recorded = JSON.stringify(audits()) + logs.join('\n');
      for (const text of [REQUEST, 'account manager', 'Valentina', 'Guadalajara', 'Zafiro', 'SELECT', 'DELETE', 'public.customers', 'full_name']) {
        expect(recorded).not.toContain(text);
      }
    });
  });

  describe('refusals before any model call', () => {
    it('answers 403 while datasets from a query are switched off', async () => {
      settings = { semanticModel: { queryDatasets: { enabled: false } } };
      expect(await rejection(draft())).toMatchObject({ status: 403, code: 'QUERY_DATASETS_DISABLED' });
      expect(fake.prompts).toHaveLength(0);
      expect(discovery.listSchemas).not.toHaveBeenCalled();
    });

    it('answers 403 while the AI draft is switched off', async () => {
      settings = { semanticModel: { queryDatasets: { ai: { enabled: false } } } };
      expect(await rejection(draft())).toMatchObject({ status: 403, code: 'QUERY_DRAFT_DISABLED' });
      expect(fake.prompts).toHaveLength(0);
      expect(audits()).toEqual([]);
    });

    it('answers 404 for a model that does not exist', async () => {
      expect(await rejection(service.draft('missing', { request: REQUEST }, asAdmin(USER_ID)))).toMatchObject({ status: 404 });
    });

    it('answers 409 without an LLM provider, before the catalog is read', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      agentService.resolveAgentConfig.mockRejectedValue(new Error('no provider'));
      expect(await rejection(draft())).toMatchObject({ status: 409, code: 'LLM_NOT_CONFIGURED' });
      expect(discovery.listSchemas).not.toHaveBeenCalled();
    });

    it('needs the source of a model that has several', async () => {
      sources.sourcesOf.mockResolvedValue([SOURCE, OTHER_SOURCE]);
      expect(await rejection(draft())).toMatchObject({ status: 422, code: 'SOURCE_REQUIRED', details: { sourceKeys: ['shop-warehouse', 'crm'] } });
      expect(await rejection(draft({ sourceKeys: ['other'] }))).toMatchObject({ status: 422, code: 'SOURCE_NOT_FOUND' });
      expect(await rejection(draft({ sourceKeys: ['shop-warehouse', 'other'] }))).toMatchObject({ status: 422, code: 'SOURCE_NOT_FOUND' });
      expect(fake.prompts).toHaveLength(0);

      const res = await draft({ sourceKeys: ['shop-warehouse'] });
      expect(res.sql).toBe(GOOD_SQL);
      expect(res.reads.map((r) => r.sourceKey)).toEqual(['shop-warehouse', 'shop-warehouse']);
      expect(discovery.listSchemas).toHaveBeenCalledWith('c-1', 'shop');
    });

    describe('over several sources (#676)', () => {
      const ACROSS = 'SELECT c.id, c.name, a.label\nFROM shop_warehouse.public.customers c\nJOIN crm.public.audit_log a ON a.id = c.id';

      beforeEach(() => sources.sourcesOf.mockResolvedValue([SOURCE, OTHER_SOURCE]));

      it('sends the catalog of each chosen source with its tables named source.schema.table, and asks for DuckDB', async () => {
        answers(answer(ACROSS));
        const res = await draft({ sourceKeys: ['shop-warehouse', 'crm'] });
        expect(res.sql).toBe(ACROSS);
        expect(res.problems).toEqual([]);
        expect(res.reads).toEqual([
          { sourceKey: 'shop-warehouse', database: 'shop', schema: 'public', table: 'customers' },
          { sourceKey: 'crm', database: 'crm', schema: 'public', table: 'audit_log' },
        ]);
        expect(discovery.listSchemas).toHaveBeenCalledWith('c-1', 'shop');
        expect(discovery.listSchemas).toHaveBeenCalledWith('c-2', 'crm');

        const prompt = fake.prompts[0];
        expect(prompt).toContain('Dialect: DuckDB');
        expect(prompt).toContain('source.schema.table');
        expect(prompt).toMatch(/^shop_warehouse\.public\.customers \(table\)/m);
        expect(prompt).toMatch(/^crm\.public\.customers \(table\)/m);
        // No table without its source, and a foreign key written the same way
        expect(prompt).not.toMatch(/^public\.\w+ \(table\)/m);
        expect(prompt).toContain('-> shop_warehouse.public.customers');
        // Names only: no value of a row, and nothing was run
        expect(prompt).not.toContain(VALUES[0]);
        expect(discovery.executeQuery).not.toHaveBeenCalled();
        expect(discovery.getSampleData).not.toHaveBeenCalled();
      });

      it('refuses an answer that leaves the source out, then one that reads a table its source lacks', async () => {
        answers(answer(GOOD_SQL), answer('SELECT c.id FROM shop_warehouse.public.customers c JOIN crm.public.invoices i ON i.id = c.id'));
        const res = await draft({ sourceKeys: ['shop-warehouse', 'crm'] });
        expect(fake.prompts).toHaveLength(2);
        // A query that does not pass is never returned
        expect(res.sql).toBeNull();
        expect(res.problems).toEqual([expect.objectContaining({ code: 'unknown_table', table: 'crm.public.invoices' })]);
      });

      it('holds the query text of no other dataset', async () => {
        const marker = 'other_dataset_query_676';
        const stored = doc();
        const other: any = { name: 'big_orders', source: 'x', primary_key: ['id'], fields: [] };
        setDatasetQuery(other, `SELECT id FROM public.orders WHERE note <> '${marker}'`, ['shop-warehouse']);
        stored.semantic_model[0].datasets.push(other);
        await store.semanticModel.update({ where: { id: MODEL_ID }, data: { model: stored } });
        answers(answer(ACROSS));
        await draft({ sourceKeys: ['shop-warehouse', 'crm'] });
        expect(fake.prompts[0]).not.toContain(marker);
      });
    });

    it('answers 503 when the catalog cannot be read', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      discovery.listSchemas.mockRejectedValue(new Error('connection refused at 10.0.0.5'));
      const res = await rejection(draft());
      expect(res).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE', details: { reason: 'discovery_failed' } });
      expect(JSON.stringify(res)).not.toContain('10.0.0.5');
      expect(fake.prompts).toHaveLength(0);
    });

    it('answers 503 for a source without a catalog', async () => {
      discovery.supportsCatalog.mockResolvedValue(false);
      expect(await rejection(draft())).toMatchObject({ status: 503, code: 'CATALOG_UNAVAILABLE', details: { reason: 'catalog_not_supported' } });
    });
  });

  describe('a model call that fails', () => {
    it('answers 502 and audits the outcome when the provider fails', async () => {
      fake = fakeSuggestLlm(() => answer(GOOD_SQL), { throws: true });
      llmService.getChatModel.mockResolvedValue(fake.llm);
      const res = await rejection(draft());
      expect(res).toMatchObject({ status: 502, code: 'DRAFT_FAILED', details: { traceId: 'trace-1' } });
      expect(JSON.stringify(res)).not.toContain('provider unavailable');
      expect(audits()[0].meta).toMatchObject({ outcome: 'llm_error', calls: 1 });
    });

    it('answers 502 when the answer cannot be read', async () => {
      answers({ note: 'nothing useful' });
      expect(await rejection(draft())).toMatchObject({ status: 502, code: 'DRAFT_INVALID_RESPONSE' });
      expect(audits()[0].meta).toMatchObject({ outcome: 'invalid_response' });
    });
  });

  describe('the rate limit', () => {
    it('allows 20 requests per user and minute, then answers 429', async () => {
      for (let i = 0; i < QUERY_DRAFT_RATE_LIMIT; i += 1) await service.checkRateLimit(USER_ID);
      const err: any = await service.checkRateLimit(USER_ID).then(() => null, (e: unknown) => e);
      expect(QUERY_DRAFT_RATE_LIMIT).toBe(20);
      expect(err.getStatus()).toBe(429);
      expect(err.getResponse()).toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: expect.any(Number) } });
      // Another user is not affected
      await expect(service.checkRateLimit('u-2')).resolves.toBeUndefined();
    });
  });

  describe('one source by datasetSource (#1325)', () => {
    const NEW = { connectionId: '00000000-0000-4000-8000-0000000000c9', database: 'crm' };
    beforeEach(() => {
      store.dataConnection = { findMany: async () => [{ id: NEW.connectionId, name: 'CRM', dbType: 'postgresql' }] };
    });

    it('reads the catalog of a connection the model does not have, and stores no source', async () => {
      const before = JSON.stringify(store.semanticModel.rows);
      const res = await draft({ datasetSource: NEW });
      expect(res.sql).toBe(GOOD_SQL);
      expect(res.reads.every((r) => r.database === 'crm' && r.sourceKey !== SOURCE.key)).toBe(true);
      for (const name of ['listSchemas', 'listTables', 'listColumns']) {
        for (const call of discovery[name].mock.calls) expect(call.slice(0, 2)).toEqual([NEW.connectionId, 'crm']);
      }
      expect(JSON.stringify(store.semanticModel.rows)).toBe(before);
    });

    it('works on a model with no source yet, and with the key of a source among several', async () => {
      sources.sourcesOf.mockResolvedValue([]);
      expect((await draft({ datasetSource: NEW })).sql).toBe(GOOD_SQL);
      expect(await rejection(draft())).toMatchObject({ status: 409, code: 'MODEL_SOURCE_MISSING' });
      sources.sourcesOf.mockResolvedValue([SOURCE, OTHER_SOURCE]);
      expect((await draft({ datasetSource: { sourceKey: 'crm' } })).reads[0].sourceKey).toBe('crm');
      expect(await rejection(draft({ datasetSource: { sourceKey: 'nope' } }))).toMatchObject({ status: 400, code: 'UNKNOWN_SOURCE' });
    });

    it('a source for the whole connection: lists and wants the database asked for, and refuses a draft that names none or another', async () => {
      const whole = { ...SOURCE, connectionId: NEW.connectionId, databaseName: null };
      sources.sourcesOf.mockResolvedValue([whole]);
      const sql = 'SELECT c.id FROM crm.public.customers c';
      answers(answer('SELECT c.id FROM public.customers c'), answer(sql));
      const res = await draft({ datasetSource: NEW });
      expect(res).toMatchObject({ sql, reads: [{ sourceKey: SOURCE.key, database: 'crm' }], problems: [] });
      expect(fake.prompts).toHaveLength(2);
      expect(fake.prompts[0]).toContain('crm.public.customers');
      expect(fake.prompts[0]).toContain('A table name without its database is refused');
      expect(discovery.listTables.mock.calls[0].slice(0, 2)).toEqual([NEW.connectionId, 'crm']);

      answers(answer('SELECT c.id FROM shop.public.customers c'));
      expect(await draft({ datasetSource: NEW })).toMatchObject({ sql: null, problems: [{ code: 'unknown_table', table: 'shop.public.customers', suggestion: 'crm.public.customers' }] });
    });
  });
});
