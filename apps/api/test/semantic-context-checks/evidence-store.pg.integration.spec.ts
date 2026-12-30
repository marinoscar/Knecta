/**
 * The store of evidence from SQL on a real PostgreSQL (#1346): replace, the
 * merge of incremental reads, the binding of a run's evidence to its model,
 * and that evidence goes with what it belongs to.
 *
 * Opt-in like the other component checks: runs only when
 * SEMANTIC_CHECKS_IT_DATABASE is set. It creates, migrates and drops a database
 * of its own on the server of the AUTH_E2E_PG_* variables (default
 * postgres/postgres on 127.0.0.1:5432); the user needs CREATEDB.
 *   SEMANTIC_CHECKS_IT_DATABASE=sce_checks npx jest --config ./test/jest.config.js 'evidence-store\.pg'
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { removeConnection } from '../../src/connections/connection-removal';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { SemanticModelDeletionService } from '../../src/semantic-models/deletion/semantic-model-deletion.service';
import { aggregateClaims } from '../../src/semantic-models/evidence/aggregate';
import { EVIDENCE_PARSER_VERSION, tableId, type EvidenceSourceKind } from '../../src/semantic-models/evidence/claims';
import { EvidenceStore, type EvidenceReadRecord } from '../../src/semantic-models/evidence/evidence-store';
import { SemanticModelsService } from '../../src/semantic-models/semantic-models.service';
import { shopVocabulary, statement } from '../../src/semantic-models/evidence/__tests__/fixtures';
import { createFreshDatabase, dropDatabase, migrateDatabase } from '../helpers/auth-pg.helper';
import { prismaFor } from '../helpers/semantic-sources-pg.helper';
import { describeIfDb } from './hard-schema.harness';
import { asAdmin } from '../helpers/people';

const DB = 'knecta_sce_evidence_store';
const JOIN = 'SELECT o.order_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id';
const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describeIfDb('EvidenceStore (PostgreSQL, #1346)', () => {
  jest.setTimeout(120_000);

  let db: PrismaClient;
  let prisma: PrismaService;
  let store: EvidenceStore;
  let userId: string;
  let connectionId: string;

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    db = prismaFor(DB);
    prisma = db as unknown as PrismaService;
    store = new EvidenceStore(prisma);
    userId = (await db.user.create({ data: { email: 'ana.garcia@example.com' }, select: { id: true } })).id;
    connectionId = (await db.dataConnection.create({ data: { name: 'shop', dbType: 'postgresql', host: 'db.invalid', port: 5432, options: {}, createdByUserId: userId }, select: { id: true } })).id;
  });

  afterAll(async () => {
    await db?.$disconnect();
    await dropDatabase(DB);
  });

  const model = async () =>
    (await db.semanticModel.create({ data: { name: `m-${randomUUID()}`, connectionId, databaseName: 'shopdb', status: 'ready', model: {} }, select: { id: true } })).id;

  const run = async (semanticModelId: string | null = null, status = 'failed') =>
    (
      await db.semanticModelRun.create({
        data: { semanticModelId, connectionId, databaseName: 'shopdb', status: status as never, createdByUserId: userId },
        select: { id: true },
      })
    ).id;

  const found = (texts: string[], sourceKind: EvidenceSourceKind = 'query_history', change: Parameters<typeof statement>[1] = {}) =>
    aggregateClaims(texts.map((t) => statement(t, { sourceKind, ...change })), shopVocabulary());

  const record = (summary: EvidenceReadRecord['summary'], change: Partial<EvidenceReadRecord> = {}): EvidenceReadRecord => ({
    sourceKind: 'query_history',
    status: 'read',
    sourceKey: 'shop',
    connectionId,
    summary,
    durationMs: 5,
    ...change,
  });

  const history = { sourceKind: 'query_history' as const };
  const joins = async (owner: Parameters<EvidenceStore['readClaims']>[0]) => store.readClaims(owner, { kinds: ['join'] });
  const rows = async (where: { semanticModelId?: string | null; runId?: string | null }) =>
    (await db.semanticModelEvidenceClaim.count({ where })) + (await db.semanticModelEvidenceRead.count({ where }));

  it('stores claims as they were counted and reads them back, with the record of the read', async () => {
    const semanticModelId = await model();
    const { claims, summary } = found(["SELECT SUM(amount) AS sales FROM orders WHERE status = 'open'", JOIN], 'query_history', { loginHash: 'login-a', at: day(3) });

    await store.replaceClaims({ semanticModelId }, history, claims, record(summary, { watermark: day(3), windowDays: 90 }));

    const stored = await store.readClaims({ semanticModelId });
    const byIdentity = (list: typeof stored) => [...list].sort((a, b) => (a.kind + a.subjectHash + a.expressionHash).localeCompare(b.kind + b.subjectHash + b.expressionHash));
    expect(byIdentity(stored)).toEqual(byIdentity(claims));
    expect(await store.reads({ semanticModelId })).toEqual([
      expect.objectContaining({ status: 'read', read: 2, parsed: 2, failed: {}, watermark: day(3), windowDays: 90, sourceRef: '' }),
    ]);
    expect((await store.lastRead({ semanticModelId }, { sourceKind: 'query_history', connectionId }))?.watermark).toEqual(day(3));
    expect(await store.needsFullRead({ semanticModelId }, history)).toBe(false);
  });

  it('replaces what a scope held and leaves other scopes alone', async () => {
    const semanticModelId = await model();
    const view = found([JOIN], 'view', { sourceRef: 'v_orders' });
    await store.replaceClaims({ semanticModelId }, { sourceKind: 'view' }, view.claims, record(view.summary, { sourceKind: 'view' }));
    const first = found([JOIN, 'SELECT region FROM customers']);
    await store.replaceClaims({ semanticModelId }, history, first.claims, record(first.summary));

    const second = found(['SELECT order_id FROM orders']);
    await store.replaceClaims({ semanticModelId }, history, second.claims, record(second.summary));

    const stored = await store.readClaims({ semanticModelId });
    expect(stored.filter((c) => c.sourceKind === 'query_history').map((c) => c.kind)).toEqual(['table_use']);
    expect(stored.filter((c) => c.sourceKind === 'view').map((c) => c.kind).sort()).toEqual(['join', 'table_use', 'table_use']);
    expect(await store.reads({ semanticModelId })).toHaveLength(3);
  });

  it('refuses a claim outside its scope and writes nothing', async () => {
    const semanticModelId = await model();
    const { claims, summary } = found([JOIN], 'view');

    await expect(store.replaceClaims({ semanticModelId }, history, claims, record(summary))).rejects.toThrow(/does not belong to the scope/);
    expect(await rows({ semanticModelId })).toBe(0);
  });

  it('adds up incremental reads, distinct counts by their hashes', async () => {
    const semanticModelId = await model();
    const first = found([JOIN], 'query_history', { loginHash: 'login-a', at: day(2) });
    await store.addClaims({ semanticModelId }, history, first.claims, record(first.summary, { watermark: day(2) }));
    const second = found([JOIN, `${JOIN} WHERE o.amount > 1`], 'query_history', { loginHash: 'login-b', at: day(9) });
    await store.addClaims({ semanticModelId }, history, second.claims, record(second.summary, { watermark: day(9) }));

    const stored = await joins({ semanticModelId });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ statements: 3, fingerprints: 2, logins: 2, firstSeen: day(2), lastSeen: day(9) });
    expect((await store.lastRead({ semanticModelId }, history))?.watermark).toEqual(day(9));
  });

  it('records a failed read without touching the claims, and it is not the last read', async () => {
    const semanticModelId = await model();
    const first = found([JOIN]);
    await store.addClaims({ semanticModelId }, history, first.claims, record(first.summary, { watermark: day(1) }));

    await store.recordRead({ semanticModelId }, record(undefined, { status: 'failed', code: 'permission_denied' }));

    expect(await joins({ semanticModelId })).toHaveLength(1);
    expect((await store.lastRead({ semanticModelId }, history))?.watermark).toEqual(day(1));
    expect(await store.reads({ semanticModelId })).toHaveLength(2);
  });

  it('asks for a full read when a scope holds claims of an older parser, and removes a scope', async () => {
    const semanticModelId = await model();
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ semanticModelId }, history, claims.map((c) => ({ ...c, parserVersion: EVIDENCE_PARSER_VERSION - 1 })), record(summary));

    expect(await store.needsFullRead({ semanticModelId }, history)).toBe(true);
    expect(await store.removeClaims({ semanticModelId }, history)).toBe(claims.length);
    expect(await store.readClaims({ semanticModelId })).toEqual([]);
  });

  it('keeps the evidence of a run without a model and gives it to the model the run makes', async () => {
    const runId = await run(null, 'completed');
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ runId }, history, claims, record(summary));
    await store.replaceClaims({ runId }, history, claims, record(summary));
    expect(await store.readClaims({ runId })).toHaveLength(claims.length);

    const semanticModelId = await model();
    await db.$transaction((tx) => store.bindRunToModel(tx, runId, semanticModelId));

    expect(await store.readClaims({ semanticModelId })).toHaveLength(claims.length);
    expect(await store.readClaims({ runId })).toEqual([]);
    expect(await store.reads({ semanticModelId, runId })).toHaveLength(2);
  });

  it('deletes the evidence of runs that made no model, and only theirs', async () => {
    const [gone, kept] = [await run(), await run()];
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ runId: gone }, history, claims, record(summary));
    await store.replaceClaims({ runId: kept }, history, claims, record(summary));

    await db.$transaction((tx) => store.removeRunRows(tx, [gone]));

    expect(await rows({ runId: gone })).toBe(0);
    expect(await rows({ runId: kept })).toBe(claims.length + 1);
  });

  it('goes with its model, and outlives a run of the model that is deleted', async () => {
    const semanticModelId = await model();
    const runId = await run(semanticModelId);
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ semanticModelId, runId }, history, claims, record(summary));

    await new SemanticModelsService(prisma).deleteRun(runId, asAdmin(userId));
    expect(await rows({ semanticModelId })).toBe(claims.length + 1);

    await db.semanticModel.delete({ where: { id: semanticModelId } });
    expect(await db.semanticModelEvidenceClaim.count({ where: { semanticModelId } })).toBe(0);
  });

  it('without a model and a run it is removed, and nothing else (#1430)', async () => {
    const [semanticModelId, runId, lost] = [await model(), await run(), await run()];
    const { claims, summary } = found([JOIN]);
    for (const owner of [{ semanticModelId }, { runId }, { runId: lost }]) await store.replaceClaims(owner, history, claims, record(summary));
    // As the version before this one deletes a run
    await db.semanticModelRun.delete({ where: { id: lost } });

    expect(await store.removeOwnerless()).toBe(claims.length + 1);

    expect(await store.removeOwnerless()).toBe(0);
    expect([await rows({ semanticModelId }), await rows({ runId })]).toEqual([claims.length + 1, claims.length + 1]);
  });

  it('is deleted with a run that is deleted and made no model', async () => {
    const runId = await run();
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ runId }, history, claims, record(summary));

    await new SemanticModelsService(prisma).deleteRun(runId, asAdmin(userId));

    expect(await db.semanticModelEvidenceClaim.count({ where: { semanticModelId: null, runId: null } })).toBe(0);
    expect(await rows({ runId })).toBe(0);
  });

  it('is deleted with the ended runs of a connection that is deleted', async () => {
    const other = (await db.dataConnection.create({ data: { name: 'other', dbType: 'postgresql', host: 'db.invalid', port: 5432, options: {}, createdByUserId: userId }, select: { id: true } })).id;
    const runId = (await db.semanticModelRun.create({ data: { connectionId: other, databaseName: 'db', status: 'failed', createdByUserId: userId }, select: { id: true } })).id;
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ runId }, history, claims, record(summary));

    await removeConnection(prisma, other);

    expect(await db.semanticModelEvidenceClaim.count({ where: { semanticModelId: null, runId: null } })).toBe(0);
    expect(await db.semanticModelEvidenceRead.count({ where: { semanticModelId: null, runId: null } })).toBe(0);
  });

  it('is removed by the background deletion of its model, what its runs left included', async () => {
    const semanticModelId = await model();
    const runId = await run(semanticModelId);
    const { claims, summary } = found([JOIN]);
    await store.replaceClaims({ semanticModelId }, history, claims, record(summary));
    // Left by a run that did not bind it
    await store.replaceClaims({ runId }, { sourceKind: 'query_history' }, claims, record(summary));
    const deletions = new SemanticModelDeletionService(prisma);

    await deletions.removeSemanticModelAndWait(semanticModelId, userId);

    expect(await db.semanticModel.count({ where: { id: semanticModelId } })).toBe(0);
    expect(await rows({ runId })).toBe(0);
    expect(await db.semanticModelEvidenceClaim.count({ where: { semanticModelId } })).toBe(0);
  });

  /** What a regeneration learns and puts in the place of what its model knew (#1347). */
  describe('mergeRunIntoModel', () => {
    const view = { sourceKind: 'view' as const };
    const sales = (table: string) => tableId({ sourceKey: 'shop', database: 'shopdb', schema: 'sales', table });
    const BOTH = new Set([sales('orders'), sales('customers')]);
    const ORDERS = new Set([sales('orders')]);

    /** A model with one SQL file in its context. */
    const withFile = async () => {
      const semanticModelId = await model();
      return { semanticModelId, fileId: await file(semanticModelId, 0) };
    };
    const file = async (semanticModelId: string, position: number) =>
      (await db.semanticModelContextPart.create({ data: { semanticModelId, position, kind: 'file', isSql: true, title: `m${position}.sql`, text: 'SELECT 1' }, select: { id: true } })).id;

    /** Store what one source said, for a model or a run that has not merged yet. */
    async function read(
      owner: { semanticModelId: string } | { runId: string },
      sourceKind: 'view' | 'sql_file',
      sourceRef: string,
      texts: string[],
      status: EvidenceReadRecord['status'] = 'read',
    ) {
      const { claims, summary } = found(texts, sourceKind, { sourceRef });
      const scope = sourceKind === 'view' ? { sourceKind, sourceKeys: ['shop'] } : { sourceKind, sourceRefs: [sourceRef] };
      await store.replaceClaims(owner, scope, claims, record(summary, { sourceKind, status, ...(sourceKind === 'sql_file' ? { sourceKey: null, sourceRef } : {}) }));
    }

    const merge = (runId: string, semanticModelId: string, tables: ReadonlySet<string>, listed: string[] = []) =>
      db.$transaction((tx) => store.mergeRunIntoModel(tx, runId, semanticModelId, tables, listed));

    /** `view|file ref: kind of the tables` of every claim of a model. */
    const held = async (semanticModelId: string) =>
      (await store.readClaims({ semanticModelId })).map((c) => `${c.sourceRef} ${c.kind} ${c.subject.tables.map((t) => t.table).join('+')}`).sort();

    it('replaces, of a source read whole, what names a table of the run, and keeps the rest', async () => {
      const { semanticModelId } = await withFile();
      await read({ semanticModelId }, 'view', 'v_a', [JOIN]);
      const runId = await run(semanticModelId, 'completed');
      await read({ runId }, 'view', 'v_b', ['SELECT order_id FROM orders']);

      await merge(runId, semanticModelId, ORDERS);

      // v_a is gone from the warehouse: its claims that name orders go, the one about customers only stays
      expect(await held(semanticModelId)).toEqual(['v_a table_use customers', 'v_b table_use orders']);
      expect(await rows({ runId, semanticModelId: null })).toBe(0);
    });

    it('replaces, of a source read in part (limit_reached), only what is claimed again', async () => {
      const semanticModelId = await model();
      await read({ semanticModelId }, 'view', 'v_a', ['SELECT order_id FROM orders']);
      const { claims, summary } = found([JOIN], 'view', { sourceRef: 'v_b' });
      await store.addClaims({ semanticModelId }, view, claims, record(summary, view));
      const runId = await run(semanticModelId, 'completed');
      await read({ runId }, 'view', 'v_b', ['SELECT order_id FROM orders'], 'partial');

      await merge(runId, semanticModelId, BOTH);

      expect(await held(semanticModelId)).toEqual(['v_a table_use orders', 'v_b table_use orders']);
    });

    it('takes a connection whose views were all listed as read, though some are closed to the login', async () => {
      const semanticModelId = await model();
      await read({ semanticModelId }, 'view', 'v_a', ['SELECT order_id FROM orders']);
      const runId = await run(semanticModelId, 'completed');
      await read({ runId }, 'view', 'v_b', ['SELECT order_id FROM orders'], 'partial');

      await merge(runId, semanticModelId, BOTH, ['shop']);

      expect(await held(semanticModelId)).toEqual(['v_b table_use orders']);
    });

    it('leaves the claims of a source that failed or was not read', async () => {
      const { semanticModelId, fileId } = await withFile();
      await read({ semanticModelId }, 'view', 'v_a', ['SELECT order_id FROM orders']);
      await read({ semanticModelId }, 'sql_file', fileId, ['SELECT order_id FROM orders']);
      const before = await held(semanticModelId);
      const runId = await run(semanticModelId, 'completed');
      await store.recordRead({ runId }, record(undefined, { sourceKind: 'view', status: 'failed', code: 'no_warehouse' }));

      await merge(runId, semanticModelId, BOTH);

      expect(await held(semanticModelId)).toEqual(before);
    });

    it('keeps the claims of the files of the model when the run read a text in place of the context', async () => {
      const { semanticModelId, fileId } = await withFile();
      await read({ semanticModelId }, 'sql_file', fileId, [JOIN]);
      const before = await held(semanticModelId);
      const runId = await run(semanticModelId, 'completed');
      await read({ runId }, 'view', 'v_a', ['SELECT order_id FROM orders']);

      await merge(runId, semanticModelId, BOTH);

      expect(await held(semanticModelId)).toEqual([...before, 'v_a table_use orders'].sort());
    });

    it('deletes the claims of a SQL file the context no longer has, whatever tables they name', async () => {
      const { semanticModelId, fileId } = await withFile();
      const kept = await file(semanticModelId, 1);
      await read({ semanticModelId }, 'sql_file', fileId, [JOIN]);
      await read({ semanticModelId }, 'sql_file', kept, ['SELECT region FROM customers']);
      await db.semanticModelContextPart.delete({ where: { id: fileId } });
      const runId = await run(semanticModelId, 'completed');

      await merge(runId, semanticModelId, ORDERS);

      expect((await store.readClaims({ semanticModelId })).map((c) => c.sourceRef)).not.toContain(fileId);
      expect((await store.readClaims({ semanticModelId })).some((c) => c.sourceRef === kept)).toBe(true);
    });

    it('leaves the model alone for a run that fails or is cancelled, and clears what it left at the next merge', async () => {
      const semanticModelId = await model();
      await read({ semanticModelId }, 'view', 'v_a', ['SELECT order_id FROM orders']);
      const [failed, cancelled, other] = [await run(semanticModelId, 'failed'), await run(semanticModelId, 'cancelled'), await run(await model(), 'failed')];
      for (const runId of [failed, cancelled, other]) await read({ runId }, 'view', 'v_b', [JOIN]);
      expect(await held(semanticModelId)).toEqual(['v_a table_use orders']);
      const runId = await run(semanticModelId, 'completed');

      await merge(runId, semanticModelId, BOTH);

      expect(await rows({ runId: failed })).toBe(0);
      expect(await rows({ runId: cancelled })).toBe(0);
      expect(await rows({ runId: other })).toBeGreaterThan(0);
      expect(await held(semanticModelId)).toEqual(['v_a table_use orders']);
    });

    it('binds everything to a model that had none', async () => {
      const { semanticModelId, fileId } = await withFile();
      const runId = await run(semanticModelId, 'completed');
      await read({ runId }, 'sql_file', fileId, [JOIN]);

      await merge(runId, semanticModelId, BOTH);

      expect((await held(semanticModelId)).length).toBe(3);
      expect(await rows({ runId, semanticModelId: null })).toBe(0);
    });
  });
});
