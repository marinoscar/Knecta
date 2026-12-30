/**
 * SCE.14 (#1348) on a real PostgreSQL with the real application: a generation
 * run over a context too large to go whole, from the prompt of a call to the
 * provenance stored on an element, to the section a person opens. The run is
 * started from a draft and then regenerated; the chat model is a stub.
 *
 * Opt-in with the context file specs (same variables as
 * semantic-model-context-files.pg): it drops, creates and drops
 * `<CONTEXT_FILES_IT_DATABASE>_provenance`, which is also the warehouse.
 *   CONTEXT_FILES_IT_DATABASE=context_files npx jest --config ./test/jest.config.js 'semantic-model-context-files\.pg'
 */
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import {
  OutputCapture,
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
  seedDatabase,
  useEnvironment,
  type RealApp,
} from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

/**
 * Describe and metrics have a small window, so each of their calls takes a part
 * of this context; relationships read it whole. A run takes the window from the
 * model of the phase, the check before it starts from the phase settings.
 */
jest.mock('../src/llm/model-windows', () => ({ modelWindowTokens: (_provider: string, model: string) => (model === 'small' ? 30_000 : 1_000_000) }));
jest.mock('../src/semantic-models/context/phase-windows', () => ({
  ...jest.requireActual('../src/semantic-models/context/phase-windows'),
  readPhaseWindows: async () =>
    Object.fromEntries(
      ['describe', 'relationships', 'domains', 'metrics', 'verifier', 'repair'].map((phase) => [
        phase,
        { phase, model: 'm', windowTokens: ['describe', 'metrics'].includes(phase) ? 30_000 : 1_000_000 },
      ]),
    ),
}));

const database = process.env.CONTEXT_FILES_IT_DATABASE && `${process.env.CONTEXT_FILES_IT_DATABASE}_provenance`;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(240_000);

const filler = 'columna y significado '.repeat(65);
const about = (table: string, mark: string) => `## Table ${table} ${mark}\n\nThe table ${table} ${mark} ${filler}\n\n`;
const GENERAL = '# How we work\n\nGENERAL_MARK the year starts in May.\n\n';
const NOTE = 'NOTE_MARK the envios table has one row per shipment. envios.estado is abierto or cerrado.';
/** Far more about one table than a call takes: some of it is held back. */
const DICTIONARY =
  GENERAL +
  Array.from({ length: 45 }, (_, i) => about('envios', `ENVIO${String(i).padStart(2, '0')}MARK`)).join('') +
  about('clientes', 'CLIENTEMARK') +
  about('envios and clientes', 'BOTHMARK');
/** Two parts of the same text, and one part that says the same twice. */
const TWIN = about('clientes', 'TWINMARK');
const TWICE = about('clientes', 'TWICEMARK') + about('clientes', 'TWICEMARK');
const SECRET_WORDS = /MARK|columna y significado|How we work|## Table/;

type Prompt = { name: string; prompt: string };

/** Describes what it is shown, picks every candidate and proposes one metric. */
function stubLlm(prompts: Prompt[]) {
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const describeTable = (prompt: string) => {
    const table = /Table: (?:[\w]+\.)?"?(\w+)/.exec(prompt)![1];
    const columns = prompt.slice(prompt.indexOf('## Column evidence'), prompt.indexOf('## Rules'));
    return {
      dataset: { name: table, label: table, description: `The ${table} table`, synonyms: [], instructions: null },
      fields: [...columns.matchAll(/^\{"name":"([^"]+)"/gm)].map(([, name]) => ({ name, label: name, description: `${name} column`, is_time: false, synonyms: [] })),
    };
  };
  const answers: Record<string, unknown> = {
    verify_model: { findings: [] },
    repair_model: { edits: [] },
    suggest_domains: { domains: [], unassigned: ['envios', 'clientes'] },
    propose_metrics: {
      metrics: [{ name: 'total_monto', expression: 'SUM(envios.monto)', description: 'Total', question: 'How much?', datasets: ['envios'], synonyms: [] }],
    },
  };
  return {
    invoke: async () => ({ content: 'OK', ...usage }),
    withStructuredOutput: (_schema: unknown, options?: { name?: string }) => ({
      invoke: async (messages: Array<{ content: unknown }>) => {
        const prompt = messages.map((m) => String(m.content)).join('\n');
        const name = options?.name ?? '';
        prompts.push({ name, prompt });
        const picked = [...prompt.matchAll(/^- (c\d+): /gm)].map(([, id]) => id);
        const parsed =
          name === 'describe_dataset'
            ? describeTable(prompt)
            : (answers[name] ?? { selected_candidate_ids: picked, proposed_relationships: [], relationships: [], model_metrics: [], model_ai_context: { instructions: 'Envios', synonyms: [] } });
        return { parsed, raw: { content: '', ...usage } };
      },
    }),
  };
}

/** A file cannot pass for a heading of the prompt: its `#` lines are escaped there. */
const asWritten = (prompt: string) => prompt.replace(/\\#/g, '#');

describeIfDb('Where an element of a large context comes from (PostgreSQL, #1348)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let connectionId: string;
  let modelId: string;
  const prompts: Prompt[] = [];
  const spies: jest.SpyInstance[] = [];

  const api = (method: 'get' | 'post' | 'put' | 'patch', path: string) =>
    request(real.app.getHttpServer())[method](`/api/semantic-models${path}`).set('Authorization', `Bearer ${token}`);

  async function finished(runId: string): Promise<void> {
    for (let i = 0; i < 600; i++) {
      const run = await db.semanticModelRun.findUniqueOrThrow({ where: { id: runId } });
      if (run.status === 'completed') return;
      if (run.status === 'failed' || run.status === 'cancelled') throw new Error(`run ${run.status}: ${run.errorMessage}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('run did not end');
  }

  const parts = () => db.semanticModelContextPart.findMany({ where: { semanticModelId: modelId }, orderBy: { position: 'asc' } });
  const sections = () =>
    db.semanticModelContextSection.findMany({ where: { part: { semanticModelId: modelId } }, orderBy: [{ part: { position: 'asc' } }, { position: 'asc' }] });
  const partNamed = async (title: string) => (await parts()).find((p) => p.title === title)!;
  const sectionsOfPart = async (title: string) => {
    const part = await partNamed(title);
    return (await sections()).filter((s) => s.partId === part.id);
  };
  /** The `provenance` the API gives, by `kind key`. */
  async function provenance(): Promise<Map<string, any[]>> {
    const rows = [];
    for (const kind of ['dataset', 'field', 'relationship', 'metric']) {
      rows.push(...(await api('get', `/${modelId}/elements?kind=${kind}&pageSize=100`).expect(200)).body.data.items);
    }
    return new Map(rows.map((r) => [`${r.kind} ${r.key}`, r.provenance ?? []]));
  }
  const open = (sectionId: string, model = modelId) => api('get', `/${model}/context/sections/${sectionId}`);

  const lastPrompt = (name: string, table?: string) =>
    asWritten([...prompts].reverse().find((p) => p.name === name && (!table || new RegExp(`Table: (?:\\w+\\.)?"?${table}\\b`).test(p.prompt)))!.prompt);

  /** Every section named by `entries` opens, and its text stood in the prompt. */
  async function expectOpensWhatStood(entries: any[], prompt: string): Promise<string[]> {
    const named = entries.filter((e) => e.sectionId);
    for (const entry of named) {
      const res = await open(entry.sectionId).expect(200);
      expect(res.body.data).toMatchObject({ id: entry.sectionId, partId: entry.partId });
      expect(prompt).toContain(res.body.data.text.trim());
    }
    return named.map((e) => e.sectionId as string);
  }

  /** The dataset `envios`: capped, only sections of its prompt, none of those held back. */
  async function expectEnviosFromItsPrompt(): Promise<void> {
    const prompt = lastPrompt('describe_dataset', 'envios');
    const heldBack = (await sectionsOfPart('dict.md')).filter((s) => /ENVIO\d\dMARK/.test(s.text) && !prompt.includes(s.text.trim()));
    expect(heldBack.length).toBeGreaterThan(5);

    const from = await provenance();
    const dataset = from.get('dataset envios')!;
    expect(dataset).toHaveLength(10);
    // Many sections do not push out what the notes and the data say
    expect(dataset.filter((e) => !e.sectionId).map((e) => e.kind)).toEqual(['note', 'profile']);
    const named = await expectOpensWhatStood(dataset, prompt);
    expect(named).toHaveLength(8);
    expect(new Set(named).size).toBe(8);

    for (const [key, entries] of from) {
      expect(entries.length).toBeLessThanOrEqual(10);
      if (!/^(dataset envios$|field envios\.)/.test(key)) continue;
      expect(entries.filter((e) => heldBack.some((s) => s.id === e.sectionId))).toEqual([]);
      await expectOpensWhatStood(entries, prompt);
    }
  }

  beforeAll(async () => {
    useEnvironment(database!, {});
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    const warehouse = await openClient(database!);
    await warehouse.query(`
      CREATE SCHEMA almacen;
      CREATE TABLE almacen.clientes (cliente_id int PRIMARY KEY, nombre text NOT NULL);
      CREATE TABLE almacen.envios (envio_id int PRIMARY KEY, cliente_id int NOT NULL REFERENCES almacen.clientes, estado text, monto numeric);
      INSERT INTO almacen.clientes SELECT g, 'Cliente ' || g FROM generate_series(1, 20) g;
      INSERT INTO almacen.envios SELECT g, 1 + g % 20, CASE WHEN g % 3 = 0 THEN 'abierto' ELSE 'cerrado' END, g FROM generate_series(1, 200) g;
      ANALYZE;
    `);
    await warehouse.end();
    real = await bootRealApp({ multipart: true });
    await real.app.listen(0, '127.0.0.1');
    db = prismaFor(database!);

    const { LlmService } = require('../src/llm/llm.service');
    const llm = real.module.get(LlmService, { strict: false }) as any;
    const model = stubLlm(prompts);
    const phases = ['describe', 'relationships', 'metrics', 'verifier', 'repair', 'domains'];
    spies.push(
      jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai'),
      jest.spyOn(llm, 'getEnabledProviders').mockResolvedValue([{ id: 'fake', name: 'openai', type: 'openai', enabled: true, isDefault: true }]),
      jest.spyOn(llm, 'resolveModelName').mockResolvedValue('fake-model'),
      jest.spyOn(llm, 'getSemanticModelPhaseModels').mockImplementation(async () => ({
        models: Object.fromEntries(phases.map((p) => [p, model])),
        info: Object.fromEntries(phases.map((p) => [p, { model: ['describe', 'metrics'].includes(p) ? 'small' : 'large', reasoningEffort: null, temperature: 0 }])),
      })),
    );

    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({ data: { email: 'ana.morales@example.com', userRoles: { create: { roleId: role.id } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: user.id, email: user.email, roles: ['admin'] });
    connectionId = randomUUID();
    await db.dataConnection.create({
      data: {
        id: connectionId,
        name: 'almacen',
        dbType: 'postgresql',
        host: pgSettings.host,
        port: pgSettings.port,
        databaseName: database!,
        username: pgSettings.user,
        encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
        useSsl: false,
        lastTestResult: true,
      },
    });

    // A draft holds the context; its parts go to the run and then to the model
    const selection = ['envios', 'clientes'].map((table) => ({ connectionId, database: database!, schema: 'almacen', table }));
    const draft = (await api('post', '/drafts').send({ name: 'Envios', connectionIds: [connectionId], selection }).expect(201)).body.data;
    const file = (title: string, text: string) => ({ kind: 'file', title, text });
    await api('put', `/drafts/${draft.id}/context`)
      .send({
        parts: [
          { kind: 'text', title: 'Notas', text: NOTE },
          file('dict.md', DICTIONARY),
          file('twin-a.md', TWIN),
          file('twin-b.md', TWIN),
          file('twice.md', TWICE),
        ],
      })
      .expect(200);
    const run = (await api('post', '/runs').send({ draftId: draft.id }).expect(201)).body.data;
    await finished(run.id);
    modelId = (await db.semanticModelRun.findUniqueOrThrow({ where: { id: run.id } })).semanticModelId!;
  });

  afterAll(async () => {
    spies.forEach((spy) => spy.mockRestore());
    await real?.close();
    await db?.$disconnect();
    await dropDatabase(database!);
  });

  describe('a run started from a draft', () => {
    it('took a part of the context for some calls and all of it for others', async () => {
      const run = await db.semanticModelRun.findFirstOrThrow({ where: { semanticModelId: modelId } });
      const report = (run.report as any).context;
      expect(report.mode).toBe('selected');
      expect(report.steps.some((s: any) => s.heldBack > 0)).toBe(true);
      // Relationships read everything; describe did not
      expect(lastPrompt('describe_dataset', 'envios')).not.toContain('TWINMARK');
      const relationships = prompts.find((p) => /select_relationships|relationship/.test(p.name))!;
      for (const mark of ['ENVIO00MARK', 'ENVIO44MARK', 'TWINMARK']) expect(asWritten(relationships.prompt)).toContain(mark);
    });

    it('names for a table only sections of its own prompt, ten entries at most, and each opens', async () => {
      await expectEnviosFromItsPrompt();
    });

    it('names whole parts where the call read the context whole, sections where it did not', async () => {
      const from = await provenance();
      const relationship = from.get('relationship envios_to_clientes')!;
      const dictionary = await partNamed('dict.md');
      expect(relationship).toContainEqual({ kind: 'document', partId: dictionary.id });
      expect(relationship.filter((e) => e.sectionId)).toEqual([]);

      const metric = from.get('metric total_monto')!;
      const named = await expectOpensWhatStood(metric, lastPrompt('propose_metrics'));
      expect(named.length).toBeGreaterThan(0);
      const stored = await sections();
      // Nothing that is only about the other table
      expect(named.filter((id) => !/envios/.test(stored.find((s) => s.id === id)!.text))).toEqual([]);
    });

    it('keeps apart two parts of one text, and one section twice in a part', async () => {
      const [twinA] = await sectionsOfPart('twin-a.md');
      const [twinB] = await sectionsOfPart('twin-b.md');
      const twice = await sectionsOfPart('twice.md');
      expect(twice).toHaveLength(2);
      expect(twice[0].text).toBe(twice[1].text);
      expect(twinA.text).toBe(twinB.text);
      const ids = [twinA.id, twinB.id, twice[0].id, twice[1].id];
      expect(new Set(ids).size).toBe(4);

      const named = (await provenance()).get('dataset clientes')!.flatMap((e) => e.sectionId ?? []);
      expect(named).toEqual(expect.arrayContaining(ids));
      for (const id of ids) await open(id).expect(200);
    });

    it('opens a section without writing its text or heading to a log or an audit row', async () => {
      const [target] = await sectionsOfPart('twin-a.md');
      const logged: string[] = [];
      const methods = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
        jest.spyOn(Logger.prototype, m).mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args))),
      );
      const output = new OutputCapture();
      const audits = await db.auditEvent.count();
      output.start();
      try {
        const res = await open(target.id).expect(200);
        expect(res.body.data).toMatchObject({ heading: expect.stringContaining('TWINMARK'), title: 'twin-a.md', kind: 'file' });
        await open(randomUUID()).expect(404);
      } finally {
        output.stop();
        methods.forEach((m) => m.mockRestore());
      }
      expect(logged.join('\n')).not.toMatch(SECRET_WORDS);
      expect(output.text).not.toMatch(SECRET_WORDS);
      expect(await db.auditEvent.count()).toBe(audits);
    });

    it('is not opened through another model', async () => {
      const [target] = await sectionsOfPart('twin-a.md');
      const other = await db.semanticModel.create({ data: { name: 'otro', connectionId, databaseName: 'x', status: 'ready', model: {} } });
      const res = await open(target.id, other.id).expect(404);
      expect(res.body.code).toBe('CONTEXT_SECTION_NOT_FOUND');
      await open(target.id, randomUUID()).expect(404);
    });
  });

  describe('sections stored by splitter version 1', () => {
    it('are split again by the first of two readers, once, under the ids provenance names', async () => {
      const part = await partNamed('dict.md');
      const before = (await sectionsOfPart('dict.md')).map((s) => s.id);
      // As version 1 stored them: ids of their own
      await db.$executeRaw`UPDATE semantic_model_context_sections SET id = gen_random_uuid() WHERE part_id = ${part.id}::uuid`;
      await db.semanticModelContextPart.update({ where: { id: part.id }, data: { sectionsSplitterVersion: 1 } });
      const old = (await sectionsOfPart('dict.md'))[1].id;

      const { ContextSectionsService } = require('../src/semantic-models/context/sections/context-sections.service');
      const service = real.module.get(ContextSectionsService, { strict: false }) as any;
      const original = service.rewrite.bind(service);
      // Slow, so that the second reader arrives while the first one splits
      const rewrite = jest.spyOn(service, 'rewrite').mockImplementation(async (tx: unknown, row: unknown) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return original(tx, row);
      });
      try {
        const [first, second] = await Promise.all([open(before[1]), open(before[2])]);
        expect([first.status, second.status]).toEqual([200, 200]);
        expect(rewrite).toHaveBeenCalledTimes(1);
        await open(old).expect(404);
        await open(before[1]).expect(200);
        expect(rewrite).toHaveBeenCalledTimes(1);
      } finally {
        rewrite.mockRestore();
      }
      expect((await sectionsOfPart('dict.md')).map((s) => s.id)).toEqual(before);
      expect((await partNamed('dict.md')).sectionsSplitterVersion).toBe(2);
    });
  });

  describe('a regeneration, after the context changed', () => {
    let changed: string;
    let removed: string;
    let kept: any[];

    it('leaves the old link of a changed or removed text with 404 and nothing else broken', async () => {
      const dictionary = await sectionsOfPart('dict.md');
      changed = dictionary.find((s) => s.text.includes('ENVIO00MARK'))!.id;
      removed = (await sectionsOfPart('twin-b.md'))[0].id;
      const untouched = dictionary.find((s) => s.text.includes('ENVIO05MARK'))!.id;
      const before = await provenance();

      const context = (await api('get', `/${modelId}/context`).expect(200)).body.data;
      const next = context.parts
        .filter((p: any) => p.title !== 'twin-b.md')
        .map((p: any) => ({ id: p.id, kind: p.kind, title: p.title, ...(p.title === 'dict.md' ? { text: DICTIONARY.replace('ENVIO00MARK columna', 'ENVIO00MARK otra') } : {}) }));
      await api('put', `/${modelId}/context`).set('If-Match', String(context.modelVersion)).send({ parts: next }).expect(200);

      for (const id of [changed, removed]) {
        const res = await open(id).expect(404);
        expect(res.body.code).toBe('CONTEXT_SECTION_NOT_FOUND');
      }
      await open(untouched).expect(200);
      await open((await sectionsOfPart('twin-a.md'))[0].id).expect(200);
      // The elements still say what they were made from
      expect(await provenance()).toEqual(before);
      await api('get', `/${modelId}/context`).expect(200);
    });

    it('records the sections of the new prompt and leaves an accepted element as it was', async () => {
      const model = await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } });
      const field = await db.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: modelId, kind: 'field', key: 'envios.estado' } });
      await api('patch', `/${modelId}/elements/${field.id}`).set('If-Match', String(model.modelVersion)).send({ reviewStatus: 'accepted' }).expect(200);
      kept = field.provenance as any[];
      expect(kept.length).toBeGreaterThan(0);

      prompts.length = 0;
      const run = (await api('post', `/${modelId}/runs`).send({ scope: 'datasets', datasets: ['envios'] }).expect(201)).body.data;
      await finished(run.id);

      await expectEnviosFromItsPrompt();
      const from = await provenance();
      const named = from.get('dataset envios')!.map((e) => e.sectionId);
      expect(named).not.toContain(changed);
      expect(from.get('field envios.estado')).toEqual(kept);
    });
  });
});
