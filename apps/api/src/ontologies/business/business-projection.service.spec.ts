import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import {
  BUSINESS_GRAPH_INDEXES,
  BusinessProjectionService,
  CONCEPT_EMBEDDING_INDEX,
  CONCEPT_RELATIONSHIP_EMBEDDING_INDEX,
  PROJECTION_CYPHER,
} from './business-projection.service';
import { currentAiUsage, startAiUsage } from '../../ai-usage/ai-usage-context';
import { WriteRefusedError } from '../../common/utils/write-refused-error';
import { affectedConcepts } from './business-projection-plan';
import { ProjectionSupersededError } from '../build/graph-fence';
import type { BusinessLayer } from './business-ontology-read.service';
import type { MappingDocument, OntologyDocument } from './business.types';

// The real plan; `affectedConcepts` is wrapped to see whether a refresh looks for referrers.
jest.mock('./business-projection-plan', () => {
  const actual = jest.requireActual('./business-projection-plan');
  return { ...actual, affectedConcepts: jest.fn((...args: unknown[]) => actual.affectedConcepts(...args)) };
});

const FIXTURES = join(__dirname, '../../../test/fixtures/ossie');
const yaml = <T>(file: string) => load(readFileSync(join(FIXTURES, file), 'utf8')) as T;
const ONTOLOGY_ID = '11111111-1111-1111-1111-111111111111';

function layerOf(name: string, stale = false): BusinessLayer {
  const document = yaml<OntologyDocument>(`${name}.ontology.yaml`);
  return {
    ontology: { id: ONTOLOGY_ID, name, description: null, semanticModelName: name, semanticModel: yaml(`${name}.semantic_model.yaml`) },
    model: { projectionStale: stale } as BusinessLayer['model'],
    document,
    concepts: [],
    mappings: yaml<MappingDocument>(`${name}.mapping.yaml`).concept_mappings,
  };
}

interface Run {
  cypher: string;
  params: Record<string, any>;
}

/** A fake Neo4j: records every statement and keeps embedding hashes like the real nodes would. */
function fakeNeo(options: { priorNeighbours?: string[]; failWrite?: boolean } = {}) {
  const writes: Run[][] = [];
  const hashes = new Map<string, string>();
  const tx = (runs: Run[]) => ({
    run: jest.fn(async (cypher: string, params: Record<string, any> = {}) => {
      runs.push({ cypher, params });
      if (cypher === PROJECTION_CYPHER.priorNeighbours) {
        return { records: [{ get: () => options.priorNeighbours ?? [] }] };
      }
      if (cypher === PROJECTION_CYPHER.existingHashes || cypher === PROJECTION_CYPHER.existingHashesOf) {
        return {
          records: [...hashes.entries()].map(([id, hash]) => ({ get: (k: string) => (k === 'id' ? id : hash) })),
        };
      }
      if (cypher === PROJECTION_CYPHER.upsertConcepts || cypher === PROJECTION_CYPHER.upsertRelationships) {
        const prefix = cypher === PROJECTION_CYPHER.upsertConcepts ? 'c:' : 'r:';
        for (const row of params.rows) {
          if (row.action === 'clear') hashes.delete(prefix + (row.name ?? row.key));
        }
      }
      if (cypher === PROJECTION_CYPHER.setConceptEmbeddings || cypher === PROJECTION_CYPHER.setRelationshipEmbeddings) {
        const prefix = cypher === PROJECTION_CYPHER.setConceptEmbeddings ? 'c:' : 'r:';
        for (const row of params.rows) hashes.set(prefix + (row.name ?? row.key), row.embeddingHash);
      }
      return { records: [] };
    }),
  });
  const neoGraph = {
    writeTransaction: jest.fn(async (work: (t: any) => Promise<unknown>) => {
      const runs: Run[] = [];
      const result = await work(tx(runs));
      if (options.failWrite && runs.some((r) => r.cypher.includes('UNWIND'))) throw new Error('neo4j down');
      writes.push(runs);
      return result;
    }),
    readTransaction: jest.fn(async (work: (t: any) => Promise<unknown>) => work(tx([]))),
  };
  return { neoGraph, writes, hashes };
}

function setup(opts: { layer: BusinessLayer; neo?: ReturnType<typeof fakeNeo>; provider?: boolean }) {
  const neo = opts.neo ?? fakeNeo();
  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    ontology: { findUnique: jest.fn().mockResolvedValue({ status: 'ready' }) },
    ontologyBusinessModel: { findUnique: jest.fn().mockResolvedValue({ projectionStale: opts.layer.model?.projectionStale ?? false }) },
  };
  const generateEmbeddings = jest.fn(async (texts: string[]) => texts.map(() => [0.1, 0.2, 0.3]));
  const provider = { generateEmbeddings, getDimensions: () => 3, getProviderName: () => 'fake', generateEmbedding: jest.fn() };
  const embeddingService = {
    getProvider: jest.fn(() => {
      if (opts.provider === false) throw new Error('no key');
      return provider;
    }),
  };
  const neoVector = { ensureVectorIndex: jest.fn().mockResolvedValue(undefined) };
  const service = new BusinessProjectionService(prisma as any, neo.neoGraph as any, neoVector as any, embeddingService as any);
  const loadLayer = jest.fn(async () => opts.layer);
  (service as any).reader = { loadLayer };
  // The lock of the writes across processes (SRV.1) is `GraphFence`'s, stubbed out of the statements counted here
  const fence = {
    ensureConstraint: jest.fn().mockResolvedValue(undefined),
    serialize: jest.fn().mockResolvedValue(undefined),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  (service as any).fence = fence;
  // Likewise the graph version: `$executeRaw` here counts the writes of the stale mark
  const raiseGraphVersion = jest.fn().mockResolvedValue(undefined);
  (service as any).raiseGraphVersion = raiseGraphVersion;
  return { service, prisma, neo, neoVector, generateEmbeddings, loadLayer, fence, raiseGraphVersion };
}

const EMBEDDING_STATEMENTS: string[] = [PROJECTION_CYPHER.setConceptEmbeddings, PROJECTION_CYPHER.setRelationshipEmbeddings];
const isEmbeddingWrite = (runs: Run[]) => runs.length > 0 && runs.every((r) => EMBEDDING_STATEMENTS.includes(r.cypher));
/**
 * The main data transaction of the last refresh: the first write transaction holds the index
 * statements, and the transactions after the main one store one embedding batch each (#535).
 */
const dataRuns = (writes: Run[][]) => writes.filter((w) => !isEmbeddingWrite(w)).at(-1)!;
/** The transactions that store embedding batches. */
const embeddingWrites = (writes: Run[][]) => writes.filter(isEmbeddingWrite);
const rowsOf = (runs: Run[], cypher: string) => runs.find((r) => r.cypher === cypher)?.params.rows ?? [];

describe('BusinessProjectionService', () => {
  it('a refusal before the main write, or before the vectors, ends the refresh and leaves it stale (#772)', async () => {
    for (const allowed of [0, 1]) {
      const { service, neo, prisma } = setup({ layer: layerOf('people') });
      const refusal = new Error('not yours');
      let left = allowed;
      const beforeBatch = async () => {
        if (left-- <= 0) throw refusal;
      };
      await expect(service.refresh('ont-1', undefined, { beforeBatch })).rejects.toBe(refusal);
      expect(neo.writes).toHaveLength(1 + allowed); // the indexes, and the main write
      expect(embeddingWrites(neo.writes)).toHaveLength(0);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1); // marked stale, never cleared
    }
  });

  it('asks `inWrite` first in the main write and in each batch of vectors; a refusal ends the refresh and leaves it stale (#772)', async () => {
    const check = async (tx: any) => void (await tx.run('CHECK'));
    const all = setup({ layer: layerOf('people') });
    await all.service.refresh('ont-1', undefined, { inWrite: check });
    expect(all.neo.writes.slice(1).map((w) => w[0].cypher)).toEqual(['CHECK', 'CHECK']);

    for (const allowed of [0, 1]) {
      const { service, neo, prisma } = setup({ layer: layerOf('people') });
      const refusal = new WriteRefusedError('not yours');
      let left = allowed;
      const inWrite = async () => {
        if (left-- <= 0) throw refusal;
      };
      await expect(service.refresh('ont-1', undefined, { inWrite })).rejects.toBe(refusal);
      expect(neo.writes).toHaveLength(1 + allowed);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    }
  });

  it('does not clear the stale mark once the build is another one\'s (#772)', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people') });
    const refusal = new WriteRefusedError('not yours');
    let left = 2; // the main write and the one batch of vectors
    const beforeBatch = async () => {
      if (left-- <= 0) throw refusal;
    };
    await expect(service.refresh('ont-1', undefined, { beforeBatch })).rejects.toBe(refusal);
    expect(embeddingWrites(neo.writes)).toHaveLength(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('full refresh writes every node and edge of the example, in one transaction', async () => {
    const { service, neo, neoVector } = setup({ layer: layerOf('people') });
    const result = await service.refresh(ONTOLOGY_ID);
    expect(result).toMatchObject({ full: true, removed: [] });
    expect(result!.projected).toHaveLength(7);
    // One transaction for the range indexes, one for the data, one for the single embedding batch (17 texts).
    expect(neo.writes).toHaveLength(3);
    expect(neo.writes[0].map((r) => r.cypher)).toEqual(BUSINESS_GRAPH_INDEXES);
    expect(embeddingWrites(neo.writes)).toHaveLength(1);
    const runs = dataRuns(neo.writes);
    expect(rowsOf(runs, PROJECTION_CYPHER.upsertConcepts)).toHaveLength(7);
    expect(rowsOf(runs, PROJECTION_CYPHER.upsertRelationships)).toHaveLength(10);
    expect(rowsOf(runs, PROJECTION_CYPHER.createPlays)).toHaveLength(18);
    expect(rowsOf(runs, PROJECTION_CYPHER.createMapsTo)).toHaveLength(3);
    // A full refresh removes whatever is not in Postgres.
    expect(runs.find((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)!.params).toMatchObject({ full: true });
    expect(neoVector.ensureVectorIndex).toHaveBeenCalledWith(CONCEPT_EMBEDDING_INDEX, 'Concept', 'embedding', 3, 'cosine');
    expect(neoVector.ensureVectorIndex).toHaveBeenCalledWith(CONCEPT_RELATIONSHIP_EMBEDDING_INDEX, 'ConceptRelationship', 'embedding', 3, 'cosine');
    const employee = rowsOf(runs, PROJECTION_CYPHER.upsertConcepts).find((r: any) => r.name === 'Employee');
    expect(employee.props).toMatchObject({ type: 'entity', status: 'mapped', statusReason: null });
    expect(employee.props.degree.toNumber()).toBe(2);
    // New text: the main write removes any old vector; the vector comes in the embedding transaction.
    expect(employee.action).toBe('clear');
  });

  it('editing one concept re-projects it and its referrers only', async () => {
    const neo = fakeNeo({ priorNeighbours: ['Employee', 'ExitEvent'] });
    const { service } = setup({ layer: layerOf('people'), neo });
    const result = await service.refresh(ONTOLOGY_ID, ['Department']);
    expect(result).toMatchObject({ full: false, projected: ['Department', 'Employee'], removed: [] });
    const runs = dataRuns(neo.writes);
    expect(rowsOf(runs, PROJECTION_CYPHER.upsertConcepts).map((r: any) => r.name)).toEqual(['Department', 'Employee']);
    const owners = new Set(rowsOf(runs, PROJECTION_CYPHER.upsertRelationships).map((r: any) => r.props.owner));
    expect([...owners]).toEqual(['Department', 'Employee']);
    expect(rowsOf(runs, PROJECTION_CYPHER.upsertRelationships)).toHaveLength(2 + 5);
    // Partners whose link counts may change get a counts-only update.
    expect(rowsOf(runs, PROJECTION_CYPHER.updateCounts).map((r: any) => r.name)).toEqual(['ExitEvent']);
    // No removal of other concepts.
    expect(runs.some((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)).toBe(false);
    const written = runs.reduce((n, r) => n + (Array.isArray(r.params.rows) ? r.params.rows.length : 0), 0);
    expect(written).toBeLessThan(7 + 10 + 18 + 3);
  });

  it('a refresh that names every concept is a full one, without looking for referrers; one name less stays partial (#692)', async () => {
    const affected = jest.mocked(affectedConcepts).mockClear();
    const layer = layerOf('people');
    const names = layer.document.concepts.map((c) => c.name);

    const { service, neo } = setup({ layer });
    const all = await service.refresh(ONTOLOGY_ID, [...names].reverse().concat('OldName'));
    expect(all).toMatchObject({ full: true, projected: names, removed: [] });
    expect(affected).not.toHaveBeenCalled();
    // A name that is gone is removed too: a full refresh removes whatever is not in Postgres.
    expect(dataRuns(neo.writes).find((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)!.params).toMatchObject({ full: true, keep: names });

    // Employee is left out and is a referrer: everything is written, by the partial path.
    const partial = setup({ layer });
    const most = await partial.service.refresh(ONTOLOGY_ID, names.filter((n) => n !== 'Employee'));
    expect(most).toMatchObject({ full: false, removed: [] });
    expect(affected).toHaveBeenCalledTimes(1);
    expect(dataRuns(partial.neo.writes).some((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)).toBe(false);
  });

  it('a deleted (or renamed-away) concept is removed', async () => {
    const neo = fakeNeo();
    const { service } = setup({ layer: layerOf('people'), neo });
    const result = await service.refresh(ONTOLOGY_ID, ['OldName']);
    expect(result).toMatchObject({ projected: [], removed: ['OldName'] });
    const runs = dataRuns(neo.writes);
    expect(runs.find((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)!.params).toMatchObject({ full: false, removed: ['OldName'] });
    expect(runs.find((r) => r.cypher === PROJECTION_CYPHER.removeRelationshipsOfRemoved)).toBeDefined();
  });

  it('unchanged text is not re-embedded', async () => {
    const neo = fakeNeo();
    const { service, generateEmbeddings } = setup({ layer: layerOf('people'), neo });
    const first = await service.refresh(ONTOLOGY_ID);
    expect(first!.embedded).toBe(17);
    generateEmbeddings.mockClear();
    const second = await service.refresh(ONTOLOGY_ID);
    expect(second!.embedded).toBe(0);
    expect(generateEmbeddings).not.toHaveBeenCalled();
    const rows = rowsOf(dataRuns(neo.writes), PROJECTION_CYPHER.upsertConcepts);
    expect(rows.every((r: any) => r.action === 'keep')).toBe(true);

    // Change one description: only that concept is embedded again.
    const layer = layerOf('people');
    layer.document.concepts.find((c) => c.name === 'Department')!.description = 'A unit of the company.';
    const again = setup({ layer, neo });
    (again.service as any).rangeIndexesEnsured = true;
    const third = await again.service.refresh(ONTOLOGY_ID, ['Department']);
    expect(third!.embedded).toBe(1);
    expect(again.generateEmbeddings).toHaveBeenCalledWith([expect.stringContaining('A unit of the company.')], { retry: false });
  });

  it('the embedding calls belong to who started each refresh, also one that waited behind another (#990)', async () => {
    const { service, neo, loadLayer, generateEmbeddings } = setup({ layer: layerOf('people') });
    // Every refresh finds no vector
    loadLayer.mockImplementation(async () => (neo.hashes.clear(), layerOf('people')));
    const contexts: unknown[] = [];
    generateEmbeddings.mockImplementation(async (texts: string[]) => (contexts.push(currentAiUsage()), texts.map(() => [0.1, 0.2, 0.3])));
    const answer = { userId: 'user-1', feature: 'data_agent' as const };
    const write = { userId: 'user-2', feature: 'ontology_build' as const };
    await Promise.all([
      startAiUsage(answer, () => service.refresh(ONTOLOGY_ID)),
      startAiUsage(write, () => service.refresh(ONTOLOGY_ID)),
      service.refresh(ONTOLOGY_ID),
    ]);
    expect(contexts).toEqual([answer, write, { userId: null, feature: 'ontology_build', sourceType: 'ontology', sourceId: ONTOLOGY_ID }]);
  });

  it('projects without vectors when no embedding provider is configured', async () => {
    const { service, neo, neoVector } = setup({ layer: layerOf('people'), provider: false });
    const result = await service.refresh(ONTOLOGY_ID);
    expect(result!.embedded).toBe(0);
    expect(neoVector.ensureVectorIndex).not.toHaveBeenCalled();
    expect(rowsOf(dataRuns(neo.writes), PROJECTION_CYPHER.upsertConcepts).every((r: any) => r.action === 'keep')).toBe(true);
  });

  it('the main write carries no vector: changed text is cleared there (null in the SET map) and the vector is stored after it', async () => {
    const { service, neo } = setup({ layer: layerOf('people') });
    await service.refresh(ONTOLOGY_ID);
    const main = rowsOf(dataRuns(neo.writes), PROJECTION_CYPHER.upsertConcepts);
    expect(main.every((r: any) => r.action === 'clear' && r.props.embedding === null && r.props.embeddingHash === null)).toBe(true);
    const stored = embeddingWrites(neo.writes).flatMap((w) => rowsOf(w, PROJECTION_CYPHER.setConceptEmbeddings));
    const employee = stored.find((r: any) => r.name === 'Employee');
    expect(employee).toMatchObject({ embedding: [0.1, 0.2, 0.3], embeddingHash: expect.any(String) });
    // The embedding transaction comes after the main one.
    expect(neo.writes.indexOf(embeddingWrites(neo.writes)[0])).toBeGreaterThan(neo.writes.indexOf(dataRuns(neo.writes)));

    // A failed embedding call does not fail the refresh: no vector is stored, and the old ones are gone.
    const failing = setup({ layer: layerOf('people') });
    failing.generateEmbeddings.mockRejectedValue(new Error('provider down'));
    const result = await failing.service.refresh(ONTOLOGY_ID);
    expect(result!.embedded).toBe(0);
    expect(embeddingWrites(failing.neo.writes)).toHaveLength(0);
    const rows = rowsOf(dataRuns(failing.neo.writes), PROJECTION_CYPHER.upsertConcepts);
    expect(rows.every((r: any) => r.action === 'clear' && r.props.embedding === null && r.props.embeddingHash === null)).toBe(true);
    expect(failing.prisma.$executeRaw.mock.calls.at(-1)!.slice(1)).toEqual([false, ONTOLOGY_ID]);
  });

  it('sends the statements of a refresh without waiting for each result, and fails the refresh when one fails', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people') });
    await service.refresh(ONTOLOGY_ID); // indexes ensured
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    neo.neoGraph.writeTransaction.mockImplementationOnce(async (work: (t: any) => Promise<unknown>) =>
      work({
        run: (cypher: string) => {
          order.push(cypher);
          // Nothing resolves until every statement was sent; one of them fails.
          return gate.then(() => {
            if (cypher === PROJECTION_CYPHER.createPlays) throw new Error('constraint');
            return { records: [] };
          });
        },
      }),
    );
    const pending = service.refresh(ONTOLOGY_ID, ['Department']);
    // The service yields between statements, so wait for the last one asserted here (bounded), not a fixed time.
    for (let i = 0; i < 400 && !order.includes(PROJECTION_CYPHER.createMapsTo); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    // Every statement is out before any result came back, in the order they run.
    expect(order).toEqual(
      expect.arrayContaining([PROJECTION_CYPHER.removePlays, PROJECTION_CYPHER.upsertConcepts, PROJECTION_CYPHER.createPlays, PROJECTION_CYPHER.createMapsTo]),
    );
    expect(order.indexOf(PROJECTION_CYPHER.removePlays)).toBeLessThan(order.indexOf(PROJECTION_CYPHER.createPlays));
    release();
    await expect(pending).rejects.toThrow('constraint');
    expect(prisma.$executeRaw.mock.calls.at(-1)!.slice(1)).toEqual([true, ONTOLOGY_ID]);
  });

  it('a failed refresh marks the projection stale and rethrows', async () => {
    const neo = fakeNeo({ failWrite: true });
    const { service, prisma } = setup({ layer: layerOf('people'), neo });
    await expect(service.refresh(ONTOLOGY_ID, ['Department'])).rejects.toThrow('neo4j down');
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual([true, ONTOLOGY_ID]);
  });

  it('while stale, a named refresh becomes a full one and clears the flag', async () => {
    const { service, prisma } = setup({ layer: layerOf('people', true) });
    const result = await service.refresh(ONTOLOGY_ID, ['Department']);
    expect(result!.full).toBe(true);
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual([false, ONTOLOGY_ID]);
  });

  it('retryIfStale re-projects only a stale layer and never throws', async () => {
    const fresh = setup({ layer: layerOf('people') });
    expect(await fresh.service.retryIfStale(ONTOLOGY_ID)).toBe(false);
    expect(fresh.loadLayer).not.toHaveBeenCalled();

    const stale = setup({ layer: layerOf('people', true) });
    expect(await stale.service.retryIfStale(ONTOLOGY_ID)).toBe(true);

    const failing = setup({ layer: layerOf('people', true), neo: fakeNeo({ failWrite: true }) });
    expect(await failing.service.retryIfStale(ONTOLOGY_ID, true)).toBe(false);
  });

  it('removeAll deletes the relationship nodes, then the concepts, in batches until none is left', async () => {
    const { service, neo } = setup({ layer: layerOf('people') });
    const left: Record<string, number> = {
      [PROJECTION_CYPHER.removeSomeRelationships]: 2500,
      [PROJECTION_CYPHER.removeSomeConcepts]: 7,
    };
    const deleted: Array<[string, number]> = [];
    neo.neoGraph.writeTransaction.mockImplementation(async (work: (t: any) => Promise<unknown>) =>
      work({
        run: async (cypher: string, params: any) => {
          expect(params.ontologyId).toBe(ONTOLOGY_ID);
          const n = Math.min(left[cypher], params.limit.toNumber());
          left[cypher] -= n;
          deleted.push([cypher, n]);
          return { records: [{ get: () => n }] };
        },
      }),
    );
    await service.removeAll(ONTOLOGY_ID);
    expect(deleted).toEqual([
      [PROJECTION_CYPHER.removeSomeRelationships, 1000],
      [PROJECTION_CYPHER.removeSomeRelationships, 1000],
      [PROJECTION_CYPHER.removeSomeRelationships, 500],
      [PROJECTION_CYPHER.removeSomeConcepts, 7],
    ]);
  });

  it('refreshes of one ontology run one at a time', async () => {
    const { service, loadLayer } = setup({ layer: layerOf('people') });
    const order: string[] = [];
    loadLayer.mockImplementation(async () => {
      order.push('start');
      await new Promise((r) => setTimeout(r, 5));
      order.push('end');
      return layerOf('people');
    });
    await Promise.all([service.refresh(ONTOLOGY_ID, ['Department']), service.refresh(ONTOLOGY_ID, ['Employee'])]);
    expect(order).toEqual(['start', 'end', 'start', 'end']);
  });
});

/**
 * A layer large enough for several embedding batches: `count` concepts with one
 * attribute each, so `2 * count` texts, concepts first. With 150 the batches
 * are 100 concepts, then 50 concepts and 50 relationships, then 100
 * relationships. Every description carries a marker that must never be logged.
 */
function largeLayer(count = 150, stale = false): BusinessLayer {
  const concepts = Array.from({ length: count }, (_, i) => ({
    name: `Concept${i}`,
    type: 'EntityType',
    description: `SECRET-DESCRIPTION ${i}, kept by Lucía Hernández.`,
    relationships: [
      {
        name: 'label',
        roles: [{ concept: 'String' }],
        verbalizes: [`{Concept${i}} is labelled {String}`],
        description: `SECRET-SENTENCE ${i}, written by José Ramírez.`,
      },
    ],
  }));
  return {
    ontology: { id: ONTOLOGY_ID, name: 'large', description: null, semanticModelName: 'large', semanticModel: null },
    model: { projectionStale: stale } as BusinessLayer['model'],
    document: { name: 'large', concepts } as unknown as OntologyDocument,
    concepts: [],
    mappings: [],
  };
}

/** Make the embedding write transactions with these 1-based numbers fail before anything is stored. */
function failEmbeddingWrites(neo: ReturnType<typeof fakeNeo>, numbers: number[], error = new Error('write failed')) {
  const commit = neo.neoGraph.writeTransaction.getMockImplementation()!;
  let seen = 0;
  neo.neoGraph.writeTransaction.mockImplementation(async (work: (t: any) => Promise<unknown>) => {
    const sent: string[] = [];
    await work({ run: async (cypher: string) => (sent.push(cypher), { records: [] }) });
    if (sent.length > 0 && sent.every((c) => EMBEDDING_STATEMENTS.includes(c)) && numbers.includes(++seen)) throw error;
    return commit(work);
  });
}

const vectorRows = (runs: Run[]) => runs.flatMap((r) => r.params.rows as Array<{ name?: string; key?: string }>);
const staleFlags = (prisma: { $executeRaw: jest.Mock }) => prisma.$executeRaw.mock.calls.map((c) => c[1]);

describe('BusinessProjectionService embedding batches (#535)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' '));
      });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores more than 100 vectors in several transactions of at most 100 rows, none in the main write', async () => {
    const { service, neo, generateEmbeddings } = setup({ layer: largeLayer() });

    const result = await service.refresh(ONTOLOGY_ID);

    expect(result!.embedded).toBe(300);
    expect(generateEmbeddings.mock.calls.map((c) => c[0].length)).toEqual([100, 100, 100]);
    expect(embeddingWrites(neo.writes).map((w) => vectorRows(w).length)).toEqual([100, 100, 100]);
    const main = dataRuns(neo.writes);
    const mainRows = [
      ...rowsOf(main, PROJECTION_CYPHER.upsertConcepts),
      ...rowsOf(main, PROJECTION_CYPHER.upsertRelationships),
    ] as any[];
    expect(mainRows).toHaveLength(300);
    for (const row of mainRows) {
      expect(row).not.toHaveProperty('embedding');
      expect(row.props.embedding).toBeNull();
      expect(row.props.embeddingHash).toBeNull();
    }
  });

  it('uses both statements for a batch of concepts and relationships', async () => {
    const { service, neo } = setup({ layer: largeLayer() });

    await service.refresh(ONTOLOGY_ID);

    const batches = embeddingWrites(neo.writes);
    expect(batches.map((w) => w.map((r) => r.cypher))).toEqual([
      [PROJECTION_CYPHER.setConceptEmbeddings],
      [PROJECTION_CYPHER.setConceptEmbeddings, PROJECTION_CYPHER.setRelationshipEmbeddings],
      [PROJECTION_CYPHER.setRelationshipEmbeddings],
    ]);
    const mixedConcepts = rowsOf(batches[1], PROJECTION_CYPHER.setConceptEmbeddings) as any[];
    const mixedRelationships = rowsOf(batches[1], PROJECTION_CYPHER.setRelationshipEmbeddings) as any[];
    expect(mixedConcepts).toHaveLength(50);
    expect(mixedRelationships).toHaveLength(50);
    expect(mixedConcepts.every((r) => /^Concept\d+$/.test(r.name))).toBe(true);
    expect(mixedRelationships.every((r) => /^Concept\d+\.label$/.test(r.key))).toBe(true);
  });

  it.each([
    ['its write', (t: ReturnType<typeof setup>) => failEmbeddingWrites(t.neo, [2])],
    [
      'the provider call',
      (t: ReturnType<typeof setup>) =>
        t.generateEmbeddings
          .mockImplementationOnce(async (texts) => texts.map(() => [1, 0, 0]))
          .mockRejectedValueOnce(new Error('rate limited')),
    ],
    [
      'a short answer',
      (t: ReturnType<typeof setup>) =>
        t.generateEmbeddings
          .mockImplementationOnce(async (texts) => texts.map(() => [1, 0, 0]))
          .mockImplementationOnce(async () => [[1, 0, 0]]),
    ],
  ])('skips a batch that fails in %s and stores the later ones', async (_label, fail) => {
    const t = setup({ layer: largeLayer() });
    fail(t);

    const result = await t.service.refresh(ONTOLOGY_ID);

    expect(result!.embedded).toBe(200);
    expect(t.generateEmbeddings).toHaveBeenCalledTimes(3);
    expect(embeddingWrites(t.neo.writes).map((w) => vectorRows(w).length)).toEqual([100, 100]);
    expect(t.neo.hashes.size).toBe(200);
    expect(staleFlags(t.prisma)).toEqual([true, false]);
  });

  it('marks the projection stale before the main write and clears it after the last batch', async () => {
    const { service, neo, prisma, generateEmbeddings } = setup({ layer: largeLayer() });

    await service.refresh(ONTOLOGY_ID);

    expect(staleFlags(prisma)).toEqual([true, false]);
    const [marked, cleared] = prisma.$executeRaw.mock.invocationCallOrder;
    const transactions = neo.neoGraph.writeTransaction.mock.invocationCallOrder;
    const main = transactions[neo.writes.indexOf(dataRuns(neo.writes))];
    expect(marked).toBeLessThan(main);
    expect(marked).toBeLessThan(generateEmbeddings.mock.invocationCallOrder[0]);
    expect(cleared).toBeGreaterThan(transactions.at(-1)!);
    expect(cleared).toBeGreaterThan(generateEmbeddings.mock.invocationCallOrder.at(-1)!);
  });

  it('leaves the projection stale when the main write fails, and embeds nothing', async () => {
    const neo = fakeNeo({ failWrite: true });
    const { service, prisma, generateEmbeddings } = setup({ layer: largeLayer(), neo });

    await expect(service.refresh(ONTOLOGY_ID)).rejects.toThrow('neo4j down');

    expect(staleFlags(prisma)).toEqual([true]);
    expect(generateEmbeddings).not.toHaveBeenCalled();
  });

  it('retryIfStale queues nothing while a refresh is running', async () => {
    const { service, prisma, loadLayer } = setup({ layer: largeLayer(2) });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    loadLayer.mockImplementationOnce(async () => {
      await gate;
      return largeLayer(2);
    });

    const running = service.refresh(ONTOLOGY_ID);
    expect(service.isRefreshing(ONTOLOGY_ID)).toBe(true);
    await expect(service.retryIfStale(ONTOLOGY_ID, true)).resolves.toBe(false);
    await expect(service.retryIfStale(ONTOLOGY_ID)).resolves.toBe(false);
    expect(prisma.ontologyBusinessModel.findUnique).not.toHaveBeenCalled();

    release();
    await running;
    expect(loadLayer).toHaveBeenCalledTimes(1);
    expect(service.isRefreshing(ONTOLOGY_ID)).toBe(false);
  });

  it('after an interrupted embedding phase, a full refresh embeds only the nodes without a matching hash', async () => {
    const neo = fakeNeo();
    const first = setup({ layer: largeLayer(), neo });
    // Only the first batch is stored: the state a killed process leaves behind.
    failEmbeddingWrites(neo, [2, 3]);
    expect((await first.service.refresh(ONTOLOGY_ID))!.embedded).toBe(100);
    const stored = new Set(neo.hashes.keys());
    expect(stored.size).toBe(100);
    const missing = first.generateEmbeddings.mock.calls.slice(1).flatMap((c) => c[0]);

    neo.writes.length = 0;
    const again = setup({ layer: largeLayer(150, true), neo });
    const result = await again.service.refresh(ONTOLOGY_ID, ['Concept0']);

    expect(result).toMatchObject({ full: true, embedded: 200 });
    expect(again.generateEmbeddings.mock.calls.flatMap((c) => c[0])).toEqual(missing);
    const rows = rowsOf(dataRuns(neo.writes), PROJECTION_CYPHER.upsertConcepts) as any[];
    expect(rows.filter((r) => r.action === 'keep').map((r) => `c:${r.name}`)).toEqual([...stored]);
    expect(neo.hashes.size).toBe(300);
    expect(staleFlags(again.prisma)).toEqual([false]);
  });

  it('reports the main write, then the texts embedded, and returns the outcome (OB.4)', async () => {
    const run = async (t: ReturnType<typeof setup>) => {
      const steps: string[] = [];
      const result = await t.service.refresh(ONTOLOGY_ID, undefined, {
        onProjectProgress: (done, total) => steps.push(`project ${done}/${total}`),
        onProjected: () => steps.push('projected'),
        onEmbedProgress: (done, total) => steps.push(`embed ${done}/${total}`),
      });
      return { steps, embedding: result!.embedding };
    };

    const good = await run(setup({ layer: largeLayer() }));
    expect(good.steps.slice(-5)).toEqual(['projected', 'embed 0/300', 'embed 100/300', 'embed 200/300', 'embed 300/300']);
    expect(good.steps[0]).toMatch(/^project /);
    expect(good.embedding).toEqual({ total: 300, stored: 300, failed: 0, noProvider: false, errorCode: null });

    const failing = setup({ layer: largeLayer() });
    failing.generateEmbeddings.mockRejectedValueOnce(new Error('x'));
    const bad = await run(failing);
    expect(bad.steps.slice(-3)).toEqual(['embed 0/300', 'embed 100/300', 'embed 200/300']);
    expect(bad.embedding).toEqual({ total: 300, stored: 200, failed: 100, noProvider: false, errorCode: 'embedding_failed' });

    const none = await run(setup({ layer: largeLayer(), provider: false }));
    expect(none.steps.at(-1)).toBe('projected');
    expect(none.embedding).toMatchObject({ noProvider: true, failed: 0 });
  });

  it('logs no embedding text or description when a batch fails', async () => {
    const t = setup({ layer: largeLayer() });
    // Both kinds of failure repeat the text in the message, as a provider or the database may.
    const echo = 'SECRET-DESCRIPTION 0 SECRET-SENTENCE 0 Lucía Hernández';
    t.generateEmbeddings.mockImplementationOnce(async (texts) => {
      throw Object.assign(new Error(`bad input: ${texts.join(' | ')}`), { code: 'context_length_exceeded' });
    });
    failEmbeddingWrites(t.neo, [1], new Error(echo));

    const result = await t.service.refresh(ONTOLOGY_ID);

    expect(result!.embedded).toBe(100);
    const output = logged.join('\n');
    expect(output).toContain('2 embedding batches failed (unknown), 200 of 300');
    expect(output).not.toMatch(/SECRET-|Lucía|José|is labelled|bad input/);
  });
});

describe('BusinessProjectionService batches of a large refresh (OB.3)', () => {
  const statements = (writes: Run[][]) => writes.filter((w) => !isEmbeddingWrite(w) && w[0].cypher !== BUSINESS_GRAPH_INDEXES[0]);
  const all = (writes: Run[][], cypher: string, param: string) =>
    writes.flat().filter((r) => r.cypher === cypher).flatMap((r) => r.params[param] as any[]);

  it.each([
    [1000, 'one transaction', 1],
    // Concept nodes, then relationships with their edges: two batches of each
    [1001, 'several', 4],
  ])('%i concepts are written in %s', async (count, _label, transactions) => {
    // Per concept: one node, one relationship, one PLAYS edge (String has no node)
    const { service, neo } = setup({ layer: largeLayer(count), provider: false });
    await service.refresh(ONTOLOGY_ID);
    const writes = statements(neo.writes);
    expect(writes).toHaveLength(transactions);
    expect(all(writes, PROJECTION_CYPHER.upsertConcepts, 'rows')).toHaveLength(count);
    expect(all(writes, PROJECTION_CYPHER.upsertRelationships, 'rows')).toHaveLength(count);
    expect(all(writes, PROJECTION_CYPHER.createPlays, 'rows')).toHaveLength(count);
  });

  it('writes every concept node before any relationship, at most 1,000 rows at a time, and reports real progress', async () => {
    const { service, neo, prisma } = setup({ layer: largeLayer(2500), provider: false });
    const progress: Array<[number, number]> = [];
    await service.refresh(ONTOLOGY_ID, undefined, { onProjectProgress: (done, total) => progress.push([done, total]) });

    const writes = statements(neo.writes);
    const has = (w: Run[], cypher: string) => w.some((r) => r.cypher === cypher);
    const lastConcepts = writes.map((w) => has(w, PROJECTION_CYPHER.createConcepts)).lastIndexOf(true);
    const firstRelationships = writes.findIndex((w) => has(w, PROJECTION_CYPHER.createRelationships));
    expect(lastConcepts).toBeLessThan(firstRelationships);
    for (const run of writes.flat()) for (const v of Object.values(run.params)) if (Array.isArray(v)) expect(v.length).toBeLessThanOrEqual(1000);
    // A repeated batch writes no edge twice: old edges go in the same transaction, before the new ones
    for (const w of writes.filter((x) => has(x, PROJECTION_CYPHER.createPlays))) {
      const order = w.map((r) => r.cypher);
      expect(order.indexOf(PROJECTION_CYPHER.removePlays)).toBeLessThan(order.indexOf(PROJECTION_CYPHER.createPlays));
      expect(order.indexOf(PROJECTION_CYPHER.removeOutgoingEdges)).toBeLessThan(order.indexOf(PROJECTION_CYPHER.createExtends));
    }
    expect(progress).toEqual([[0, 2500], [1000, 2500], [2000, 2500], [2500, 2500]]);
    expect(staleFlags(prisma)).toEqual([true, false]);
  });

  it('writes the same rows as one transaction would', async () => {
    const concepts = largeLayer(1200);
    const parts: Array<[string, string]> = [
      [PROJECTION_CYPHER.upsertConcepts, 'rows'],
      [PROJECTION_CYPHER.upsertRelationships, 'rows'],
      [PROJECTION_CYPHER.createPlays, 'rows'],
    ];
    const large = setup({ layer: concepts });
    await large.service.refresh(ONTOLOGY_ID);
    const single = setup({ layer: concepts });
    const service = single.service as any;
    service.writeInBatches = (id: string, a: any) =>
      single.neo.neoGraph.writeTransaction((tx: any) => service.write(tx, id, { ...a, full: true, removed: [], keep: a.project }));
    await single.service.refresh(ONTOLOGY_ID);
    for (const [cypher, param] of parts) {
      expect(all(large.neo.writes, cypher, param)).toEqual(all(single.neo.writes, cypher, param));
    }
  });

  it('removes by key and name what the layer no longer has, also when only the removals are many', async () => {
    const neo = fakeNeo();
    for (let i = 0; i < 1500; i++) {
      neo.hashes.set(`c:Old${i}`, 'x');
      neo.hashes.set(`r:Old${i}.label`, 'x');
    }
    neo.hashes.set('c:Concept0', 'x');
    const { service } = setup({ layer: largeLayer(2), neo, provider: false });
    await service.refresh(ONTOLOGY_ID);
    const writes = statements(neo.writes);
    expect(all(writes, PROJECTION_CYPHER.removeRelationshipsByKey, 'keys')).toHaveLength(1500);
    const names = all(writes, PROJECTION_CYPHER.removeConceptsByName, 'names');
    expect(names).toHaveLength(1500);
    expect(names).not.toContain('Concept0');
    expect(writes.flat().some((r) => r.cypher === PROJECTION_CYPHER.removeConcepts)).toBe(false);
  });

  it('a batch that fails leaves the projection stale and stops the refresh', async () => {
    const { service, neo, prisma, generateEmbeddings } = setup({ layer: largeLayer(2500) });
    const commit = neo.neoGraph.writeTransaction.getMockImplementation()!;
    let seen = 0;
    neo.neoGraph.writeTransaction.mockImplementation(async (work: any) => {
      seen += 1;
      if (seen === 5) throw new Error('neo4j down');
      return commit(work);
    });
    await expect(service.refresh(ONTOLOGY_ID)).rejects.toThrow('neo4j down');
    expect(seen).toBe(5);
    expect(staleFlags(prisma)).toEqual([true]);
    expect(generateEmbeddings).not.toHaveBeenCalled();
  });
});

describe('a refresh whose ontology is deleted meanwhile (#747)', () => {
  const REMOVALS: string[] = [PROJECTION_CYPHER.removeSomeRelationships, PROJECTION_CYPHER.removeSomeConcepts];
  const isRemoval = (runs: Run[]) => runs.every((r) => REMOVALS.includes(r.cypher));
  const wrote = (runs: Run[]) => runs.some((r) => r.cypher === PROJECTION_CYPHER.createConcepts);
  const removals = (writes: Run[][]) => writes.filter(isRemoval).map((w) => [w[0].cypher, w[0].params.ontologyId]);
  const BOTH = REMOVALS.map((cypher) => [cypher, ONTOLOGY_ID]);

  /** Calls `then` once the write that creates concepts has committed for the `nth` time. */
  function afterWrite(neo: ReturnType<typeof fakeNeo>, then: () => void, nth = 1) {
    const commit = neo.neoGraph.writeTransaction.getMockImplementation()!;
    let seen = 0;
    neo.neoGraph.writeTransaction.mockImplementation(async (work: any) => {
      const result = await commit(work);
      if (wrote(neo.writes.at(-1)!) && ++seen === nth) then();
      return result;
    });
  }

  let warnings: jest.SpyInstance;
  beforeEach(() => (warnings = jest.spyOn(Logger.prototype, 'warn').mockImplementation()));
  afterEach(() => warnings.mockRestore());

  it.each([
    ['is being deleted', { status: 'deleting' }],
    ['is gone', null],
  ])('removes what it wrote and ends as gone when the ontology %s, without embedding anything', async (_how, row) => {
    const { service, neo, prisma, generateEmbeddings } = setup({ layer: layerOf('people') });
    afterWrite(neo, () => prisma.ontology.findUnique.mockResolvedValue(row as any));
    // Would never end if the removal waited in the queue behind this refresh
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(removals(neo.writes)).toEqual(BOTH);
    expect(isRemoval(neo.writes.at(-1)!)).toBe(true);
    expect(generateEmbeddings).not.toHaveBeenCalled();
    expect(service.isRefreshing(ONTOLOGY_ID)).toBe(false);
  });

  it('looks again after the embedding step', async () => {
    const { service, neo, prisma, generateEmbeddings } = setup({ layer: layerOf('people') });
    generateEmbeddings.mockImplementation(async (texts: string[]) => {
      prisma.ontology.findUnique.mockResolvedValue(null as any);
      return texts.map(() => [0.1, 0.2, 0.3]);
    });
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(embeddingWrites(neo.writes)).not.toHaveLength(0);
    expect(removals(neo.writes)).toEqual(BOTH);
  });

  it('removes the batches that were written before the deletion was seen', async () => {
    const { service, neo, prisma } = setup({ layer: largeLayer(2500), provider: false });
    afterWrite(neo, () => prisma.ontology.findUnique.mockResolvedValue({ status: 'deleting' }), 2);
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(neo.writes.filter(wrote)).toHaveLength(2);
    expect(removals(neo.writes)).toEqual(BOTH);
  });

  it('removes them too when the refresh fails, and a write whose outcome is unknown counts', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people') });
    afterWrite(neo, () => {
      prisma.ontology.findUnique.mockResolvedValue(null as any);
      throw new Error('connection lost');
    });
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(removals(neo.writes)).toEqual(BOTH);
  });

  it('ends as gone and writes nothing when the deletion began before the first write', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people') });
    prisma.ontology.findUnique.mockResolvedValueOnce({ status: 'ready' }).mockResolvedValue({ status: 'deleting' });
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(neo.writes.some(wrote)).toBe(false);
    expect(removals(neo.writes)).toEqual([]);
  });

  it('keeps the outcome of the refresh when PostgreSQL cannot be read, and warns with the id only', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people'), provider: false });
    const ready = { status: 'ready' };
    const down = () => Promise.reject(new Error('secret host is down'));
    // Before the refresh, before the write, after the write; the last check fails
    prisma.ontology.findUnique.mockResolvedValueOnce(ready).mockResolvedValueOnce(ready).mockResolvedValueOnce(ready).mockImplementation(down);
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toMatchObject({ full: true });
    expect(removals(neo.writes)).toEqual([]);
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings.mock.calls[0][0]).toContain(ONTOLOGY_ID);
    expect(warnings.mock.calls[0][0]).not.toContain('secret');
  });

  it('ends as gone with a warning when the nodes cannot be removed', async () => {
    const { service, neo, prisma } = setup({ layer: layerOf('people'), provider: false });
    afterWrite(neo, () => {
      prisma.ontology.findUnique.mockResolvedValue(null as any);
      neo.neoGraph.writeTransaction.mockRejectedValue(new Error('secret host is down'));
    });
    await expect(service.refresh(ONTOLOGY_ID)).resolves.toBeNull();
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings.mock.calls[0][0]).not.toContain('secret');
  });

  it('the statements that store vectors match nodes and create none', () => {
    for (const cypher of EMBEDDING_STATEMENTS) expect(cypher).not.toMatch(/\b(CREATE|MERGE)\b/);
  });
});

describe('Cypher of the business projection never writes the physical graph', () => {
  const files = ['business-projection.service.ts', 'business-projection-plan.ts', 'mapping-status.ts'];
  const WRITE = /\b(CREATE|MERGE|SET|DELETE|REMOVE|DETACH)\b/;
  const PHYSICAL = /:\s*(Dataset|Field|Metric)\b/;

  it.each(files)('%s: Dataset, Field and Metric appear only in MATCH patterns', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    for (const line of source.split('\n')) {
      if (!PHYSICAL.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      expect(line.trim()).toMatch(/^(OPTIONAL\s+)?MATCH\b/);
      expect(line).not.toMatch(WRITE);
    }
  });

  it('every statement that matches a Dataset node only creates an edge to it', () => {
    const all = [...Object.values(PROJECTION_CYPHER), ...BUSINESS_GRAPH_INDEXES];
    for (const cypher of all) {
      const bound = [...cypher.matchAll(/\((\w+):(?:Dataset|Field|Metric)\b/g)].map((m) => m[1]);
      for (const v of bound) {
        expect(cypher).not.toMatch(new RegExp(`\\b(SET|DELETE|REMOVE)\\s+${v}\\b`));
        expect(cypher).not.toMatch(new RegExp(`\\b${v}\\.\\w+\\s*=`));
        expect(cypher).not.toMatch(new RegExp(`(CREATE|MERGE)\\s*\\(${v}\\s*[:{)]`));
      }
    }
    expect(PROJECTION_CYPHER.createMapsTo).toMatch(/MATCH \(d:Dataset \{ontologyId: \$ontologyId, name: row\.dataset\}\)/);
  });
});

describe('BusinessProjectionService with other servers (SRV.1)', () => {
  it('locks every write transaction with the layer version it read, before the build is asked', async () => {
    const layer = layerOf('people');
    layer.model = { projectionStale: false, version: 7 } as BusinessLayer['model'];
    const { service, fence } = setup({ layer });
    const inWrite = jest.fn().mockResolvedValue(undefined);
    await service.refresh(ONTOLOGY_ID, undefined, { inWrite });
    // The main write and the one batch of vectors
    expect(fence.serialize.mock.calls.map((c) => c.slice(1))).toEqual([
      [ONTOLOGY_ID, 7, false],
      [ONTOLOGY_ID, 7, false],
    ]);
    expect(fence.serialize.mock.invocationCallOrder[0]).toBeLessThan(inWrite.mock.invocationCallOrder[0]);
  });

  it('reads the layer again when another server projected a newer one', async () => {
    const older = layerOf('people');
    older.model = { projectionStale: false, version: 3 } as BusinessLayer['model'];
    const newer = layerOf('people');
    newer.model = { projectionStale: false, version: 4 } as BusinessLayer['model'];
    const { service, fence, loadLayer, neo, prisma } = setup({ layer: older });
    loadLayer.mockResolvedValueOnce(older).mockResolvedValue(newer);
    fence.serialize.mockRejectedValueOnce(new ProjectionSupersededError(4));
    await service.refresh(ONTOLOGY_ID);
    expect(loadLayer).toHaveBeenCalledTimes(2);
    expect(fence.serialize.mock.calls.at(-1)!.slice(2)).toEqual([4, false]);
    // The refused transaction wrote nothing
    expect(neo.writes.flat().filter((r) => r.cypher === PROJECTION_CYPHER.upsertConcepts)).toHaveLength(1);
    expect(prisma.$executeRaw.mock.calls.at(-1)!.slice(1)).toEqual([false, ONTOLOGY_ID]);
  });

  it('writes what PostgreSQL holds when it stays older than the graph (a restored database)', async () => {
    const layer = layerOf('people');
    layer.model = { projectionStale: false, version: 2 } as BusinessLayer['model'];
    const { service, fence, loadLayer } = setup({ layer });
    fence.serialize.mockImplementation(async (_tx: unknown, _id: string, version: number, force: boolean) => {
      if (version < 9 && !force) throw new ProjectionSupersededError(9);
    });
    await service.refresh(ONTOLOGY_ID);
    expect(loadLayer).toHaveBeenCalledTimes(2);
    expect(fence.serialize.mock.calls.at(-1)!.slice(2)).toEqual([2, true]);
  });

  it('raises the graph version after its writes, also when they fail, and not when it wrote nothing', async () => {
    const ok = setup({ layer: layerOf('people') });
    await ok.service.refresh(ONTOLOGY_ID);
    expect(ok.raiseGraphVersion).toHaveBeenCalledWith(ONTOLOGY_ID);
    const failed = setup({ layer: layerOf('people'), neo: fakeNeo({ failWrite: true }) });
    await expect(failed.service.refresh(ONTOLOGY_ID)).rejects.toThrow('neo4j down');
    expect(failed.raiseGraphVersion).toHaveBeenCalledWith(ONTOLOGY_ID);
    const nothing = setup({ layer: layerOf('people') });
    await nothing.service.refresh(ONTOLOGY_ID, []);
    expect(nothing.raiseGraphVersion).not.toHaveBeenCalled();
  });

  it('leaves the mark set when the layer changed while it was projected', async () => {
    const layer = layerOf('people');
    layer.model = { projectionStale: false, version: 5 } as BusinessLayer['model'];
    const { service, prisma } = setup({ layer });
    prisma.ontologyBusinessModel.findUnique.mockResolvedValue({ version: 6 });
    await service.refresh(ONTOLOGY_ID);
    expect(prisma.$executeRaw.mock.calls.map((c) => c[1])).toEqual([true, false, true]);
  });

  it('removes the lock node with the projection', async () => {
    const { service, fence } = setup({ layer: layerOf('people') });
    await service.removeAll(ONTOLOGY_ID);
    expect(fence.remove).toHaveBeenCalledWith(ONTOLOGY_ID);
  });
});
