/**
 * SMQ.16 (#324): a stubbed regeneration on the fixture suite. A whole model
 * is generated with the recorded answers (SMQ.10 replay), stored with its
 * element rows, edited and reviewed "by a person", then one dataset is
 * regenerated (and, in a second model, a failed table is retried) through
 * the real graph and the real merge. Deterministic steps run on DuckDB in
 * memory; persistence goes to the in-memory Prisma fake of the element
 * tests. No model key, no paid call.
 *
 * Set REGEN_REPLAY_OUT to a file path to write the merge reports (counts,
 * keys and reason codes only) as completion evidence.
 */
import * as fs from 'fs';
import { duckEngine, fixtureDiscovery, type Engine } from '../generation-replay/fixture-warehouse';
import { loadAnswers, replayModel } from '../generation-replay/replay-model';
import { runReplay } from '../generation-replay/run-replay';
import { regenerationContext, runRegeneration } from '../generation-replay/run-regeneration';
import { createFakePrisma } from '../../../src/semantic-models/elements/__tests__/fake-prisma';
import { validateAndFixModel } from '../../../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../../../src/semantic-models/agent/osi/ossie-document';
import { syncElements } from '../../../src/semantic-models/elements/element-sync';
import { definitionOf, extractElements, referencesTo, removeElement } from '../../../src/semantic-models/elements/element-document';
import { hashSemanticModel } from '../../../src/semantic-models/utils/semantic-model-hash';
import { outstandingFailedTables, type RegenerationPlan } from '../../../src/semantic-models/regeneration/regeneration-types';
import { FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';

const MODEL_ID = '00000000-0000-4000-8000-000000000324';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function stored(doc: unknown): any {
  const copy = JSON.parse(JSON.stringify(doc));
  expect(validateAndFixModel(copy).isValid).toBe(true);
  const checked = checkOssieDocument(copy);
  expect(checked.schema.valid).toBe(true);
  return checked.document;
}

const contentOf = (doc: unknown) => new Map(extractElements(doc).map((e) => [`${e.kind}:${e.key}`, e]));
const strip = (r: any) => {
  const { updatedAt: _u, ...rest } = r;
  return rest;
};

describe('regeneration of part of a model on the fixture suite (replayed answers, DuckDB)', () => {
  jest.setTimeout(180_000);
  let engine: Engine;
  let llm: ReturnType<typeof replayModel>;
  let discovery: ReturnType<typeof fixtureDiscovery>;
  let generatedModel: any;
  const evidence: Record<string, unknown> = {};

  beforeAll(async () => {
    engine = await duckEngine();
    llm = replayModel(loadAnswers());
    discovery = fixtureDiscovery(engine);
    const base = await runReplay(llm, discovery);
    expect(base.status).toBe('completed');
    generatedModel = stored(base.model);
  });

  afterAll(async () => {
    if (process.env.REGEN_REPLAY_OUT) fs.writeFileSync(process.env.REGEN_REPLAY_OUT, JSON.stringify(evidence, null, 2));
    await engine?.close();
  });

  describe('regenerate one dataset', () => {
    const prisma = createFakePrisma();
    let before: any;
    let rejectedKey: string;
    let run: any;

    beforeAll(async () => {
      // The stored model with its rows, then a person's work on `orders`
      let doc = JSON.parse(JSON.stringify(generatedModel));
      const def = definitionOf(doc)!;
      const orders = def.datasets.find((d: any) => d.name === 'orders');
      orders.description = 'Written by a person';
      orders.fields.find((f: any) => f.name === 'status').label = 'Order state (accepted)';
      orders.fields.find((f: any) => f.name === 'order_date').label = 'garbage label nobody accepted';
      orders.fields.push({ name: 'legacy_code', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'legacy_code' }] }, label: 'Legacy code' });
      doc = stored(doc);
      prisma.models.push({ id: MODEL_ID, name: 'fixture', connectionId: 'replay-connection', databaseName: 'fixture', model: doc, modelVersion: 1, status: 'ready' });
      await syncElements(prisma, MODEL_ID, null, doc, { origin: 'generated' });

      // Reject one orders field nobody references: it leaves the document
      rejectedKey = orders.fields
        .map((f: any) => `orders.${f.name}`)
        .find((k: string) => !['orders.order_id', 'orders.status', 'orders.order_date', 'orders.legacy_code'].includes(k) && referencesTo(doc, 'field', k).length === 0)!;
      expect(rejectedKey).toBeDefined();
      const removed = removeElement(doc, 'field', rejectedKey);
      prisma.models[0].model = stored(removed.document);

      const row = (kind: string, key: string) => prisma.elements.find((r: any) => r.kind === kind && r.key === key);
      Object.assign(row('dataset', 'orders'), { editedByUser: true });
      Object.assign(row('field', 'orders.status'), { reviewStatus: 'accepted', decidedByUserId: USER_ID });
      Object.assign(row('field', 'orders.legacy_code'), { origin: 'user' });
      Object.assign(row('field', rejectedKey), { reviewStatus: 'rejected', inModel: false, proposal: removed.proposal });

      before = { doc: JSON.parse(JSON.stringify(prisma.models[0].model)), rows: prisma.elements.map((r: any) => ({ ...r })) };
      prisma.ontology = {
        findMany: async () => [{ id: 'onto-1', name: 'Fixture ontology', sourceModelHash: hashSemanticModel(before.doc) }],
      };

      const plan: RegenerationPlan = {
        kind: 'regeneration',
        scope: 'datasets',
        datasets: ['orders'],
        tables: [`${FIXTURE_SCHEMA}.orders`],
        includeMetrics: false,
        baseModelVersion: 1,
      };
      prisma.runs.push({ id: 'regen-run-1', status: 'executing', semanticModelId: MODEL_ID, report: null, plan, createdAt: new Date() });
      await runRegeneration({ llm, discovery, prisma, context: await regenerationContext(prisma, MODEL_ID, plan), runId: 'regen-run-1', userId: USER_ID });
      run = prisma.runs.find((r: any) => r.id === 'regen-run-1');
      evidence.regenerateDataset = { status: run.status, outcome: run.report?.outcome, regeneration: run.report?.regeneration };
    });

    it('completes, merges into the same model and bumps its version', () => {
      expect(run.status).toBe('completed');
      expect(run.semanticModelId).toBe(MODEL_ID);
      expect(prisma.models).toHaveLength(1);
      expect(prisma.models[0].modelVersion).toBe(2);
      expect(prisma.models[0].specValid).toBe(true);
      expect(run.report.regeneration).toMatchObject({ scope: 'datasets', datasets: ['orders'], baseModelVersion: 1, modelVersion: 2 });
    });

    it('changes no element of another dataset, and no row of one', () => {
      const prior = contentOf(before.doc);
      const now = contentOf(prisma.models[0].model);
      const touchesOrders = (id: string, e: any) =>
        e.dataset === 'orders' || (e.kind === 'relationship' && (e.fragment.from === 'orders' || e.fragment.to === 'orders'));
      for (const [id, e] of prior) {
        if (touchesOrders(id, e)) continue;
        expect(now.get(id)?.content).toBe(e.content);
      }
      const otherRows = (rows: any[]) =>
        rows
          .filter((r) => {
            const e = prior.get(`${r.kind}:${r.key}`);
            return e && !touchesOrders(`${r.kind}:${r.key}`, e);
          })
          .map(strip);
      expect(otherRows(prisma.elements)).toEqual(otherRows(before.rows));
    });

    it('keeps the edited dataset and the accepted field, and offers the new versions as proposals', () => {
      const orders = definitionOf(prisma.models[0].model)!.datasets.find((d: any) => d.name === 'orders');
      expect(orders.description).toBe('Written by a person');
      expect(orders.fields.find((f: any) => f.name === 'status').label).toBe('Order state (accepted)');
      const ds = prisma.elements.find((r: any) => r.kind === 'dataset' && r.key === 'orders');
      expect(ds).toMatchObject({ editedByUser: true, proposal: { source: 'regeneration', runId: 'regen-run-1', kind: 'dataset' } });
      expect(ds.proposal.fragment.description).not.toBe('Written by a person');
      const status = prisma.elements.find((r: any) => r.kind === 'field' && r.key === 'orders.status');
      expect(status).toMatchObject({ reviewStatus: 'accepted', proposal: { source: 'regeneration', kind: 'field' } });
      expect(run.report.regeneration.merge.proposals).toBeGreaterThanOrEqual(2);
    });

    it('replaces a needs_review element nobody edited', () => {
      const orders = definitionOf(prisma.models[0].model)!.datasets.find((d: any) => d.name === 'orders');
      expect(orders.fields.find((f: any) => f.name === 'order_date').label).not.toBe('garbage label nobody accepted');
      const row = prisma.elements.find((r: any) => r.kind === 'field' && r.key === 'orders.order_date');
      expect(row).toMatchObject({ reviewStatus: 'needs_review', runId: 'regen-run-1', proposal: null });
    });

    it('keeps the rejected field rejected and out of the document', () => {
      const orders = definitionOf(prisma.models[0].model)!.datasets.find((d: any) => d.name === 'orders');
      expect(orders.fields.map((f: any) => `orders.${f.name}`)).not.toContain(rejectedKey);
      expect(prisma.elements.find((r: any) => r.kind === 'field' && r.key === rejectedKey)).toMatchObject({ reviewStatus: 'rejected', inModel: false });
      expect(run.report.regeneration.items.keptRejected).toContain(`field:${rejectedKey}`);
    });

    it('keeps a field whose column is gone and flags it column_missing', () => {
      const orders = definitionOf(prisma.models[0].model)!.datasets.find((d: any) => d.name === 'orders');
      expect(orders.fields.map((f: any) => f.name)).toContain('legacy_code');
      expect(prisma.elements.find((r: any) => r.kind === 'field' && r.key === 'orders.legacy_code')).toMatchObject({
        checkStatus: 'failed',
        reasonCode: 'column_missing',
        evidence: { regeneration: { status: 'column_missing', runId: 'regen-run-1' } },
      });
      expect(run.report.outcome).toBe('completed_with_warnings');
    });

    it('says which ontologies the change makes out of date, and audits counts only', () => {
      expect(run.report.regeneration.outOfDateOntologies).toEqual([{ id: 'onto-1', name: 'Fixture ontology' }]);
      const audit = prisma.audits.find((a: any) => a.action === 'semantic_models:run:merge');
      expect(audit.meta).toMatchObject({ runId: 'regen-run-1', scope: 'datasets', outOfDateOntologyIds: ['onto-1'] });
      expect(JSON.stringify(audit.meta)).not.toMatch(/Written by a person|description/);
    });

    it('asked no metrics call', () => {
      expect(run.report.metrics).toMatchObject({ answer: 'skipped', answerReason: 'not_in_scope' });
    });
  });

  describe('retry a failed table', () => {
    const prisma = createFakePrisma();
    let run: any;

    beforeAll(async () => {
      // A model generated without `stores`, whose run failed the table
      let doc = JSON.parse(JSON.stringify(generatedModel));
      const def = definitionOf(doc)!;
      def.datasets = def.datasets.filter((d: any) => d.name !== 'stores');
      def.relationships = (def.relationships ?? []).filter((r: any) => r.from !== 'stores' && r.to !== 'stores');
      def.metrics = (def.metrics ?? []).filter((m: any) => !JSON.stringify(m.expression).includes('stores.'));
      doc = stored(doc);
      prisma.models.push({ id: MODEL_ID, name: 'fixture', connectionId: 'replay-connection', databaseName: 'fixture', model: doc, modelVersion: 3, status: 'ready' });
      await syncElements(prisma, MODEL_ID, null, doc, { origin: 'generated' });
      prisma.runs.push({
        id: 'first-run',
        status: 'completed',
        semanticModelId: MODEL_ID,
        createdAt: new Date(Date.now() - 60_000),
        report: { datasets: { failed: [{ table: `${FIXTURE_SCHEMA}.stores`, reasonCode: 'llm_error', message: 'The model call failed' }] } },
      });
      expect(outstandingFailedTables(doc, prisma.runs).map((f) => f.table)).toEqual([`${FIXTURE_SCHEMA}.stores`]);
      prisma.ontology = { findMany: async () => [] };

      const plan: RegenerationPlan = {
        kind: 'regeneration',
        scope: 'failed_tables',
        datasets: [],
        tables: [`${FIXTURE_SCHEMA}.stores`],
        includeMetrics: false,
        baseModelVersion: 3,
      };
      prisma.runs.push({ id: 'regen-run-2', status: 'executing', semanticModelId: MODEL_ID, report: null, plan, createdAt: new Date() });
      await runRegeneration({ llm, discovery, prisma, context: await regenerationContext(prisma, MODEL_ID, plan), runId: 'regen-run-2', userId: USER_ID });
      run = prisma.runs.find((r: any) => r.id === 'regen-run-2');
      evidence.retryFailedTable = { status: run.status, outcome: run.report?.outcome, regeneration: run.report?.regeneration };
    });

    it('adds the dataset and its relationships', () => {
      expect(run.status).toBe('completed');
      const def = definitionOf(prisma.models[0].model)!;
      expect(def.datasets.map((d: any) => d.name)).toContain('stores');
      const rels = def.relationships.filter((r: any) => r.from === 'stores' || r.to === 'stores');
      expect(rels.length).toBeGreaterThan(0);
      expect(prisma.elements.find((r: any) => r.kind === 'dataset' && r.key === 'stores')).toMatchObject({ reviewStatus: 'needs_review', runId: 'regen-run-2' });
      for (const r of rels) expect(prisma.elements.find((e: any) => e.kind === 'relationship' && e.key === r.name)).toBeDefined();
      expect(run.report.regeneration.merge.added).toBeGreaterThan(1);
      expect(prisma.models[0].modelVersion).toBe(4);
    });

    it('clears the table from the failed list', () => {
      expect(run.report.datasets.failed).toEqual([]);
      const completed = prisma.runs.filter((r: any) => r.status === 'completed').sort((a: any, b: any) => b.createdAt - a.createdAt);
      expect(outstandingFailedTables(prisma.models[0].model, completed)).toEqual([]);
    });
  });
});
