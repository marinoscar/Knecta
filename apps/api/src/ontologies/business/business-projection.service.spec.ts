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
import type { BusinessLayer } from './business-ontology-read.service';
import type { MappingDocument, OntologyDocument } from './business.types';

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
  return { service, prisma, neo, neoVector, generateEmbeddings, loadLayer };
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
    expect(again.generateEmbeddings).toHaveBeenCalledWith([expect.stringContaining('A unit of the company.')]);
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
    await new Promise((r) => setTimeout(r, 10));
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

  it('removeAll deletes the Concept and ConceptRelationship nodes of the ontology', async () => {
    const { service, neo } = setup({ layer: layerOf('people') });
    await service.removeAll(ONTOLOGY_ID);
    expect(neo.writes[0]).toEqual([{ cypher: PROJECTION_CYPHER.removeAll, params: { ontologyId: ONTOLOGY_ID } }]);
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
