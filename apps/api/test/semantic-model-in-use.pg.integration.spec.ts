/**
 * #746 on a real PostgreSQL: a semantic model that has ontologies is not
 * deleted, and an ontology created while its model is being deleted either
 * stops the deletion (409) or is refused itself (404), also between two API
 * processes.
 *
 * Opt-in: runs only when ONTOLOGY_DELETION_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It deletes what it creates. Neo4j is a stub.
 *   ONTOLOGY_DELETION_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-in-use.pg
 */
import { randomUUID } from 'crypto';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { removeSemanticModel } from '../src/semantic-models/semantic-model-removal';
import { SemanticModelsService } from '../src/semantic-models/semantic-models.service';
import { fakeGraphFence } from './helpers/graph-fence';

const database = process.env.ONTOLOGY_DELETION_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;
const ROUNDS = 25;

/** The status and body of the refusal a promise ends with. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: any }> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeIfDb('Deleting a semantic model that ontologies use (PostgreSQL integration, #746)', () => {
  jest.setTimeout(60_000);

  let one: PrismaClient;
  let two: PrismaClient;
  let models: SemanticModelsService;
  let ontologies: OntologiesService;
  let userId: string;
  let connectionId: string;
  const wins = { created: 0, deleted: 0 };

  const newModel = async () =>
    (
      await one.semanticModel.create({
        data: { name: `del746-${randomUUID()}`, connectionId, databaseName: 'db', status: 'ready', model: { semantic_model: [{ name: 'm', datasets: [] }] } },
      })
    ).id;
  const newOntology = (semanticModelId: string, data: Record<string, unknown> = {}) =>
    one.ontology.create({ data: { name: 'Operaciones', semanticModelId, status: 'ready', ...data } as any });
  /** The other process creates; its build runs against the stubbed graph. */
  const create = (semanticModelId: string) => ontologies.createInBackground({ name: 'Operaciones', semanticModelId } as any, userId);
  const idle = async () => {
    while ((ontologies as any).runningBuilds.size > 0) await pause(5);
  };
  const exists = async (id: string) => (await one.semanticModel.count({ where: { id } })) === 1;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    one = new PrismaClient({ datasourceUrl });
    two = new PrismaClient({ datasourceUrl });
    models = new SemanticModelsService(one as unknown as PrismaService, {} as any, {} as any);
    const neo = {
      fence: fakeGraphFence(),
      deleteGraph: async () => undefined,
      loadGraph: async () => ({ nodeCount: 1, relationshipCount: 0 }),
      embedGraph: async () => ({ total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null }),
    };
    ontologies = new OntologiesService(two as unknown as PrismaService, neo as any, { invalidate: () => undefined } as any);
    userId = (await one.user.create({ data: { email: `del746-${randomUUID()}@example.test` } })).id;
    connectionId = (await one.dataConnection.create({ data: { name: `del746-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  afterAll(async () => {
    if (!one) return;
    await idle();
    await one.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
    await one.semanticModelRun.deleteMany({ where: { connectionId } });
    await one.semanticModel.deleteMany({ where: { connectionId } });
    await one.dataConnection.delete({ where: { id: connectionId } });
    await one.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await one.user.delete({ where: { id: userId } });
    await one.$disconnect();
    await two.$disconnect();
  });

  it.each(['creating', 'ready', 'failed', 'deleting'])('refuses while a %s ontology uses the model, and changes nothing', async (status) => {
    const id = await newModel();
    const ontology = await newOntology(id, { status });

    const { status: code, body } = await refusal(models.delete(id, userId));

    expect(code).toBe(409);
    expect(body).toEqual({
      code: 'SEMANTIC_MODEL_IN_USE',
      message: 'The semantic model is used by 1 ontology. Delete it first.',
      details: { ontologies: [{ id: ontology.id, name: 'Operaciones' }] },
    });
    expect(await exists(id)).toBe(true);
    expect(await one.ontology.findUnique({ where: { id: ontology.id } })).toEqual(ontology);
    expect(await one.auditEvent.count({ where: { targetId: id } })).toBe(0);
    // The database holds the line too (no cascade)
    await expect(one.semanticModel.deleteMany({ where: { id } })).rejects.toMatchObject({ code: 'P2003' });
  });

  it('deletes a model that no ontology uses; its runs stay', async () => {
    const id = await newModel();
    const run = await one.semanticModelRun.create({
      data: { semanticModelId: id, connectionId, databaseName: 'db', selectedSchemas: [], selectedTables: [], status: 'completed' } as any,
    });

    await models.delete(id, userId);

    expect(await exists(id)).toBe(false);
    expect((await one.semanticModelRun.findUniqueOrThrow({ where: { id: run.id } })).semanticModelId).toBeNull();
    expect((await refusal(models.delete(id, userId))).status).toBe(404);
  });

  it('waits for an ontology that is being created, then sees it', async () => {
    const id = await newModel();
    let deleted!: Promise<{ status: number; body: any }>;
    let settled = false;

    const created = await two.$transaction(async (tx) => {
      const ontology = await tx.ontology.create({ data: { name: 'Finanzas', semanticModelId: id } });
      deleted = refusal(models.delete(id, userId)).finally(() => (settled = true));
      await pause(400);
      expect(settled).toBe(false);
      return ontology;
    });

    const { status, body } = await deleted;
    expect(status).toBe(409);
    expect(body.details.ontologies).toEqual([{ id: created.id, name: 'Finanzas' }]);
    expect(await exists(id)).toBe(true);
  });

  it('a creation that read the model before its deletion ended is a 404, not a database error', async () => {
    const id = await newModel();
    let creation!: Promise<{ status: number; body: any }>;
    let settled = false;

    await one.$transaction(async (tx) => {
      await tx.semanticModel.delete({ where: { id } });
      creation = refusal(create(id)).finally(() => (settled = true));
      await pause(400);
      expect(settled).toBe(false);
    });

    expect((await creation).status).toBe(404);
    expect(await one.ontology.count({ where: { semanticModelId: id } })).toBe(0);
  });

  it('answers the same 409 when only the foreign key stops the delete', async () => {
    const id = await newModel();
    const ontology = await newOntology(id);
    // The check inside the transaction sees no ontology
    const blind = {
      $transaction: (work: any, options: any) =>
        one.$transaction((tx) => work({ $executeRaw: tx.$executeRaw.bind(tx), semanticModel: tx.semanticModel, ontology: { findMany: async () => [] } }), options),
      ontology: one.ontology,
    } as unknown as PrismaService;

    const { status, body } = await refusal(removeSemanticModel(blind, id));

    expect(status).toBe(409);
    expect(body.details.ontologies).toEqual([{ id: ontology.id, name: ontology.name }]);
    expect(await exists(id)).toBe(true);
  });

  it(`create against delete, ${ROUNDS} times: exactly one of the two is refused`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const id = await newModel();
      const start = (work: () => Promise<unknown>, delay: number) => pause(delay).then(work);
      // From the delete 12 ms ahead to the create 12 ms ahead
      const lead = round - Math.floor(ROUNDS / 2);
      const [deleted, created] = await Promise.allSettled([
        start(() => models.delete(id, userId), Math.max(0, lead)),
        start(() => create(id), Math.max(0, -lead)),
      ]);
      await idle();

      expect([deleted.status, created.status].sort()).toEqual(['fulfilled', 'rejected']);
      if (deleted.status === 'fulfilled') {
        wins.deleted++;
        expect((created as PromiseRejectedResult).reason.getStatus()).toBe(404);
        expect(await exists(id)).toBe(false);
      } else {
        wins.created++;
        expect(deleted.reason.getStatus()).toBe(409);
        expect(deleted.reason.getResponse().details.ontologies).toHaveLength(1);
        expect(await one.ontology.count({ where: { semanticModelId: id } })).toBe(1);
      }
    }
    expect(wins.created + wins.deleted).toBe(ROUNDS);
  });
});
