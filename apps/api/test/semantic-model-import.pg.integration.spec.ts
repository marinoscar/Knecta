/**
 * SMQ.15 (#323) against a real PostgreSQL: import (replace, merge, dry run),
 * validate and export audit through Prisma (jsonb, the version check, the
 * element reconcile in one transaction).
 *
 * Opt-in: runs only when IMPORT_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates its own user, connection and
 * semantic model and deletes them (cascade) at the end. The connection is
 * never reached: table listings come from a stub discovery service.
 *   IMPORT_IT_DATABASE=smq_323 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-import.pg
 * IMPORT_IT_EVIDENCE=<file> writes the dry-run response for a changed copy to that file.
 */
import { randomUUID } from 'crypto';
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { SemanticModelElementsService } from '../src/semantic-models/elements/semantic-model-elements.service';
import { SemanticModelInterchangeService } from '../src/semantic-models/interchange/semantic-model-interchange.service';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel, field, expr } from '../src/semantic-models/elements/__tests__/fixtures';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { DiscoveryService } from '../src/discovery/discovery.service';
import { asAdmin } from './helpers/people';

const database = process.env.IMPORT_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

async function httpError(p: Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an HTTP error');
}

describeIfDb('Semantic model import, validate and export on PostgreSQL (integration)', () => {
  let prisma: PrismaClient;
  let models: SemanticModelsService;
  let elements: SemanticModelElementsService;
  let interchange: SemanticModelInterchangeService;
  let listTables: jest.Mock;
  let connectionId: string;
  let userId: string;
  let modelId: string;

  const stored = async () => (await prisma.semanticModel.findUnique({ where: { id: modelId } }))!;
  const row = (kind: string, key: string) =>
    prisma.semanticModelElement.findUnique({ where: { semanticModelId_kind_key: { semanticModelId: modelId, kind: kind as any, key } } });
  const audits = (action: string) => prisma.auditEvent.findMany({ where: { targetId: modelId, action }, orderBy: { createdAt: 'asc' } });
  const exportYaml = async () => (await models.exportDocument(modelId, { format: 'yaml', spec: '0.1.1' }, userId)).body;

  /** A changed copy of the stored model: one dataset added, one field changed, one dataset removed, one metric added. */
  const changedCopy = async () => {
    const doc = JSON.parse(JSON.stringify((await stored()).model));
    const def = doc.semantic_model[0];
    def.datasets = def.datasets.filter((d: any) => d.name !== 'notes');
    def.datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount').description = 'Order total in USD';
    def.datasets.push({ name: 'products', source: 'db.public.products', fields: [field('product_id'), field('title')] });
    def.metrics.push({ name: 'avg_amount', expression: expr('AVG(orders.amount)') });
    return doc;
  };

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    prisma = new PrismaClient({ datasourceUrl: url });
    listTables = jest.fn(async (_c: string, _db: string, _schema: string) => ({
      data: ['customers', 'orders', 'notes', 'products'].map((name) => ({ name, schema: 'public', database: 'db', type: 'TABLE' })),
    }));
    models = new SemanticModelsService(prisma as unknown as PrismaService);
    elements = new SemanticModelElementsService(prisma as unknown as PrismaService);
    interchange = new SemanticModelInterchangeService(prisma as unknown as PrismaService, { listTables } as unknown as DiscoveryService);
    userId = randomUUID();
    connectionId = randomUUID();
    modelId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `smq15-${userId}@example.test` } as any });
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'smq15-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    const raw = shopModel();
    validateAndFixModel(raw);
    const checked = checkOssieDocument(raw);
    expect(checked.schema.valid).toBe(true);
    await prisma.semanticModel.create({ data: { id: modelId, name: 'smq15', connectionId, databaseName: 'db', sources: { create: { connectionId, databaseName: 'db', key: 'shop', position: 0 } }, model: checked.document as any } });
    await elements.summary(modelId); // element rows, as the review screen would create them
  });

  afterAll(async () => {
    if (connectionId) {
      // The connection FKs are ON DELETE RESTRICT: models and runs go first
      await prisma.semanticModelRun.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
      await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    }
    if (userId) {
      await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } }).catch(() => undefined);
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    }
    await prisma?.$disconnect();
  });

  it('export then import (replace) is a no-op on the document, and both are audited with counts only', async () => {
    const before = await stored();
    const yaml = await exportYaml();
    const out = await interchange.importDocument(modelId, { document: yaml, mode: 'replace' }, before.modelVersion, asAdmin(userId));
    expect(out).toMatchObject({ dryRun: false, valid: true, documentChanged: false, modelChanged: false, modelVersion: before.modelVersion });
    expect(out.counts!.total).toEqual({ added: 0, changed: 0, removed: 0 });
    const after = await stored();
    expect(after.model).toEqual(before.model);
    expect(after.modelVersion).toBe(before.modelVersion);

    const [exported] = await audits('semantic_model.exported');
    expect(exported.meta).toMatchObject({ semanticModelId: modelId, format: 'yaml', spec: '0.1.1', schemaValid: true });
    const [imported] = await audits('semantic_model.imported');
    expect(imported.meta).toMatchObject({ semanticModelId: modelId, mode: 'replace', format: 'yaml', documentChanged: false, added: 0, changed: 0, removed: 0 });
    // Never document text in audit meta
    expect(JSON.stringify(imported.meta)).not.toContain('db.public');
    expect(JSON.stringify(exported.meta)).not.toContain('semantic_model:');
  });

  it('a JSON export imports the same way', async () => {
    const before = await stored();
    const json = (await models.exportDocument(modelId, { format: 'json', spec: '0.1.1' })).body;
    const out = await interchange.importDocument(modelId, { document: json, format: 'json', mode: 'replace' }, before.modelVersion, asAdmin(userId));
    expect(out.documentChanged).toBe(false);
  });

  it('a dry run lists the differences and changes nothing', async () => {
    const before = await stored();
    const rowsBefore = await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { key: 'asc' } });
    const auditCount = (await audits('semantic_model.imported')).length;
    const out = await interchange.importDocument(modelId, { document: await changedCopy(), mode: 'replace', dryRun: true }, undefined, asAdmin(userId));
    if (process.env.IMPORT_IT_EVIDENCE) writeFileSync(process.env.IMPORT_IT_EVIDENCE, JSON.stringify(out, null, 2));

    expect(out).toMatchObject({ dryRun: true, valid: true, documentChanged: true, modelVersion: before.modelVersion, problems: [] });
    expect(out.diff!.dataset).toEqual({ added: ['products'], changed: [], removed: ['notes'] });
    expect(out.diff!.field).toEqual({ added: ['products.product_id', 'products.title'], changed: ['orders.amount'], removed: ['notes.note_id', 'notes.body'] });
    expect(out.diff!.metric).toEqual({ added: ['avg_amount'], changed: [], removed: [] });
    expect(out.counts!.total).toEqual({ added: 4, changed: 1, removed: 3 });
    expect(out.sources).toMatchObject({ status: 'checked', checked: 3, missing: [] });

    const after = await stored();
    expect(after.model).toEqual(before.model);
    expect(after.modelVersion).toBe(before.modelVersion);
    expect(await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId }, orderBy: { key: 'asc' } })).toEqual(rowsBefore);
    expect((await audits('semantic_model.imported')).length).toBe(auditCount);
  });

  it('applying needs If-Match: 428 without, 409 when stale', async () => {
    const doc = await changedCopy();
    expect(await httpError(interchange.importDocument(modelId, { document: doc, mode: 'replace' }, undefined, asAdmin(userId)))).toMatchObject({
      status: 428,
      body: { code: 'IF_MATCH_REQUIRED' },
    });
    const v = (await stored()).modelVersion;
    expect(await httpError(interchange.importDocument(modelId, { document: doc, mode: 'replace' }, v + 5, asAdmin(userId)))).toMatchObject({
      status: 409,
      body: { code: 'MODEL_VERSION_STALE' },
    });
  });

  it('a document that breaks the schema is refused with pointers; a dry run reports the same problems', async () => {
    const doc = await changedCopy();
    doc.semantic_model[0].datasets[1].fields[0].not_ossie = 1;
    delete doc.semantic_model[0].relationships[0].from;
    const v = (await stored()).modelVersion;
    const err = await httpError(interchange.importDocument(modelId, { document: doc, mode: 'replace' }, v, asAdmin(userId)));
    expect(err.status).toBe(422);
    expect(err.body.code).toBe('IMPORT_INVALID');
    expect(err.body.details.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'ossie', pointer: '/semantic_model/0/datasets/1/fields/0/not_ossie', element: { kind: 'field', key: 'orders.order_id' } }),
        expect.objectContaining({ source: 'knecta', pointer: '/semantic_model/0/relationships/0', element: { kind: 'relationship', key: 'orders_to_customers' } }),
      ]),
    );
    const dry = await interchange.importDocument(modelId, { document: doc, mode: 'replace', dryRun: true }, undefined, asAdmin(userId));
    expect(dry).toMatchObject({ valid: false, diff: null });
    expect(dry.problems.length).toBe(err.body.details.problems.length);
    expect((await stored()).modelVersion).toBe(v);

    expect(await httpError(interchange.importDocument(modelId, { document: { version: '0.2.0', datasets: [] }, mode: 'replace', dryRun: true }, undefined, asAdmin(userId)))).toMatchObject({
      status: 422,
      body: { code: 'OSSIE_VERSION_UNSUPPORTED' },
    });
  });

  it('applies a replace: version bump, imported rows, changed rows reset, removed rows gone; a missing source is a warning', async () => {
    const amount = (await row('field', 'orders.amount'))!;
    await elements.review(modelId, amount.id, 'accepted', (await stored()).modelVersion, userId);
    expect(await row('field', 'orders.amount')).toMatchObject({ reviewStatus: 'accepted' });
    listTables.mockImplementationOnce(async () => ({
      data: ['customers', 'orders'].map((name) => ({ name, schema: 'public', database: 'db', type: 'TABLE' })),
    }));

    // #1348: where elements came from, as a generation run records it
    const from = [{ kind: 'view', viewName: 'public.zz_provenance_marker' }];
    for (const key of ['orders.amount', 'orders.order_id']) {
      await prisma.semanticModelElement.update({ where: { semanticModelId_kind_key: { semanticModelId: modelId, kind: 'field', key } }, data: { provenance: from } });
    }

    const v = (await stored()).modelVersion;
    const out = await interchange.importDocument(modelId, { document: await changedCopy(), mode: 'replace' }, v, asAdmin(userId));
    expect(out).toMatchObject({ dryRun: false, valid: true, documentChanged: true, modelVersion: v + 1 });
    expect(out.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'SOURCE_NOT_FOUND', pointer: '/semantic_model/0/datasets/2/source', element: { kind: 'dataset', key: 'products' } }),
      ]),
    );
    const after = await stored();
    expect(after.modelVersion).toBe(v + 1);
    expect(after.tableCount).toBe(3);
    expect(after.specValid).toBe(true);
    expect(await row('dataset', 'products')).toMatchObject({ origin: 'imported', reviewStatus: 'needs_review', checkStatus: 'not_checked' });
    expect(await row('field', 'orders.amount')).toMatchObject({ origin: 'imported', reviewStatus: 'needs_review', checkStatus: 'not_checked', decidedByUserId: null });
    // A changed element loses its provenance, an unchanged one keeps it, and it is never in the document or the history
    expect((await row('field', 'orders.amount'))!.provenance).toBeNull();
    expect((await row('field', 'orders.order_id'))!.provenance).toEqual(from);
    const history = await prisma.changeItem.findMany({ where: { version: { semanticModelId: modelId } } });
    expect(history.length).toBeGreaterThan(0);
    expect(JSON.stringify([after.model, history])).not.toMatch(/zz_provenance_marker|"provenance"/);
    expect((await row('dataset', 'notes'))).toBeNull();
    expect(await row('field', 'customers.name')).toMatchObject({ reviewStatus: 'needs_review' });
    const last = (await audits('semantic_model.imported')).pop()!;
    expect(last.meta).toMatchObject({ added: 4, changed: 1, removed: 3, sourcesMissing: 1, modelVersion: v + 1 });
  });

  it('merge adds and updates by name and never removes an element', async () => {
    const before = await stored();
    const keysBefore = (await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId, inModel: true } })).map((r) => `${r.kind}:${r.key}`);
    const partial = `
version: "0.1.1"
semantic_model:
  - name: smq15
    datasets:
      - name: orders
        source: db.public.orders
        fields:
          - name: discount
            expression:
              dialects:
                - dialect: ANSI_SQL
                  expression: discount
    metrics:
      - name: order_total
        expression:
          dialects:
            - dialect: ANSI_SQL
              expression: SUM(orders.amount)
`;
    const out = await interchange.importDocument(modelId, { document: partial, mode: 'merge' }, before.modelVersion, asAdmin(userId));
    expect(out.counts!.total.removed).toBe(0);
    expect(out.diff!.field.added).toEqual(['orders.discount']);
    expect(out.diff!.dataset.changed).toEqual([]);
    expect(out.diff!.metric.added).toEqual(['order_total']);
    const keysAfter = (await prisma.semanticModelElement.findMany({ where: { semanticModelId: modelId, inModel: true } })).map((r) => `${r.kind}:${r.key}`);
    for (const k of keysBefore) expect(keysAfter).toContain(k);
    const orders = ((await stored()).model as any).semantic_model[0].datasets.find((d: any) => d.name === 'orders');
    expect(orders.fields.map((f: any) => f.name)).toEqual(expect.arrayContaining(['order_id', 'customer_id', 'amount', 'order_date', 'discount']));
  });

  it('validate checks the stored model, stores the Ossie result and reports both checks', async () => {
    await prisma.semanticModel.update({ where: { id: modelId }, data: { specValidatedAt: null } });
    listTables.mockImplementationOnce(async () => {
      throw new Error('connection refused');
    });
    const out = await interchange.validate(modelId, {}, asAdmin(userId));
    expect(out).toMatchObject({ stored: true, ossie: { specVersion: '0.1.1', valid: true, problems: [] }, knecta: { valid: true, problems: [] } });
    expect(out.knecta.sources.status).toBe('inconclusive');
    expect(out.knecta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SOURCE_CHECK_INCONCLUSIVE' })]));
    expect((await stored()).specValidatedAt).not.toBeNull();

    const given = await interchange.validate(modelId, { document: 'version: "0.1.1"\nsemantic_model:\n  - name: x\n    datasets: []\n' }, asAdmin(userId));
    expect(given.stored).toBe(false);
    expect(given.knecta.valid).toBe(false);
    expect(given.knecta.problems[0]).toMatchObject({ source: 'knecta', pointer: '/semantic_model/0' });
  });
});
