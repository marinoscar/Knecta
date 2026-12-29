/**
 * Creates the benchmark user, warehouse connection, semantic model and
 * ontology through the normal application services, so the benchmark
 * exercises the real ontology creation path (Prisma + Neo4j + embeddings).
 */
import { INestApplicationContext } from '@nestjs/common';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { ConnectionsService } from '../../../src/connections/connections.service';
import { OntologiesService } from '../../../src/ontologies/ontologies.service';
import { ValueIndexService } from '../../../src/ontologies/value-index/value-index.service';
import { buildOsiModel, osiModelFingerprint } from '../../../src/benchmarks/packs/knecta-fixture/osi-model';
import { newModelSources } from '../../../src/semantic-models/sources/source-rows';
import { WarehouseConfig } from './warehouse';

export const BENCH_EMAIL = 'benchmark@knecta.local';
export const BENCH_CONNECTION_NAME = 'Benchmark Retail Fixture';
export const BENCH_MODEL_NAME = 'Benchmark Retail Fixture';
export const BENCH_ONTOLOGY_NAME = 'Benchmark Retail Fixture';
/** Version of the graph and embedding layout the benchmark ontology was built with. */
export const GRAPH_SCHEME = 'graph-v2-emb-fields';

export interface BenchmarkSetup {
  userId: string;
  ontologyId: string;
  fingerprint: string;
  reused: boolean;
}

export async function ensureBenchmarkOntology(
  app: INestApplicationContext,
  cfg: WarehouseConfig,
  log: (msg: string) => void,
): Promise<BenchmarkSetup> {
  const prisma = app.get(PrismaService, { strict: false });
  const connections = app.get(ConnectionsService, { strict: false });
  const ontologies = app.get(OntologiesService, { strict: false });

  const user = await prisma.user.upsert({
    where: { email: BENCH_EMAIL },
    update: { isActive: true },
    create: { email: BENCH_EMAIL, providerDisplayName: 'Benchmark Runner', isActive: true },
  });

  const fingerprint = `${osiModelFingerprint()}:${cfg.host}:${cfg.port}:${cfg.database}`;
  // The suffix changes when the graph or its embeddings change shape, so an
  // older benchmark ontology is rebuilt (DA2.6: field and metric embeddings).
  const marker = `benchmark-fixture:${fingerprint}:${GRAPH_SCHEME}`;

  const existing = await prisma.ontology.findMany({ where: { name: BENCH_ONTOLOGY_NAME } });
  const reusable = existing.find((o) => o.status === 'ready' && o.description === marker);
  if (reusable) {
    log(`reusing ontology ${reusable.id}`);
    return { userId: user.id, ontologyId: reusable.id, fingerprint, reused: true };
  }

  // Stale or failed benchmark data: remove it (Neo4j graph included) and rebuild.
  // An ontology of any name on one of its models would keep that model (ON DELETE RESTRICT).
  const byConnection = { connection: { name: BENCH_CONNECTION_NAME } };
  const stale = await prisma.ontology.findMany({
    where: { OR: [{ name: BENCH_ONTOLOGY_NAME }, { semanticModel: { OR: [{ name: BENCH_MODEL_NAME }, byConnection] } }] },
    select: { id: true },
  });
  for (const o of stale) await ontologies.deleteAndWait(o.id, user.id);
  await prisma.semanticModel.deleteMany({ where: { name: BENCH_MODEL_NAME } });
  // The connection FKs are ON DELETE RESTRICT: whatever uses the connection goes first
  await prisma.semanticModelRun.deleteMany({ where: byConnection });
  await prisma.semanticModel.deleteMany({ where: byConnection });
  await prisma.dataConnection.deleteMany({ where: { name: BENCH_CONNECTION_NAME } });

  const connection = await connections.create(
    {
      name: BENCH_CONNECTION_NAME,
      description: 'Benchmark fixture warehouse (invented retail data)',
      dbType: 'postgresql',
      host: cfg.host,
      port: cfg.port,
      databaseName: cfg.database,
      username: cfg.user,
      password: cfg.password,
      useSsl: cfg.ssl,
    } as any,
    user.id,
  );

  const model = buildOsiModel();
  const def = model.semantic_model[0];
  const semanticModel = await prisma.semanticModel.create({
    data: {
      name: BENCH_MODEL_NAME,
      description: def.description,
      connectionId: (connection as any).id,
      databaseName: cfg.database,
      sources: await newModelSources(prisma, [{ connectionId: (connection as any).id, databaseName: cfg.database }]),
      status: 'ready',
      model: model as any,
      tableCount: def.datasets.length,
      fieldCount: def.datasets.reduce((n, d) => n + (d.fields?.length ?? 0), 0),
      relationshipCount: def.relationships?.length ?? 0,
      metricCount: def.metrics?.length ?? 0,
      createdByUserId: user.id,
    },
  });

  const ontology: any = await ontologies.create(
    { name: BENCH_ONTOLOGY_NAME, description: marker, semanticModelId: semanticModel.id } as any,
    // The person who owns the bench: the model must be reachable for whoever builds on it
    { id: user.id, roles: ['admin'] },
  );
  if (ontology.status !== 'ready') {
    throw new Error(`Ontology creation failed: ${ontology.errorMessage ?? ontology.status}`);
  }
  log(`created ontology ${ontology.id} (${ontology.nodeCount} nodes, ${ontology.relationshipCount} relationships)`);
  return { userId: user.id, ontologyId: ontology.id, fingerprint, reused: false };
}

/**
 * Make sure the value index (DA2.14) of the benchmark ontology is built before
 * questions run: wait for the build ontology creation started, and build it
 * when it has never been built. Does nothing when the index is switched off.
 * Logs counts only, never values.
 */
export async function ensureValueIndex(
  app: INestApplicationContext,
  ontologyId: string,
  log: (msg: string) => void,
): Promise<void> {
  const valueIndex = app.get(ValueIndexService, { strict: false });
  if (!(await valueIndex.getSettings()).enabled) {
    log('value index: switched off');
    return;
  }
  while (valueIndex.isRunning(ontologyId)) await new Promise((r) => setTimeout(r, 500));
  let status = await valueIndex.getStatus(ontologyId);
  if (!status.lastRefreshedAt) {
    await valueIndex.build(ontologyId);
    status = await valueIndex.getStatus(ontologyId);
  }
  log(`value index: ${status.fieldsIndexed} fields indexed, ${status.fieldsSkipped} skipped, ${status.valuesStored} values`);
}
