/**
 * #827: synonym suggestions for many fields as a background job, against a real
 * PostgreSQL: the unique index, the claim, cancel, a stopped or dead process,
 * the 24 hour retention, and what reaches a log, the audit and the model. Only
 * the chat model is fake; two Prisma clients stand for two API processes.
 *
 * Opt-in: runs only when SYNONYM_JOBS_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). Its sweeps and its purge read the whole job table, so
 * give it a database of its own. It deletes what it creates.
 *   SYNONYM_JOBS_IT_DATABASE=synonym_jobs POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js 'semantic-model-synonym-jobs\.pg'
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { format } from 'util';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { JobRunner } from '../src/common/jobs/job-runner';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { bulkPromptFields, grounded } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { SuggestionsController } from '../src/semantic-models/suggestions/suggestions.controller';
import { SuggestionsService } from '../src/semantic-models/suggestions/suggestions.service';
import { SynonymJobRetentionTask } from '../src/semantic-models/suggestions/synonym-job-retention.task';
import { SYNONYM_JOB, SYNONYM_JOB_KEPT_MS, SynonymJobsService } from '../src/semantic-models/suggestions/synonym-jobs.service';
import type { AccessLevel } from '../src/access/access-items';
import { AccessService } from '../src/access/access.service';
import { openAccess } from './helpers/open-access';
import { asAdmin } from './helpers/people';

const database = process.env.SYNONYM_JOBS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(60000);

/** Each is planted somewhere a job reads or writes text, and must reach no log line, audit row or job column. */
const SECRET = {
  modelContext: 'ZQCONTEXT-saved',
  requestContext: 'ZQCONTEXT-request',
  description: 'ZQDESCRIPTION',
  synonym: 'ZQSYNONYM',
  suggestion: 'ZQSUGGESTION',
  reason: 'ZQREASON',
  provider: 'ZQPROVIDERMESSAGE',
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until<T>(read: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let i = 0; i < 800; i++) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await sleep(25);
  }
  throw new Error('timed out');
}

/** What the fake model does with a batch, by its field names. */
type Behaviour = 'answer' | 'hold' | 'fail';

describeIfDb('synonym suggestion jobs (PostgreSQL)', () => {
  let db: PrismaClient;
  /** The client of the second process. */
  let db2: PrismaClient;
  /** Who starts the jobs; without semantic_models:write in the tests that say so. */
  let owner: string;
  let stranger: string;
  let modelId: string;
  const userIds: string[] = [];
  const modelIds: string[] = [];

  let settings: any;
  let behaviour: (names: string[]) => Behaviour;
  /** Field names of every batch sent to the model. */
  let asked: string[][] = [];
  /** Answers every batch that is held. */
  let held: Array<() => void> = [];
  const runners: JobRunner[] = [];
  let logged: string[] = [];

  const WRITE = ['semantic_models:read', 'semantic_models:write'];
  const READ = ['semantic_models:read'];
  const as = (id: string, permissions: string[] = READ) => ({ id, permissions, roles: ['contributor'] });
  const releaseAll = () => held.splice(0).forEach((open) => open());

  const llm = () => ({
    withStructuredOutput: () => ({
      invoke: async (messages: Array<{ content: string }>) => {
        const prompt = String(messages[0].content);
        const names = bulkPromptFields(prompt);
        asked.push(names);
        const what = behaviour(names);
        if (what === 'hold') await new Promise<void>((open) => held.push(open));
        // A provider error can quote the prompt it was given
        if (what === 'fail') throw new Error(`${SECRET.provider}: ${prompt}`);
        return {
          parsed: {
            fields: names.map((name) => ({ name, suggestions: [grounded(`${SECRET.suggestion} ${name}`, SECRET.reason)] })),
          },
          raw: { content: '', usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } },
        };
      },
    }),
  });

  const suggestionsService = (prisma: PrismaClient) =>
    new SuggestionsService(
      prisma as unknown as PrismaService,
      {
        resolveSemanticModelPhaseConfig: async () => ({ config: {}, info: { model: 'm', reasoningEffort: null, temperature: 0 } }),
        getChatModel: async () => llm(),
      } as never,
      { resolveAgentConfig: async () => ({ provider: 'openai' }) } as never,
      { getSettings: async () => settings } as never,
    );

  /** One API process: its own runner and database client. `level` is what everyone has on every model. */
  const apiProcess = (prisma: PrismaClient = db, level: AccessLevel | null = 'edit') => {
    const runner = new JobRunner();
    const access = openAccess(prisma);
    access.levelFor = () => level;
    runners.push(runner);
    return { runner, jobs: new SynonymJobsService(prisma as unknown as PrismaService, suggestionsService(prisma), runner, access) };
  };
  type Api = ReturnType<typeof apiProcess>;

  const done = (api: Api, jobId: string) => api.runner.held(SYNONYM_JOB).get(jobId)?.run?.done ?? Promise.resolve();
  const read = (api: Api, jobId: string, model = modelId) => api.jobs.get(model, jobId, as(owner));
  /** Until the batch of f0-f4 is stored and the batch of f5 is held. */
  const firstBatchStored = async (jobId: string) =>
    until(async () => {
      const row = await db.semanticModelSuggestionJob.findUniqueOrThrow({ where: { id: jobId } });
      return (row.result as any)?.items.length === 5 && held.length === 1;
    });
  const holdSecondBatch = () => {
    behaviour = (names) => (names.includes('f5') ? 'hold' : 'answer');
  };

  const audits = async (actor = owner) =>
    (await db.auditEvent.findMany({ where: { actorUserId: actor }, orderBy: { createdAt: 'asc' } })).map((row) => ({
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      meta: row.meta as any,
    }));

  const newUser = async (name: string) => {
    const { id } = await db.user.create({ data: { email: `${name}-${randomUUID()}@example.com` } });
    userIds.push(id);
    return id;
  };

  const newModel = async () => {
    const field = (name: string, extra: object = {}) => ({
      name,
      description: `${SECRET.description} of ${name}`,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
      ...extra,
    });
    const fields = Array.from({ length: 6 }, (_, i) => field(`f${i}`));
    const document = {
      semantic_model: [
        {
          name: 's',
          datasets: [{ name: 'd', source: 'a.b.c', fields: [...fields, field('named', { ai_context: { synonyms: [SECRET.synonym] } })] }],
        },
      ],
    };
    const { id } = await db.semanticModel.create({
      data: { name: `synonym jobs ${randomUUID()}`, model: document as any, generationContext: SECRET.modelContext },
    });
    await db.semanticModelElement.createMany({
      data: [...fields.map((f) => f.name), 'named'].map((name) => ({ semanticModelId: id, kind: 'field' as const, key: `d.${name}` })),
    });
    modelIds.push(id);
    return id;
  };

  /** Everything a suggestion must leave as it was. */
  const stored = async (id = modelId) => ({
    model: await db.semanticModel.findUniqueOrThrow({ where: { id } }),
    elements: await db.semanticModelElement.findMany({ where: { semanticModelId: id }, orderBy: { key: 'asc' } }),
  });

  const expectNoSecrets = (value: unknown) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of Object.values(SECRET)) expect(text).not.toContain(secret);
  };

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    db = new PrismaClient({ datasourceUrl });
    db2 = new PrismaClient({ datasourceUrl });
  });

  beforeEach(async () => {
    settings = { semanticModel: { describe: { columnsPerCall: 5 } } };
    behaviour = () => 'answer';
    asked = [];
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(format(...args)));
    }
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(format(...args)));
    }
    owner = await newUser('lucia.herrera');
    stranger = await newUser('diego.ramirez');
    modelId = await newModel();
  });

  afterEach(async () => {
    releaseAll();
    await Promise.all(runners.splice(0).map((runner) => runner.shutdown()));
    jest.restoreAllMocks();
    await db.auditEvent.deleteMany({ where: { actorUserId: { in: userIds } } });
    // Cascades to their jobs, elements and traces
    await db.semanticModel.deleteMany({ where: { id: { in: modelIds.splice(0) } } });
    await db.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  });

  afterAll(async () => {
    await db.$disconnect();
    await db2.$disconnect();
  });

  it('completes with nobody waiting, shows progress that never goes down, and leaves the model as it was', async () => {
    const api = apiProcess();
    behaviour = () => 'hold';
    const before = await stored();
    const { jobId, progress } = await api.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    expect(progress).toMatchObject({ kind: 'suggest_synonyms', status: 'running', percent: 0, canCancel: true, canRetry: false });

    const percents = [progress.percent];
    const watch = async () => {
      let view = await read(api, jobId);
      while (view.progress.status === 'running') {
        // Nothing of the result is sent with a poll
        expect(view.result).toBeNull();
        percents.push(view.progress.percent);
        if (held.length > 0) releaseAll();
        await sleep(20);
        view = await read(api, jobId);
      }
      percents.push(view.progress.percent);
      return view;
    };
    const view = await watch();

    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBe(100);
    expect(view.progress).toMatchObject({ status: 'completed', errorCode: null, canCancel: false });
    expect(view.progress.steps.map((s) => [s.key, s.state, s.done, s.total])).toEqual([
      ['read_fields', 'done', null, null],
      ['ask_model', 'done', 6, 6],
      ['check_suggestions', 'done', 6, 6],
    ]);
    expect(view.result!.items.map((i) => i.field)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    expect(view.result).toMatchObject({ skipped: [], fieldCount: 6, batches: 2, truncated: false });
    expect(await stored()).toEqual(before);
  });

  it('gives one job to two simultaneous starts of one person, and one to each other person', async () => {
    behaviour = () => 'hold';
    const a = apiProcess(db);
    const b = apiProcess(db2);
    const results = await Promise.allSettled([
      a.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner)),
      b.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner)),
    ]);
    const started = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const refused = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
    expect(started).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0].getStatus()).toBe(409);
    expect(refused[0].getResponse()).toMatchObject({ code: 'SUGGESTIONS_RUNNING', details: { jobId: started[0].jobId } });
    expect(await db.semanticModelSuggestionJob.count({ where: { semanticModelId: modelId } })).toBe(1);

    await expect(b.jobs.start(modelId, { mode: 'grounded' }, asAdmin(stranger))).resolves.toBeDefined();
    // Another model is another job
    await expect(a.jobs.start(await newModel(), { mode: 'grounded' }, asAdmin(owner))).resolves.toBeDefined();
  });

  it.each([
    ['the process that runs it', true],
    ['another process', false],
  ])('keeps the answered batch when it is cancelled from %s', async (_name, same) => {
    holdSecondBatch();
    const a = apiProcess(db);
    const b = apiProcess(db2);
    const before = await stored();
    const { jobId } = await a.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await firstBatchStored(jobId);
    const reached = (await read(a, jobId)).progress.percent;
    expect(reached).toBeGreaterThan(0);

    const answer = await (same ? a : b).jobs.cancel(modelId, jobId, as(owner));
    expect(answer.progress.canCancel).toBe(false);
    // The other process finds the request with its next sign of life
    if (!same) await a.runner.held(SYNONYM_JOB).get(jobId)!.claim.isHeld();
    await done(a, jobId);

    const view = await read(b, jobId);
    expect(view.progress).toMatchObject({ status: 'cancelled', errorCode: null });
    expect(view.progress.percent).toBeGreaterThanOrEqual(reached);
    expect(view.result!.items.map((i) => i.field)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
    expect(view.result!.skipped).toEqual([]);
    expect((await audits()).map((a) => a.meta.outcome)).toEqual(['cancelled']);
    expect(await stored()).toEqual(before);

    await expect(a.jobs.cancel(modelId, jobId, as(owner))).rejects.toMatchObject({
      status: 409,
      response: { code: 'SUGGESTIONS_NOT_RUNNING' },
    });
  });

  it('skips a batch that takes too long and keeps the others; fails with llm_timeout when every one does', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    // The shortest limit a person can set is 10 s; the test waits for less
    const limit = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(1500));
    settings.semanticModel.llm = { callTimeoutSeconds: 10 };
    holdSecondBatch();
    const api = apiProcess();

    const first = await api.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await done(api, first.jobId);
    const view = await read(api, first.jobId);
    expect(limit).toHaveBeenCalledWith(10000);
    expect(view.progress.status).toBe('completed');
    expect(view.result!.items).toHaveLength(5);
    expect(view.result!.skipped).toMatchObject([{ dataset: 'd', field: 'f5', reason: 'llm_timeout' }]);

    behaviour = () => 'hold';
    const second = await api.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await done(api, second.jobId);
    expect((await read(api, second.jobId)).progress).toMatchObject({ status: 'failed', errorCode: 'llm_timeout' });
    expect((await audits()).map((a) => [a.meta.outcome, a.meta.failedBatches])).toEqual([
      ['partial', 1],
      ['failed', 2],
    ]);
  });

  it('fails with suggestions_failed when every model call fails, logging nothing the provider said', async () => {
    behaviour = () => 'fail';
    const api = apiProcess();
    const { jobId } = await api.jobs.start(modelId, { mode: 'grounded', context: SECRET.requestContext }, asAdmin(owner));
    await done(api, jobId);

    const view = await read(api, jobId);
    expect(view.progress).toMatchObject({ status: 'failed', errorCode: 'suggestions_failed' });
    expect(view.result!.items).toEqual([]);
    expect(view.result!.skipped.map((s) => s.reason)).toEqual(Array(6).fill('llm_error'));
    const [entry, ...rest] = await audits();
    expect(rest).toEqual([]);
    expect(entry.meta).toMatchObject({ outcome: 'failed', errorCode: 'suggestions_failed' });
    expect(logged.length).toBeGreaterThan(0);
    expectNoSecrets(logged.join('\n'));
    expectNoSecrets(entry);
  });

  it('writes one audit entry per job, and holds no text of the model or the answer outside the result', async () => {
    const api = apiProcess();
    const { jobId } = await api.jobs.start(modelId, { mode: 'grounded', context: SECRET.requestContext }, asAdmin(owner));
    await done(api, jobId);
    // The sweep and the purge of a finished job write no second one
    await api.runner.sweep(SYNONYM_JOB);
    await api.jobs.purgeExpired();

    const all = await audits();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ action: 'semantic_model.suggestions_requested', targetType: 'semantic_model', targetId: modelId });
    expect(Object.keys(all[0].meta).sort()).toEqual(
      [
        'semanticModelId', 'jobId', 'target', 'bulk', 'mode', 'contextUsed', 'fieldCount', 'datasetCount', 'batches', 'failedBatches',
        'count', 'conflicts', 'outcome', 'skippedCount', 'truncated', 'traceIds',
      ].sort(),
    );
    expect(all[0].meta).toMatchObject({ jobId, bulk: true, target: 'synonyms', contextUsed: 'override', fieldCount: 6, batches: 2, count: 6, outcome: 'ok' });
    expectNoSecrets(all);
    expectNoSecrets(logged.join('\n'));

    const { result, ...columns } = await db.semanticModelSuggestionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(JSON.stringify(result)).toContain(SECRET.suggestion);
    expectNoSecrets(columns);
  });

  it('ends a job of a stopped process as interrupted with its answered batch, once', async () => {
    holdSecondBatch();
    const a = apiProcess(db);
    const b = apiProcess(db2);
    const before = await stored();
    const { jobId } = await a.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await firstBatchStored(jobId);
    const reached = (await read(a, jobId)).progress.percent;

    // A job that gives signs of life is left alone
    await b.runner.sweep(SYNONYM_JOB);
    expect((await read(b, jobId)).progress.status).toBe('running');

    await a.runner.shutdown();
    await Promise.all([b.runner.sweep(SYNONYM_JOB), apiProcess(db).runner.sweep(SYNONYM_JOB)]);

    const view = await read(b, jobId);
    expect(view.progress).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
    expect(view.progress.percent).toBeGreaterThanOrEqual(reached);
    expect(view.result!.items.map((i) => i.field)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
    const all = await audits();
    expect(all.map((a) => a.meta.outcome)).toEqual(['interrupted']);
    expectNoSecrets(all);
    expectNoSecrets(logged.join('\n'));
    expect(await stored()).toEqual(before);
    // Nobody asks the model again for what was paid for
    expect(asked).toHaveLength(2);
    // The person can ask again
    behaviour = () => 'answer';
    await expect(b.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner))).resolves.toBeDefined();
  });

  it('refuses the late answer of a process that went silent and was swept', async () => {
    holdSecondBatch();
    const a = apiProcess(db);
    const b = apiProcess(db2);
    const { jobId } = await a.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await firstBatchStored(jobId);
    const running = done(a, jobId);

    await db.semanticModelSuggestionJob.update({ where: { id: jobId }, data: { heartbeatAt: new Date(Date.now() - 60 * 60 * 1000) } });
    await b.runner.sweep(SYNONYM_JOB);
    const swept = await db.semanticModelSuggestionJob.findUniqueOrThrow({ where: { id: jobId } });
    expect(swept).toMatchObject({ status: 'failed', errorCode: 'interrupted', claimToken: null });

    releaseAll();
    await running;
    expect(await db.semanticModelSuggestionJob.findUniqueOrThrow({ where: { id: jobId } })).toEqual(swept);
    expect((await audits()).map((a) => a.meta.outcome)).toEqual(['interrupted']);
  });

  it('ends a cancelled job of a stopped process as cancelled', async () => {
    holdSecondBatch();
    const a = apiProcess(db);
    const b = apiProcess(db2);
    const { jobId } = await a.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await firstBatchStored(jobId);

    await b.jobs.cancel(modelId, jobId, as(owner));
    await a.runner.shutdown();
    await b.runner.sweep(SYNONYM_JOB);

    const view = await read(b, jobId);
    expect(view.progress).toMatchObject({ status: 'cancelled', errorCode: null });
    expect(view.result!.items).toHaveLength(5);
    expect((await audits()).map((a) => a.meta.outcome)).toEqual(['cancelled']);
  });

  it('goes away with its model while it runs, without an audit entry or a new row', async () => {
    holdSecondBatch();
    const api = apiProcess();
    const { jobId } = await api.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    await firstBatchStored(jobId);
    const running = done(api, jobId);

    await db.semanticModel.delete({ where: { id: modelId } });
    releaseAll();
    await running;

    expect(await db.semanticModelSuggestionJob.count({ where: { id: jobId } })).toBe(0);
    await expect(read(api, jobId)).rejects.toMatchObject({ status: 404 });
    expect(await audits()).toEqual([]);
    expect(api.runner.held(SYNONYM_JOB).size).toBe(0);
  });

  it('is read and stopped by its owner and by who may write semantic models; 404 for anyone else', async () => {
    behaviour = () => 'hold';
    const api = apiProcess();
    const { jobId } = await api.jobs.start(modelId, { mode: 'grounded' }, asAdmin(owner));
    const otherModel = await newModel();
    const notFound = { status: 404, response: { code: 'SUGGESTIONS_NOT_FOUND' } };

    await expect(api.jobs.get(modelId, jobId, as(stranger))).rejects.toMatchObject(notFound);
    await expect(api.jobs.cancel(modelId, jobId, as(stranger))).rejects.toMatchObject(notFound);
    await expect(api.jobs.latest(modelId, stranger)).rejects.toMatchObject(notFound);
    await expect(api.jobs.get(otherModel, jobId, as(owner, WRITE))).rejects.toMatchObject(notFound);
    await expect(api.jobs.cancel(otherModel, jobId, as(owner, WRITE))).rejects.toMatchObject(notFound);
    expect((await db.semanticModelSuggestionJob.findUniqueOrThrow({ where: { id: jobId } })).cancelRequestedAt).toBeNull();

    await expect(api.jobs.get(modelId, jobId, as(owner))).resolves.toMatchObject({ jobId });
    // The role permission is not enough without the level on the model
    for (const level of [null, 'use'] as const) {
      const limited = apiProcess(db, level).jobs;
      await expect(limited.get(modelId, jobId, as(stranger, WRITE))).rejects.toMatchObject(notFound);
      await expect(limited.cancel(modelId, jobId, as(stranger, WRITE))).rejects.toMatchObject(notFound);
      await expect(limited.get(modelId, jobId, as(owner))).resolves.toMatchObject({ jobId });
    }
    await expect(api.jobs.get(modelId, jobId, as(stranger, WRITE))).resolves.toMatchObject({ jobId });
    await expect(api.jobs.cancel(modelId, jobId, as(stranger, WRITE))).resolves.toMatchObject({ jobId });
  });

  it('keeps a job and its suggestions for 24 hours after it ended, and a running one whatever its age', async () => {
    const api = apiProcess();
    const HOUR = 60 * 60 * 1000;
    const row = async (status: 'running' | 'completed' | 'failed' | 'cancelled', finishedAgo: number | null) => {
      const userId = await newUser(`ana.morales`);
      const { id } = await db.semanticModelSuggestionJob.create({
        data: {
          semanticModelId: modelId,
          userId,
          status,
          steps: [],
          startedAt: new Date(Date.now() - 100 * HOUR),
          finishedAt: finishedAgo === null ? null : new Date(Date.now() - finishedAgo),
        },
      });
      return id;
    };
    for (const status of ['completed', 'failed', 'cancelled'] as const) await row(status, SYNONYM_JOB_KEPT_MS + 60_000);
    const kept = [await row('completed', SYNONYM_JOB_KEPT_MS - 60_000), await row('running', null)];

    await new SynonymJobRetentionTask(api.jobs).handleCron();

    const left = (await db.semanticModelSuggestionJob.findMany({ where: { semanticModelId: modelId }, select: { id: true } })).map((r) => r.id);
    expect(SYNONYM_JOB_KEPT_MS).toBe(24 * HOUR);
    expect(left.sort()).toEqual(kept.sort());
  });

  describe('over HTTP', () => {
    let app: NestFastifyApplication;
    let api: Api;
    let port: number;

    beforeEach(async () => {
      api = apiProcess();
      // The guard of the routes' permissions has its own tests; this one says who is signed in
      const signedIn = {
        canActivate: (context: { switchToHttp(): { getRequest(): any } }) => {
          const request = context.switchToHttp().getRequest();
          const permissions = String(request.headers['x-permissions']).split(',');
          const role = { name: 'contributor', rolePermissions: permissions.map((name) => ({ permission: { name } })) };
          request.user = { ...as(request.headers['x-user'], permissions), userRoles: [{ role }] };
          return true;
        },
      };
      const module = await Test.createTestingModule({
        controllers: [SuggestionsController],
        providers: [
          { provide: AccessService, useValue: openAccess(db) },
          { provide: SuggestionsService, useValue: suggestionsService(db) },
          { provide: SynonymJobsService, useValue: api.jobs },
          { provide: SemanticModelElementsService, useValue: { ensureRows: async () => undefined } },
        ],
      })
        .overrideGuard(JwtAuthGuard).useValue(signedIn)
        .overrideGuard(RolesGuard).useValue(signedIn)
        .overrideGuard(PermissionsGuard).useValue(signedIn)
        .compile();
      app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
      app.useGlobalFilters(new HttpExceptionFilter());
      await app.listen(0, '127.0.0.1');
      port = (app.getHttpServer().address() as AddressInfo).port;
    });

    afterEach(async () => {
      await app.close();
    });

    /** One connection per request, closed with the answer: the client is gone afterwards. */
    const call = (method: string, path: string, user: string, permissions = READ, body?: object) =>
      new Promise<{ status: number; body: any }>((resolve, reject) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port,
            method,
            path: `/semantic-models/${modelId}/suggestions/synonyms${path}`,
            agent: false,
            headers: { 'x-user': user, 'x-permissions': permissions.join(','), ...(body ? { 'content-type': 'application/json' } : {}) },
          },
          (response) => {
            let text = '';
            response.on('data', (chunk) => (text += chunk));
            response.on('end', () => resolve({ status: response.statusCode!, body: JSON.parse(text) }));
          },
        );
        request.on('error', reject);
        request.end(body ? JSON.stringify(body) : undefined);
      });

    it('answers 202 before the model does, and the result is read after the client left', async () => {
      behaviour = () => 'hold';
      expect((await call('GET', '/latest', owner)).status).toBe(404);

      const started = await call('POST', '', owner, WRITE, { mode: 'grounded' });
      expect(started.status).toBe(202);
      expect(started.body).toMatchObject({ jobId: expect.any(String), progress: { status: 'running' } });
      const { jobId } = started.body;
      const again = await call('POST', '', owner, WRITE, { mode: 'grounded' });
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'SUGGESTIONS_RUNNING', details: { jobId } });

      await until(() => held.length === 2);
      releaseAll();
      await done(api, jobId);

      const latest = await call('GET', '/latest', owner);
      expect(latest.status).toBe(200);
      expect(latest.body).toMatchObject({ jobId, mode: 'grounded', progress: { status: 'completed', percent: 100 } });
      expect(latest.body.result.items).toHaveLength(6);
      expect((await call('GET', `/${jobId}`, owner)).body).toEqual(latest.body);
      expect((await call('GET', `/${jobId}`, stranger, WRITE)).body).toEqual(latest.body);
      expect((await call('GET', `/${jobId}`, stranger)).status).toBe(404);
      expect((await call('GET', '/latest', stranger, WRITE)).status).toBe(404);
      for (const column of ['claimToken', 'heartbeatAt', 'cancelRequestedAt', 'userId']) {
        expect(JSON.stringify(latest.body)).not.toContain(column);
      }
    });

    it('cancels with 202, then 409 once the job has ended', async () => {
      holdSecondBatch();
      const { body } = await call('POST', '', owner, WRITE, { mode: 'grounded' });
      await firstBatchStored(body.jobId);

      expect((await call('POST', `/${body.jobId}/cancel`, stranger)).status).toBe(404);
      const cancelled = await call('POST', `/${body.jobId}/cancel`, owner);
      expect(cancelled.status).toBe(202);
      expect(cancelled.body.progress.canCancel).toBe(false);
      await done(api, body.jobId);
      const late = await call('POST', `/${body.jobId}/cancel`, owner);
      expect(late.status).toBe(409);
      expect(late.body.code).toBe('SUGGESTIONS_NOT_RUNNING');
    });
  });
});
