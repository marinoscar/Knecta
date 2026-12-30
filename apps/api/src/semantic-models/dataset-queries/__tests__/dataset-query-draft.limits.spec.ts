import { Logger } from '@nestjs/common';
import { SourceChoiceService } from '../../sources/source-choice';
import { ContextExceedsModelWindowError } from '../../context/context-window';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { fakeSuggestLlm, type FakeSuggestLlm } from '../../suggestions/__tests__/fake-suggest-llm';
import { DRAFT_CATALOG_TOKEN_BUDGET } from '../dataset-query-draft.catalog';
import { MAX_REFUSED_SQL_IN_RETRY } from '../dataset-query-draft.prompt';
import { DatasetQueryDraftService } from '../dataset-query-draft.service';
import { asAdmin } from '../../../../test/helpers/people';

/**
 * QDS.5 (#671): what a draft does at its limits. A catalog read that fails, a
 * current query that does not parse, tables wider than the prompt, a refused
 * answer that is huge, and a request that ends in an error.
 */
const MODEL_ID = 'm-1';
const USER_ID = 'u-1';
const SOURCE = { key: 'shop-warehouse', connectionId: 'c-1', connectionName: 'Shop warehouse', dbType: 'postgresql', databaseName: 'shop' };
const DOC = { semantic_model: [{ name: 'shop', datasets: [{ name: 'customers', source: 'shop.public.customers', fields: [] }] }] };
const CUT = 'The catalog was cut to fit';

const column = (name: string) => ({ name, dataType: 'text', nativeType: 'text', isNullable: true, isPrimaryKey: false });
const reply = (sql: unknown) => ({ sql, explanation: 'Customers.', write_requested: false });

describe('DatasetQueryDraftService at its limits (QDS.5)', () => {
  let store: any;
  let fake: FakeSuggestLlm;
  let llmService: any;
  let discovery: any;
  let source: typeof SOURCE;
  let schemas: string[];
  let tablesOf: (schema: string) => string[];
  let columnsOf: (table: string) => ReturnType<typeof column>[];
  let service: DatasetQueryDraftService;

  function answers(...list: unknown[]) {
    let call = 0;
    fake = fakeSuggestLlm(() => list[Math.min(call++, list.length - 1)]);
    llmService.getChatModel.mockResolvedValue(fake.llm);
  }

  beforeEach(async () => {
    store = createFakePrisma();
    store.llmTrace = { create: jest.fn(async () => ({ id: 'trace-1' })) };
    await store.semanticModel.create({ data: { id: MODEL_ID, name: 'shop', model: DOC, modelVersion: 1, generationContext: null } });
    source = SOURCE;
    schemas = ['public'];
    tablesOf = () => ['customers', 'employees', 'orders'];
    columnsOf = () => [column('id'), column('name')];
    discovery = {
      supportsCatalog: jest.fn(async () => true),
      listSchemas: jest.fn(async () => ({ data: schemas.map((name) => ({ name, database: 'shop' })) })),
      listTables: jest.fn(async (_c: string, _d: string, schema: string) => ({
        data: tablesOf(schema).map((name) => ({ name, schema, database: 'shop', type: 'TABLE' })),
      })),
      listColumns: jest.fn(async (_c: string, _d: string, _s: string, table: string) => ({ data: columnsOf(table) })),
      getForeignKeys: jest.fn(async () => ({ data: [] })),
      listUniqueConstraints: jest.fn(async () => ({ data: [] })),
    };
    llmService = {
      resolveSemanticModelPhaseConfig: jest.fn(async () => ({ config: {}, info: { model: 'gpt-test', reasoningEffort: null, temperature: 0 } })),
      getChatModel: jest.fn(),
    };
    const agentService: any = { resolveAgentConfig: jest.fn(async () => ({ provider: 'openai', agentConfig: undefined })) };
    const settings: any = { getSettings: jest.fn(async () => ({})) };
    const sources: any = { sourcesOf: jest.fn(async () => [source]) };
    service = new DatasetQueryDraftService(store, llmService, agentService, settings, discovery, sources, new SourceChoiceService(store, { connectionsToUse: async () => [], assertNewSources: async () => undefined } as never));
    answers(reply('SELECT c.id FROM public.customers c'));
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const draft = (body: Record<string, unknown> = {}) => service.draft(MODEL_ID, { request: 'customers', ...body } as any, asAdmin(USER_ID));
  const blocks = (prompt: string) => (prompt.match(/^\S+ \((?:table|view)\)/gm) ?? []).map((b) => b.split(' ')[0]);
  const audits = () => store.auditEvent.rows as any[];

  describe('catalog reads', () => {
    it('reads columns without a log line per table', async () => {
      await draft();
      expect(discovery.listColumns).toHaveBeenCalledWith('c-1', 'shop', 'public', 'customers', { quiet: true });
    });

    it('counts a table whose columns could not be read as not listed, and says so', async () => {
      discovery.listColumns.mockImplementation(async (_c: string, _d: string, _s: string, table: string) => {
        if (table === 'orders') throw new Error('connection reset');
        return { data: columnsOf(table) };
      });
      const res = await draft();
      expect(blocks(fake.prompts[0])).toEqual(['public.customers', 'public.employees']);
      expect(fake.prompts[0]).toContain('1 more tables of the source are not listed here');
      expect(res.explanation).toContain(`${CUT}: 2 of 3 tables were considered`);
    });

    it('says how many schemas were not read: beyond the limit, or a listing that failed', async () => {
      schemas = ['public', 'sales'];
      discovery.listTables.mockImplementation(async (_c: string, _d: string, schema: string) => {
        if (schema === 'sales') throw new Error('permission denied');
        return { data: [{ name: 'customers', schema, database: 'shop', type: 'TABLE' }] };
      });
      const res = await draft();
      expect(fake.prompts[0]).toContain('The tables of 1 more schema of the source are not listed here');
      expect(res.explanation).toContain(`${CUT}: 1 of 1 tables were considered (public.customers). The tables of 1 more schema were not read.`);
    });
  });

  describe('a current query that does not parse', () => {
    it('still puts the tables it names first', async () => {
      tablesOf = () => [...Array.from({ length: 200 }, (_, i) => `staging_${String(i).padStart(3, '0')}`), 'zz_needed'];
      await draft({ request: 'fix it', currentSql: 'SELECT a.id FROM "public"."zz_needed" a WHERE (' });
      expect(blocks(fake.prompts[0])[0]).toBe('public.zz_needed');
    });
  });

  describe('tables wider than the prompt', () => {
    it('lists them by column name and type, with the columns left out counted, and says so', async () => {
      const wide = Array.from({ length: 150 }, (_, i) => ({ ...column(`a_rather_long_column_name_${i}`), comment: 'c'.repeat(600) }));
      columnsOf = () => wide;
      const res = await draft();
      const prompt = fake.prompts[0];
      expect(prompt).not.toContain('(no table could be listed)');
      expect(blocks(prompt).length).toBeGreaterThan(0);
      expect(prompt).toContain('columns (names and types only):');
      expect(prompt).toContain('    a_rather_long_column_name_0 text\n');
      expect(prompt).not.toContain('ccc');
      expect(prompt).toContain('some of their columns are not listed here');
      const section = prompt.split('(names only; you see no data)\n')[1].split('\n\n')[0];
      expect(section.length).toBeLessThanOrEqual(DRAFT_CATALOG_TOKEN_BUDGET * 4);
      expect(res.explanation).toContain(CUT);
      expect(res.explanation).toContain('No table fits whole');
    });

    it('counts the columns that do not fit', async () => {
      columnsOf = () => Array.from({ length: 150 }, (_, i) => ({ ...column(`${'n'.repeat(500)}_${i}`), comment: 'c'.repeat(600) }));
      await draft();
      expect(fake.prompts[0]).toMatch(/\(\d+ more columns not listed\)/);
    });
  });

  describe('letter case of table names', () => {
    const refusedFor = async (sql: string) => {
      answers(reply(sql));
      const res = await draft();
      return res.sql === null ? res.problems.map((p) => `${p.code} ${p.table}`) : 'drafted';
    };

    it('PostgreSQL: a bare name folds to lower case, a quoted one is itself', async () => {
      expect(await refusedFor('SELECT c.id FROM Public.CUSTOMERS c')).toBe('drafted');
      expect(await refusedFor('SELECT c.id FROM "public"."customers" c')).toBe('drafted');
      expect(await refusedFor('SELECT c.id FROM public."Customers" c')).toEqual(['unknown_table public.Customers']);
      expect(await refusedFor('SELECT c.id FROM "Public".customers c')).toEqual(['unknown_table Public.customers']);
      expect(fake.prompts).toHaveLength(2);
    });

    it('PostgreSQL: a mixed case table is reached only in quotes', async () => {
      tablesOf = () => ['Customers'];
      expect(await refusedFor('SELECT c.id FROM public."Customers" c')).toBe('drafted');
      expect(await refusedFor('SELECT c.id FROM public.Customers c')).toEqual(['unknown_table public.Customers']);
    });

    it('Snowflake: a bare name folds to upper case', async () => {
      source = { ...SOURCE, dbType: 'snowflake' };
      schemas = ['PUBLIC'];
      tablesOf = () => ['CUSTOMERS'];
      expect(await refusedFor('SELECT c.id FROM public.customers c')).toBe('drafted');
      expect(await refusedFor('SELECT c.id FROM public."customers" c')).toEqual(['unknown_table public.customers']);
    });

    it('MySQL, where it is a server setting: letter case is ignored', async () => {
      source = { ...SOURCE, dbType: 'mysql' };
      expect(await refusedFor('SELECT c.id FROM public.`Customers` c')).toBe('drafted');
    });
  });

  describe('the retry prompt', () => {
    it('carries the start of a huge refused query, and says it is cut', async () => {
      const huge = `SELECT c.id FROM public.nowhere c WHERE c.id IN (${Array.from({ length: 3000 }, (_, i) => i).join(', ')})`;
      answers(reply(huge), reply('SELECT c.id FROM public.customers c'));
      const res = await draft();
      expect(res.sql).toBe('SELECT c.id FROM public.customers c');
      expect(huge.length).toBeGreaterThan(MAX_REFUSED_SQL_IN_RETRY);
      expect(fake.prompts[1].length).toBeLessThan(fake.prompts[0].length + MAX_REFUSED_SQL_IN_RETRY + 1000);
      expect(fake.prompts[1]).toContain(`${huge.length - MAX_REFUSED_SQL_IN_RETRY} more characters are not shown`);
      expect(fake.prompts[1]).toContain('unknown_table');
    });
  });

  describe('a request that ends in an error is audited once', () => {
    const tooLarge = () =>
      new ContextExceedsModelWindowError({ phase: 'queryDraft', model: 'gpt-test', contextTokens: 10, promptTokens: 900000, modelWindowTokens: 128000 } as any);
    const failing = (error: Error) => ({ withStructuredOutput: () => ({ invoke: async () => Promise.reject(error) }), invoke: async () => Promise.reject(error) });

    it('CONTEXT_EXCEEDS_MODEL_WINDOW', async () => {
      llmService.getChatModel.mockResolvedValue(failing(tooLarge()));
      const thrown: any = await draft({ request: 'SECRETREQUEST' }).catch((e) => e);
      expect(thrown.getResponse().code).toBe('CONTEXT_EXCEEDS_MODEL_WINDOW');
      expect(audits()).toHaveLength(1);
      expect(audits()[0]).toMatchObject({ action: 'semantic_model.dataset_query_drafted', actorUserId: USER_ID, targetId: MODEL_ID });
      expect(audits()[0].meta).toMatchObject({
        outcome: 'context_exceeds_model_window',
        calls: 1,
        sourceKeys: ['shop-warehouse'],
        tableCount: 3,
        catalogTables: 3,
        refine: false,
      });
      expect(JSON.stringify(audits())).not.toContain('SECRETREQUEST');
    });

    it('CATALOG_UNAVAILABLE, before any model call', async () => {
      discovery.listSchemas.mockRejectedValue(new Error('SECRETERROR'));
      const thrown: any = await draft().catch((e) => e);
      expect(thrown.getResponse().code).toBe('CATALOG_UNAVAILABLE');
      expect(audits().map((a) => a.meta)).toEqual([expect.objectContaining({ outcome: 'catalog_unavailable', calls: 0, sourceKeys: ['shop-warehouse'] })]);
      expect(JSON.stringify(audits())).not.toContain('SECRETERROR');
    });

    it('an error without a code is `error`, and the error still leaves', async () => {
      discovery.supportsCatalog.mockRejectedValue(new TypeError('SECRETERROR'));
      await expect(draft()).rejects.toThrow(TypeError);
      expect(audits().map((a) => a.meta.outcome)).toEqual(['error']);
      expect(JSON.stringify(audits())).not.toContain('SECRETERROR');
    });

    it('an audit write that fails does not hide the error', async () => {
      discovery.listSchemas.mockRejectedValue(new Error('down'));
      store.auditEvent.create = jest.fn(async () => Promise.reject(new Error('audit down')));
      const thrown: any = await draft().catch((e) => e);
      expect(thrown.getResponse().code).toBe('CATALOG_UNAVAILABLE');
    });

    it('a model that is not found is not audited', async () => {
      await expect(service.draft('m-unknown', { request: 'customers' } as any, asAdmin(USER_ID))).rejects.toMatchObject({ status: 404 });
      expect(audits()).toEqual([]);
    });

    it('a request that ends in an answer is audited once', async () => {
      await draft();
      expect(audits().map((a) => a.meta.outcome)).toEqual(['drafted']);
    });
  });
});
