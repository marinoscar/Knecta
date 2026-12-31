/**
 * #644: a run over one connection and database is what it was before runs had
 * sources. The expectations in
 * `../generation-replay/snapshots/single-source.json` were written by this
 * spec running against the code of commit 4343eac0 (the last commit before
 * generation took several sources): the harness files it imports exist there
 * with the same signatures. They are never rewritten from newer code to make
 * a difference pass. A later issue that changes this output on purpose writes
 * them again, after its whole difference was read, and says so here:
 * - #1345: the metric prompt lists the values of columns with few of them and
 *   has a rule about them; a metric has the checks `fan_out` and
 *   `filter_values` and their evidence; `check_metrics` sends their statements
 *   (10 to 22 warehouse calls); each profiled table says which rows were read.
 * - #1347: the run report has the phase `collect_evidence` (`skipped` here,
 *   the replay has no evidence store). Nothing else differs.
 * - #1348: element rows have `provenance` (`profile` and `catalog` only, the
 *   replay has no context and no SQL). Prompts, documents, hashes and reports
 *   are the same.
 * - #1350: the run report counts how many metrics ran and how their checks ended
 *   (`metrics.ran`, `metrics.checks`). Nothing else differs.
 * - #1490: the describe and metric prompts ask for `number_format` and the run
 *   report has `numberFormats` (all 0, the recorded answers propose none).
 *   Documents, hashes and element rows are the same.
 * - #1556: the describe prompt has field `instructions`, a rule and an example
 *   for one meaning stored in several forms, and lists every value of a column
 *   with few of them (up to 50, not 5). The run report has
 *   `describe.fieldsWithInstructions` (0, the recorded answers give none).
 *   Other prompts, documents, hashes and element rows are the same.
 *
 * Covers a full run on the fixture suite (recorded answers, DuckDB), a
 * regeneration of one dataset, a retry of a failed table and a small run on a
 * named engine: every model prompt, the stored document and its hash, the
 * element rows and the run report. Timings and write dates are left out.
 */
import * as fs from 'fs';
import * as path from 'path';
import { duckEngine, fixtureDiscovery, type Engine } from '../generation-replay/fixture-warehouse';
import { loadAnswers, replayModel } from '../generation-replay/replay-model';
import { runReplay } from '../generation-replay/run-replay';
import { regenerationContext, runRegeneration } from '../generation-replay/run-regeneration';
import { createFakePrisma } from '../../../src/semantic-models/elements/__tests__/fake-prisma';
import { runGeneration } from '../../../src/semantic-models/agent/__tests__/helpers/generation-stubs';
import { validateAndFixModel } from '../../../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../../../src/semantic-models/agent/osi/ossie-document';
import { syncElements } from '../../../src/semantic-models/elements/element-sync';
import { definitionOf, referencesTo, removeElement } from '../../../src/semantic-models/elements/element-document';
import { hashSemanticModel } from '../../../src/semantic-models/utils/semantic-model-hash';
import type { RegenerationPlan } from '../../../src/semantic-models/regeneration/regeneration-types';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';

const SNAPSHOT = path.join(__dirname, '../generation-replay/snapshots/single-source.json');
const write = process.env.WRITE_SINGLE_SOURCE_SNAPSHOT === '1';
const MODEL_ID = '00000000-0000-4000-8000-000000000644';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

const VOLATILE = /^(ms|durationMs|elapsedMs|createdAt|updatedAt|completedAt|startedAt|validatedAt|decidedAt|checkedAt|at|specValidatedAt)$/;

/** Plain JSON without timings and dates; keys sorted so that only content counts. */
function stable(value: unknown, key = ''): unknown {
  if (value instanceof Date) return '<date>';
  if (Array.isArray(value)) return value.map((v) => stable(v));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Record<string, unknown>)[k], k)]),
    );
  }
  if (VOLATILE.test(key) && value !== null && value !== undefined) return `<${key}>`;
  return value;
}
const clean = (v: unknown) => JSON.parse(JSON.stringify(stable(v) ?? null));

type Prompts = Record<string, string[]>;

/** The recorded model, keeping every prompt it was asked. */
function recordingPrompts(inner: any, prompts: Prompts) {
  return {
    ...inner,
    withStructuredOutput: (schema: unknown, opts?: { name?: string }) => {
      const structured = inner.withStructuredOutput(schema, opts);
      return {
        invoke: async (messages: Array<{ content: unknown }>) => {
          (prompts[opts?.name ?? 'unnamed'] ??= []).push(messages.map((m) => String(m.content)).join('\n'));
          return structured.invoke(messages);
        },
      };
    },
  };
}

/** Parallel calls arrive in any order. */
const sorted = (prompts: Prompts): Prompts =>
  Object.fromEntries(Object.keys(prompts).sort().map((k) => [k, [...prompts[k]].sort()]));

const actual: Record<string, unknown> = {};

describe('a run over one source is as it was at 4343eac0', () => {
  jest.setTimeout(180_000);
  let engine: Engine;
  let discovery: ReturnType<typeof fixtureDiscovery>;
  const prompts: Prompts = {};
  let base: Awaited<ReturnType<typeof runReplay>>;

  const expected: Record<string, any> = write ? {} : JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  const check = (name: string, value: unknown) => {
    actual[name] = clean(value);
    if (!write) expect(actual[name]).toEqual(expected[name]);
  };

  beforeAll(async () => {
    engine = await duckEngine();
    discovery = fixtureDiscovery(engine);
    base = await runReplay(recordingPrompts(replayModel(loadAnswers()), prompts), discovery);
  });

  afterAll(async () => {
    if (write) {
      fs.mkdirSync(path.dirname(SNAPSHOT), { recursive: true });
      fs.writeFileSync(SNAPSHOT, `${JSON.stringify(actual, null, 1)}\n`);
    }
    await engine?.close();
  });

  describe('full run on the fixture', () => {
    it('asks the model the same prompts', () => check('full.prompts', sorted(prompts)));
    it('stores the same document', () => check('full.document', base.model));
    it('gives the document the same model hash', () => check('full.hash', hashSemanticModel(base.model)));
    it('writes the same element rows', () => check('full.elements', base.elements));
    it('writes the same report', () => check('full.report', { status: base.status, error: base.errorMessage, report: base.report }));
  });

  const stored = (doc: unknown): any => {
    const copy = JSON.parse(JSON.stringify(doc));
    validateAndFixModel(copy);
    return checkOssieDocument(copy).document;
  };

  async function regenerate(plan: RegenerationPlan, prepare: (doc: any, prisma: any) => Promise<any>) {
    const prisma = createFakePrisma();
    let doc = stored(base.model);
    prisma.models.push({ id: MODEL_ID, name: 'fixture', connectionId: 'replay-connection', databaseName: 'fixture', model: doc, modelVersion: plan.baseModelVersion, status: 'ready' });
    // As every stored model has since #638; the fake of 4343eac0 has no such table and no read of it
    prisma.sources?.push({ semanticModelId: MODEL_ID, key: 'fixture', connectionId: 'replay-connection', databaseName: 'fixture', position: 0, connection: { name: 'fixture', dbType: null } });
    doc = await prepare(doc, prisma);
    prisma.ontology = { findMany: async () => [] };
    prisma.runs.push({ id: 'regen-run', status: 'executing', semanticModelId: MODEL_ID, report: null, plan, createdAt: new Date() });
    const asked: Prompts = {};
    await runRegeneration({
      llm: recordingPrompts(replayModel(loadAnswers()), asked),
      discovery,
      prisma,
      context: await regenerationContext(prisma, MODEL_ID, plan),
      runId: 'regen-run',
      userId: USER_ID,
    });
    const run = prisma.runs.find((r: any) => r.id === 'regen-run');
    const model = prisma.models[0];
    return {
      prompts: sorted(asked),
      status: run.status,
      report: run.report,
      document: model.model,
      hash: hashSemanticModel(model.model),
      version: model.modelVersion,
      // Row ids are random in the fake
      elements: prisma.elements.map(({ id: _id, ...r }: any) => r),
      audits: prisma.audits.map(({ id: _id, ...a }: any) => a),
    };
  }

  it('regenerates one dataset with the same prompts, document, hash, rows and report', async () => {
    const result = await regenerate(
      { kind: 'regeneration', scope: 'datasets', datasets: ['orders'], tables: [`${FIXTURE_SCHEMA}.orders`], includeMetrics: true, baseModelVersion: 1 },
      async (doc, prisma) => {
        await syncElements(prisma, MODEL_ID, null, doc, { origin: 'generated' });
        // A person rejects one field of `orders`: it leaves the document
        const orders = definitionOf(doc)!.datasets.find((d: any) => d.name === 'orders') as any;
        const rejected = orders.fields
          .map((f: any) => `orders.${f.name}`)
          .find((k: string) => k !== 'orders.order_id' && referencesTo(doc, 'field', k).length === 0)!;
        const removed = removeElement(doc, 'field', rejected);
        prisma.models[0].model = stored(removed.document);
        Object.assign(prisma.elements.find((r: any) => r.kind === 'field' && r.key === rejected), {
          reviewStatus: 'rejected',
          inModel: false,
          proposal: removed.proposal,
        });
        return prisma.models[0].model;
      },
    );
    expect(result.status).toBe('completed');
    check('dataset', result);
  });

  it('retries a failed table with the same prompts, document, hash, rows and report', async () => {
    const result = await regenerate(
      { kind: 'regeneration', scope: 'failed_tables', datasets: [], tables: [`${FIXTURE_SCHEMA}.stores`], includeMetrics: false, baseModelVersion: 3 },
      async (doc, prisma) => {
        const def = definitionOf(doc) as any;
        def.datasets = def.datasets.filter((d: any) => d.name !== 'stores');
        def.relationships = (def.relationships ?? []).filter((r: any) => r.from !== 'stores' && r.to !== 'stores');
        def.metrics = (def.metrics ?? []).filter((m: any) => !JSON.stringify(m.expression).includes('stores.'));
        prisma.models[0].model = stored(doc);
        await syncElements(prisma, MODEL_ID, null, prisma.models[0].model, { origin: 'generated' });
        prisma.runs.push({
          id: 'first-run',
          status: 'completed',
          semanticModelId: MODEL_ID,
          createdAt: new Date(Date.now() - 60_000),
          report: { datasets: { failed: [{ table: `${FIXTURE_SCHEMA}.stores`, reasonCode: 'llm_error', message: 'The model call failed' }] } },
        });
        return prisma.models[0].model;
      },
    );
    expect(result.status).toBe('completed');
    check('failedTable', result);
  });

  it('names the engine of its one connection in the same places', async () => {
    const { prisma, llm } = await runGeneration(
      {},
      {
        // The engine reaches the graph through the source now, through a setting before
        dbType: 'postgresql',
        generationSettings: { databaseType: 'postgresql' },
        metrics: {
          metrics: [{ name: 'revenue_per_order', expression: 'SUM(orders.amount) / COUNT(DISTINCT orders.id)', description: 'd', question: 'q?', datasets: ['orders'], synonyms: [] }],
        },
      } as never,
    );
    const asked: Prompts = {};
    llm.withStructuredOutput.mock.calls.forEach(([, opts]: any[], i: number) => {
      const structured = llm.withStructuredOutput.mock.results[i].value;
      for (const [messages] of structured.invoke.mock.calls) (asked[opts?.name] ??= []).push(messages.map((m: any) => String(m.content)).join('\n'));
    });
    const created = prisma.semanticModel.create.mock.calls[0][0].data;
    check('engine', {
      prompts: sorted(asked),
      document: created.model,
      hash: hashSemanticModel(created.model),
      report: prisma.semanticModelRun.update.mock.calls.at(-1)![0].data.report,
      elements: prisma.semanticModelElement.createMany.mock.calls.flatMap((c: any[]) => c[0].data),
    });
  });
});
