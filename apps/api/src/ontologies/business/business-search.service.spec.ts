import { capReached } from '../../../test/helpers/budget-gate';
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { fakeEmbeddingProvider, recordingEmbeddings } from '../../../test/helpers/recording-embeddings';
import { setAiBudgetGate, startAiUsage } from '../../ai-usage/ai-usage-context';
import { fakeFindMany } from '../../../test/helpers/business-concept-reads.fake';
import { buildCandidates, rankBusinessSearch, type NestedConceptRow as ConceptRow } from '../../../test/helpers/whole-layer-search';
import { ANN_CANDIDATES, BusinessSearchService, MIN_VECTOR_SCORE, SEARCH_CYPHER, SEARCH_PAGE_SIZE } from './business-search.service';
import { candidateId } from './business-search-ranking';
import { businessSearchQuerySchema, type BusinessSearchQuery } from './dto/business-search.dto';

const ONTOLOGY_ID = '22222222-2222-2222-2222-222222222222';

// ---------------------------------------------------------------------------
// A tiny "meaning" space for the stub embedding provider: each axis is a
// topic. A text's vector is set explicitly, so a query can match a node by
// meaning without sharing a single word with it.
// ---------------------------------------------------------------------------
const AXES = ['well', 'output', 'money', 'place', 'people'] as const;
function vec(weights: Partial<Record<(typeof AXES)[number], number>>): number[] {
  return AXES.map((a) => weights[a] ?? 0.01);
}

interface GraphNode {
  key: string;
  /** Concept nodes: default entity. */
  type?: 'entity' | 'value';
  embedding?: number[];
  /** Defaults to the ontology under test; another id makes it noise in the shared index. */
  ontologyId?: string;
}

interface FakeGraph {
  concepts: GraphNode[];
  relationships: GraphNode[];
  metricNodes: Array<GraphNode & { description: string | null; synonyms: string[]; concepts: string[] }>;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * A fake Neo4j that answers the search Cypher like the real one: cosine
 * normalised to [0, 1]. The "index" query ranks every node of the label
 * (all ontologies, like the shared index) and keeps the best `candidates`.
 */
function fakeNeo(graph: FakeGraph, options: { fail?: boolean; indexMissing?: boolean } = {}) {
  const runs: string[] = [];
  // Cached per (node list, query vector): the scale test measures the service, not this fake.
  const cache = new WeakMap<GraphNode[], WeakMap<number[], Array<{ key: string; ontologyId: string; type: string; score: number }>>>();
  const scored = (nodes: GraphNode[], params: any) => {
    const byVector = cache.get(nodes) ?? new WeakMap();
    cache.set(nodes, byVector);
    const hit = byVector.get(params.embedding);
    if (hit) return hit;
    const out = score(nodes, params);
    byVector.set(params.embedding, out);
    return out;
  };
  const score = (nodes: GraphNode[], params: any) =>
    nodes
      .filter((n) => n.embedding && n.embedding.length === params.embedding.length)
      .map((n) => ({ key: n.key, ontologyId: n.ontologyId ?? ONTOLOGY_ID, type: n.type ?? 'entity', score: (1 + cosine(n.embedding!, params.embedding)) / 2 }))
      .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
  const exactRows = (nodes: GraphNode[], params: any) =>
    scored(nodes, params)
      .filter((r) => r.ontologyId === params.ontologyId && r.score >= params.minScore && (!params.conceptKind || r.type === params.conceptKind))
      .slice(0, params.topK.toNumber())
      .map((r) => ({ get: (k: string) => (r as any)[k] }));
  const indexedRows = (nodes: GraphNode[], params: any) => {
    if (options.indexMissing) throw new Error('There is no such vector schema index');
    const top = scored(nodes, params).slice(0, params.candidates.toNumber());
    const hits = top
      .filter((r) => r.ontologyId === params.ontologyId && r.score >= params.minScore && (!params.conceptKind || r.type === params.conceptKind))
      .slice(0, params.topK.toNumber())
      .map((r) => ({ key: r.key, score: r.score }));
    const row: Record<string, unknown> = { raw: top.length, lowest: top.length ? top[top.length - 1].score : null, hits };
    return [{ get: (k: string) => row[k] }];
  };
  const tx = {
    run: jest.fn(async (cypher: string, params: any) => {
      runs.push(cypher);
      if (options.fail) throw new Error('neo4j down');
      if (cypher === SEARCH_CYPHER.conceptsIndexed) return { records: indexedRows(graph.concepts, params) };
      if (cypher === SEARCH_CYPHER.relationshipsIndexed) return { records: indexedRows(graph.relationships, params) };
      if (cypher === SEARCH_CYPHER.conceptsExact) return { records: exactRows(graph.concepts, params) };
      if (cypher === SEARCH_CYPHER.relationshipsExact) return { records: exactRows(graph.relationships, params) };
      if (cypher === SEARCH_CYPHER.metricVectors) return { records: exactRows(graph.metricNodes, params) };
      if (cypher === SEARCH_CYPHER.metrics) {
        return {
          records: graph.metricNodes.map((m) => ({
            get: (k: string) => (k === 'name' ? m.key : (m as any)[k]),
          })),
        };
      }
      throw new Error(`unexpected cypher ${cypher}`);
    }),
  };
  return {
    runs,
    neoGraph: { readTransaction: jest.fn(async (work: (t: any) => Promise<unknown>) => work(tx)) },
  };
}

function concept(partial: Partial<ConceptRow> & { name: string }): ConceptRow {
  return {
    type: 'entity',
    displayName: null,
    domain: null,
    description: null,
    synonyms: [],
    requires: [],
    relationships: [],
    ...partial,
  };
}

/** A small upstream-oil ontology. */
const CONCEPTS: ConceptRow[] = [
  concept({
    name: 'Well',
    displayName: 'Well',
    domain: 'Operations',
    description: 'A drilled hole that reaches a reservoir.',
    synonyms: ['borehole'],
    requires: ['Well.depth > 0'],
    relationships: [
      { name: 'produces', description: null, verbalizes: ['{Well} produces {Product}'], requires: [], annotations: null },
      { name: 'has_depth', description: 'Measured depth', verbalizes: ['{Well} has depth {Decimal}'], requires: [], annotations: null },
    ],
  }),
  concept({ name: 'Product', displayName: 'Product', domain: 'Operations', synonyms: ['hydrocarbon'] }),
  concept({ name: 'ProductionVolume', displayName: 'Production volume', domain: 'Operations', description: 'Barrels per day.' }),
  concept({ name: 'Lease', displayName: 'Lease', domain: 'Land', synonyms: ['tract'] }),
  concept({ name: 'Invoice', displayName: 'Invoice', domain: 'Finance' }),
];

const GRAPH: FakeGraph = {
  concepts: [
    { key: 'Well', embedding: vec({ well: 1 }) },
    { key: 'Product', embedding: vec({ output: 0.6, well: 0.2 }) },
    { key: 'ProductionVolume', embedding: vec({ output: 1 }) },
    { key: 'Lease', embedding: vec({ place: 1 }) },
    { key: 'Invoice', embedding: vec({ money: 1 }) },
  ],
  relationships: [
    { key: 'Well.produces', embedding: vec({ well: 0.6, output: 0.6 }) },
    { key: 'Well.has_depth', embedding: vec({ well: 0.8 }) },
  ],
  metricNodes: [
    { key: 'daily_output', embedding: vec({ output: 0.9, money: 0.1 }), description: 'Oil produced per day', synonyms: ['throughput'], concepts: ['Well'] },
    { key: 'revenue', embedding: vec({ money: 1 }), description: 'Sales', synonyms: [], concepts: [] },
  ],
};

/** The nested fixture rows as the flat tables hold them, with ids in no useful order. */
const TABLES = new WeakMap<ConceptRow[], { concepts: any[]; relationships: any[] }>();
function tablesOf(rows: ConceptRow[]) {
  let tables = TABLES.get(rows);
  if (!tables) {
    const concepts = rows.map(({ relationships: _r, ...c }) => ({ id: randomUUID(), ontologyId: ONTOLOGY_ID, ...c }));
    const relationships = rows.flatMap((c, i) => c.relationships.map((r) => ({ id: randomUUID(), ontologyId: ONTOLOGY_ID, conceptId: concepts[i].id, ...r })));
    tables = { concepts, relationships };
    TABLES.set(rows, tables);
  }
  return tables;
}

/** Stub embeddings for the queries of the tests. */
const QUERY_VECTORS: Record<string, number[]> = {
  'how much comes out of the ground': vec({ output: 1 }),
  borehole: vec({ well: 1 }),
  'which well produces product': vec({ well: 0.6, output: 0.6 }),
};

function setup(opts: {
  provider?: 'on' | 'off' | 'fail';
  neoFail?: boolean;
  indexMissing?: boolean;
  concepts?: ConceptRow[];
  graph?: FakeGraph;
  modelRequires?: string[];
  stale?: boolean;
  ontologyExists?: boolean;
  embed?: (text: string) => number[];
} = {}) {
  const neo = fakeNeo(opts.graph ?? GRAPH, { fail: opts.neoFail, indexMissing: opts.indexMissing });
  const prisma = {
    // The owners of value types (#851); the SQL itself runs in business-reads.pg.integration.spec.ts
    $queryRaw: jest.fn(async (_sql: TemplateStringsArray, _ontologyId: string, names: string[]) =>
      (opts.concepts ?? CONCEPTS)
        .filter((c) => c.type === 'entity')
        .flatMap((c) => c.relationships.flatMap((r: any) => (r.roles ?? []).map((x: any) => ({ owner: c.name, valueType: x.concept }))))
        .filter((r) => names.includes(r.valueType)),
    ),
    ontology: { findUnique: jest.fn().mockResolvedValue(opts.ontologyExists === false ? null : { id: ONTOLOGY_ID }) },
    ontologyBusinessModel: {
      findUnique: jest.fn().mockResolvedValue({ requires: opts.modelRequires ?? [], projectionStale: opts.stale ?? false }),
    },
    ontologyConcept: { findMany: jest.fn(fakeFindMany(() => tablesOf(opts.concepts ?? CONCEPTS).concepts)) },
    ontologyConceptRelationship: { findMany: jest.fn(fakeFindMany(() => tablesOf(opts.concepts ?? CONCEPTS).relationships)) },
  };
  const generateEmbedding = jest.fn(async (text: string) => {
    if (opts.provider === 'fail') throw new Error(`Provider rejected input "${text}"`);
    if (opts.embed) return opts.embed(text);
    return QUERY_VECTORS[text] ?? vec({ people: 1 });
  });
  const embeddingService = {
    getEnabledProviders: jest.fn(() => (opts.provider === 'off' ? [] : [{ name: 'stub', enabled: true, dimensions: 5, isDefault: true }])),
    getProvider: jest.fn((): any => ({ generateEmbedding })),
  };
  const projection = { retryIfStale: jest.fn().mockResolvedValue(false) };
  const service = new BusinessSearchService(prisma as any, neo.neoGraph as any, embeddingService as any, projection as any);
  return { service, prisma, neo, generateEmbedding, embeddingService, projection };
}

const query = (q: string, extra: Record<string, unknown> = {}): BusinessSearchQuery =>
  businessSearchQuerySchema.parse({ q, ...extra });

describe('BusinessSearchService (BO.8)', () => {
  let logSpies: jest.SpyInstance[];
  beforeEach(() => {
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((m) =>
      jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
    );
  });
  afterEach(() => logSpies.forEach((s) => s.mockRestore()));

  describe('usage of the embedding call (#990)', () => {
    const recorded = () => {
      const t = setup();
      const { embeddings, rows } = recordingEmbeddings(fakeEmbeddingProvider(() => vec({ people: 1 })));
      t.embeddingService.getProvider.mockImplementation(() => embeddings.getProvider());
      return { ...t, rows };
    };

    it("a person's search is theirs, whatever the request ran as", async () => {
      const { service, rows } = recorded();
      const res = await startAiUsage({ userId: 'user-1', feature: 'ontology_build' }, () => service.searchFor('user-1', ONTOLOGY_ID, query('staff')));
      expect(res.mode).toBe('hybrid');
      expect(rows).toEqual([
        expect.objectContaining({ kind: 'embedding', userId: 'user-1', feature: 'business_search', sourceType: 'ontology', sourceId: ONTOLOGY_ID, countsTowardCap: true }),
      ]);
    });

    it('in a Deep research answer both ways to embed keep the answer', async () => {
      const { service, rows } = recorded();
      const answer = { userId: 'user-1', feature: 'deep_research' as const, sourceType: 'data_chat_message', sourceId: 'message-1' };
      await startAiUsage(answer, async () => {
        await service.search(ONTOLOGY_ID, query('staff'), await service.embedQuery(ONTOLOGY_ID, 'staff'));
        await service.search(ONTOLOGY_ID, query('staff'));
      });
      expect(rows).toEqual([expect.objectContaining(answer), expect.objectContaining(answer)]);
    });

    it('at the daily cap it answers from words, with no call, and is not refused (#991)', async () => {
      const gate = capReached();
      const { service, rows, embeddingService } = recorded();
      const res = await service.searchFor('user-1', ONTOLOGY_ID, query('staff'));
      setAiBudgetGate(null);
      expect(res.mode).toBe('lexical');
      expect(gate).toHaveBeenCalledTimes(1);
      expect(embeddingService.getProvider).not.toHaveBeenCalled();
      expect(rows).toEqual([]);
    });

    it('is a business search of nobody without a context', async () => {
      const { service, rows } = recorded();
      await service.search(ONTOLOGY_ID, query('staff'));
      expect(rows).toEqual([expect.objectContaining({ userId: null, feature: 'business_search', countsTowardCap: false })]);
    });
  });

  it('ranks the intended concept first for a query that matches only by meaning', async () => {
    const { service, generateEmbedding } = setup();
    const res = await service.search(ONTOLOGY_ID, query('how much comes out of the ground'));
    expect(res.mode).toBe('hybrid');
    expect(generateEmbedding).toHaveBeenCalledTimes(1);
    expect(res.results[0]).toMatchObject({ type: 'concept', key: 'ProductionVolume', matchedBy: 'meaning', concept: 'ProductionVolume' });
    expect(res.results.every((r) => r.matchedBy === 'meaning')).toBe(true);
    expect(res.results[0].score).toBeGreaterThan(0);
    expect(res.results[0].score).toBeLessThanOrEqual(1);
    expect(typeof res.tookMs).toBe('number');
  });

  it('searches concepts and relationships through the vector indexes, metrics exactly', async () => {
    const { service, neo } = setup();
    await service.search(ONTOLOGY_ID, query('how much comes out of the ground'));
    expect(neo.runs).toEqual(
      expect.arrayContaining([SEARCH_CYPHER.conceptsIndexed, SEARCH_CYPHER.relationshipsIndexed, SEARCH_CYPHER.metricVectors, SEARCH_CYPHER.metrics]),
    );
    expect(neo.runs).not.toContain(SEARCH_CYPHER.conceptsExact);
    expect(SEARCH_CYPHER.conceptsIndexed).toContain("'concept_embedding'");
    expect(SEARCH_CYPHER.relationshipsIndexed).toContain("'concept_relationship_embedding'");
  });

  it('falls back to an exact scan when other ontologies crowd the shared index', async () => {
    const noise: GraphNode[] = Array.from({ length: ANN_CANDIDATES + 10 }, (_, i) => ({
      key: `Other${i}`,
      ontologyId: 'another-ontology',
      embedding: vec({ output: 1, money: 0.02 }),
    }));
    const graph = { ...GRAPH, concepts: [...noise, ...GRAPH.concepts] };
    const { service, neo } = setup({ graph });
    const res = await service.search(ONTOLOGY_ID, query('how much comes out of the ground'));
    expect(neo.runs).toContain(SEARCH_CYPHER.conceptsExact);
    expect(res.results[0]).toMatchObject({ key: 'ProductionVolume', matchedBy: 'meaning' });
    expect(res.results.some((r) => r.key.startsWith('Other'))).toBe(false);
  });

  it('falls back to an exact scan when the vector index is missing', async () => {
    const { service, neo } = setup({ indexMissing: true });
    const res = await service.search(ONTOLOGY_ID, query('how much comes out of the ground'));
    expect(neo.runs).toContain(SEARCH_CYPHER.conceptsExact);
    expect(res.mode).toBe('hybrid');
    expect(res.results[0]).toMatchObject({ key: 'ProductionVolume', matchedBy: 'meaning' });
  });

  it('marks a synonym hit with matchedBy synonym', async () => {
    const { service } = setup();
    const res = await service.search(ONTOLOGY_ID, query('borehole'));
    expect(res.results[0]).toMatchObject({ type: 'concept', key: 'Well', matchedBy: 'synonym', title: 'Well', subtitle: 'Entity · Operations' });
  });

  it('marks a relationship sentence hit with matchedBy sentence and returns the concept to centre on', async () => {
    const { service } = setup();
    const res = await service.search(ONTOLOGY_ID, query('which well produces product'));
    expect(res.results[0]).toMatchObject({
      type: 'relationship',
      key: 'Well.produces',
      matchedBy: 'sentence',
      title: 'Well produces Product',
      concept: 'Well',
    });
  });

  it('answers from lexical matching with mode lexical when no embedding provider is configured', async () => {
    const { service, generateEmbedding, neo } = setup({ provider: 'off' });
    const res = await service.search(ONTOLOGY_ID, query('lease', { types: 'concept,relationship' }));
    expect(res.mode).toBe('lexical');
    expect(generateEmbedding).not.toHaveBeenCalled();
    expect(neo.neoGraph.readTransaction).not.toHaveBeenCalled();
    expect(res.results[0]).toMatchObject({ type: 'concept', key: 'Lease', matchedBy: 'name' });
    expect(res.results.some((r) => r.matchedBy === 'meaning')).toBe(false);
  });

  it('degrades to lexical when the embedding call fails', async () => {
    const { service } = setup({ provider: 'fail' });
    const res = await service.search(ONTOLOGY_ID, query('well'));
    expect(res.mode).toBe('lexical');
    expect(res.results[0]).toMatchObject({ key: 'Well', matchedBy: 'name' });
  });

  it('degrades to lexical when the graph read fails', async () => {
    const { service } = setup({ neoFail: true });
    const res = await service.search(ONTOLOGY_ID, query('borehole'));
    expect(res.mode).toBe('lexical');
    expect(res.results[0]).toMatchObject({ key: 'Well', matchedBy: 'synonym' });
    expect(res.results.some((r) => r.type === 'kpi')).toBe(false);
  });

  it('returns KPIs from Metric nodes with the concept that maps to their dataset', async () => {
    const { service } = setup();
    const res = await service.search(ONTOLOGY_ID, query('throughput', { types: 'kpi' }));
    expect(res.results[0]).toMatchObject({ type: 'kpi', key: 'daily_output', matchedBy: 'synonym', concept: 'Well', subtitle: 'KPI' });
    expect(res.results.every((r) => r.type === 'kpi')).toBe(true);
  });

  it('returns rules matched lexically, with their owner', async () => {
    const { service, generateEmbedding } = setup({ modelRequires: ['Lease.area > 0'] });
    const res = await service.search(ONTOLOGY_ID, query('depth', { types: 'rule' }));
    // Rules are matched by text only: no embedding call.
    expect(generateEmbedding).not.toHaveBeenCalled();
    expect(res.mode).toBe('lexical');
    expect(res.results).toEqual([
      expect.objectContaining({ type: 'rule', key: 'Well#1', title: 'Well.depth > 0', matchedBy: 'sentence', concept: 'Well', subtitle: 'Rule of Well' }),
    ]);
    const model = await service.search(ONTOLOGY_ID, query('lease area', { types: 'rule' }));
    expect(model.results[0]).toMatchObject({ key: '#1', concept: null, subtitle: 'Ontology rule' });
  });

  it('keeps to the requested types and the limit', async () => {
    const { service } = setup();
    const res = await service.search(ONTOLOGY_ID, query('well', { types: 'relationship', limit: '1' }));
    expect(res.results).toHaveLength(1);
    expect(res.results[0].type).toBe('relationship');
  });

  describe('entity concepts and value types (#851)', () => {
    // One entity with a crowd of value types nearer to the query than it is
    const values = Array.from({ length: 30 }, (_, i) => `NetbackPart${i}`);
    const has = (v: string) => ({ name: `has_${v}`, description: null, verbalizes: [], requires: [], annotations: null, roles: [{ concept: v }] });
    const rows = [
      concept({ name: 'Production', relationships: values.slice(0, 29).map(has) }),
      concept({ name: 'Sale', relationships: [has(values[0])] }),
      ...values.map((name) => concept({ name, type: 'value' })),
    ];
    const graph: FakeGraph = {
      concepts: [{ key: 'Production', embedding: vec({ output: 1, place: 0.5 }) }, ...values.map((key) => ({ key, type: 'value' as const, embedding: vec({ output: 1 }) }))],
      relationships: [],
      metricNodes: [],
    };
    const text = 'how much comes out of the ground';
    const find = async (extra: Record<string, unknown>, opts: object = {}, q = text) => {
      const s = setup({ concepts: rows, graph, ...opts });
      return { ...s, res: await s.service.search(ONTOLOGY_ID, query(q, { types: 'concept', limit: '5', ...extra })) };
    };

    it('conceptKind filters inside the graph query, so the other kind cannot crowd it out', async () => {
      const both = await find({});
      expect(both.res.results.every((r) => r.conceptKind === 'value')).toBe(true);
      for (const opts of [{}, { indexMissing: true }]) {
        const { res, prisma } = await find({ conceptKind: 'entity' }, opts);
        expect(res.results.map((r) => [r.key, r.conceptKind, r.matchedBy])).toEqual([['Production', 'entity', 'meaning']]);
        expect(res.results[0]).not.toHaveProperty('ownerConcept');
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
      }
      for (const cypher of [SEARCH_CYPHER.conceptsIndexed, SEARCH_CYPHER.conceptsExact]) expect(cypher).toContain('$conceptKind IS NULL OR');
      expect(SEARCH_CYPHER.relationshipsIndexed + SEARCH_CYPHER.relationshipsExact + SEARCH_CYPHER.metricVectors).not.toContain('$conceptKind');
    });

    it('conceptKind filters matches by words too', async () => {
      const { res } = await find({ conceptKind: 'entity' }, { provider: 'off' }, 'production netback part');
      expect(res.results.map((r) => r.key)).toEqual(['Production']);
    });

    it('a value type carries its owner entity: the first in layer order, null when no entity uses it', async () => {
      const { res } = await find({ conceptKind: 'value', limit: '50' });
      const owners = new Map(res.results.map((r) => [r.key, r.ownerConcept]));
      expect(owners.size).toBe(30);
      expect(owners.get('NetbackPart0')).toBe('Production');
      expect(owners.get('NetbackPart29')).toBeNull();
    });

    it('two searches share one embedding call', async () => {
      const { service, generateEmbedding } = setup({ concepts: rows, graph });
      const embedding = await service.embedQuery(ONTOLOGY_ID, text);
      const entity = await service.search(ONTOLOGY_ID, query(text, { conceptKind: 'entity' }), embedding);
      const value = await service.search(ONTOLOGY_ID, query(text, { conceptKind: 'value' }), embedding);
      expect(generateEmbedding).toHaveBeenCalledTimes(1);
      expect([entity.mode, value.mode]).toEqual(['hybrid', 'hybrid']);
    });

    it('accepts only entity or value', () => {
      expect(businessSearchQuerySchema.parse({ q: 'well', conceptKind: 'value' }).conceptKind).toBe('value');
      expect(businessSearchQuerySchema.safeParse({ q: 'well', conceptKind: 'dataset' }).success).toBe(false);
    });
  });

  it('retries a stale projection before reading the graph', async () => {
    const { service, projection } = setup({ stale: true });
    await service.search(ONTOLOGY_ID, query('well'));
    expect(projection.retryIfStale).toHaveBeenCalledWith(ONTOLOGY_ID, true);
  });

  it('answers 404 for an unknown ontology', async () => {
    const { service } = setup({ ontologyExists: false });
    await expect(service.search(ONTOLOGY_ID, query('well'))).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rate limits per user', async () => {
    expect.assertions(3);
    const { service } = setup();
    for (let i = 0; i < 60; i++) await service.checkRateLimit('user-a');
    await expect(service.checkRateLimit('user-a')).rejects.toThrow(HttpException);
    try {
      await service.checkRateLimit('user-a');
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(429);
    }
    await expect(service.checkRateLimit('user-b')).resolves.toBeUndefined();
  });

  it('never writes the query text to a log (every path)', async () => {
    const secret = 'zebracorn produces moonshine';
    const captured: string[] = [];
    logSpies.forEach((s) => s.mockImplementation((...args: unknown[]) => captured.push(args.map(String).join(' '))));
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    }) as any);
    const stderr = jest.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    }) as any);
    try {
      for (const opts of [{}, { provider: 'off' as const }, { provider: 'fail' as const }, { neoFail: true }, { stale: true }]) {
        const { service } = setup(opts);
        await service.search(ONTOLOGY_ID, query(secret));
      }
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
    expect(captured.length).toBeGreaterThan(0);
    const all = captured.join('\n');
    expect(all).not.toContain(secret);
    expect(all).not.toContain('zebracorn');
    expect(all).not.toContain('moonshine');
    expect(all).toContain(`qLength=${secret.length}`);
  });
});

describe('business search query (BO.8)', () => {
  it('defaults types to every type and limit to 20', () => {
    expect(businessSearchQuerySchema.parse({ q: 'well' })).toEqual({ q: 'well', types: ['concept', 'relationship', 'kpi', 'rule'], limit: 20 });
  });

  it('accepts q of 2 to 200 characters only', () => {
    expect(businessSearchQuerySchema.safeParse({ q: 'w' }).success).toBe(false);
    expect(businessSearchQuerySchema.safeParse({ q: ' w ' }).success).toBe(false);
    expect(businessSearchQuerySchema.safeParse({ q: 'we' }).success).toBe(true);
    expect(businessSearchQuerySchema.safeParse({ q: 'x'.repeat(200) }).success).toBe(true);
    expect(businessSearchQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
    expect(businessSearchQuerySchema.safeParse({}).success).toBe(false);
  });

  it('caps limit at 50', () => {
    expect(businessSearchQuerySchema.safeParse({ q: 'well', limit: '50' }).success).toBe(true);
    expect(businessSearchQuerySchema.safeParse({ q: 'well', limit: '51' }).success).toBe(false);
    expect(businessSearchQuerySchema.safeParse({ q: 'well', limit: '0' }).success).toBe(false);
  });

  it('accepts only known types', () => {
    expect(businessSearchQuerySchema.parse({ q: 'well', types: 'kpi, rule' }).types).toEqual(['kpi', 'rule']);
    expect(businessSearchQuerySchema.safeParse({ q: 'well', types: 'concept,dataset' }).success).toBe(false);
    expect(businessSearchQuerySchema.safeParse({ q: 'well', types: ',' }).success).toBe(false);
  });

  it('does not echo the query text in a validation error', () => {
    const r = businessSearchQuerySchema.safeParse({ q: 'q'.repeat(150) + 'zebracorn'.repeat(10) });
    expect(r.success).toBe(false);
    expect(JSON.stringify((r as any).error.issues)).not.toContain('zebracorn');
  });
});

// ---------------------------------------------------------------------------
// Scale (epic 4.9): 3,000 concepts and 3,000 relationships, 1,536-number
// embeddings, provider stubbed. Generated here (BO.7 adds a shared fixture in
// test/fixtures/large-business-ontology.ts in parallel). The graph is faked in
// process, so this measures the service: candidate building, lexical
// scoring, cosine over every node and fusion; not Neo4j's own latency.
// ---------------------------------------------------------------------------
describe('business search at scale (BO.8, epic 4.9)', () => {
  const DIM = 1536;
  const N = 3000;
  let seed = 42;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const randomVector = () => Array.from({ length: DIM }, () => rand() - 0.5);

  const WORDS = ['well', 'pipe', 'tank', 'pump', 'crew', 'site', 'lease', 'meter', 'valve', 'rig', 'batch', 'order', 'asset', 'zone'];
  const concepts: ConceptRow[] = [];
  const graph: FakeGraph = { concepts: [], relationships: [], metricNodes: [] };
  for (let i = 0; i < N; i++) {
    const w = WORDS[i % WORDS.length];
    const name = `${w[0].toUpperCase()}${w.slice(1)}${i}`;
    concepts.push(
      concept({
        name,
        displayName: `${w} ${i}`,
        domain: `Domain ${i % 12}`,
        description: `Generated concept ${i} about the ${w}.`,
        synonyms: [`${w} item ${i}`],
        requires: i % 10 === 0 ? [`${name}.size > 0`] : [],
        relationships: [
          {
            name: `links_${i}`,
            description: null,
            verbalizes: [`{${name}} is linked to {${concepts[0]?.name ?? name}}`],
            requires: [],
            annotations: null,
          },
        ],
      }),
    );
    graph.concepts.push({ key: name, embedding: randomVector() });
    graph.relationships.push({ key: `${name}.links_${i}`, embedding: randomVector() });
  }
  for (let i = 0; i < 200; i++) {
    graph.metricNodes.push({ key: `metric_${i}`, embedding: randomVector(), description: `Metric ${i}`, synonyms: [], concepts: [] });
  }
  const target = 'Valve1506';
  const targetVector = graph.concepts.find((c) => c.key === target)!.embedding!;

  it('answers a hybrid search within 500 ms and finds the target by meaning', async () => {
    const queryVector = targetVector.map((x) => x + 0.0001);
    const { service } = setup({ concepts, graph, embed: () => queryVector });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // Warm up (JIT), then measure.
    await service.search(ONTOLOGY_ID, query('flow regulator'));
    const started = performance.now();
    const res = await service.search(ONTOLOGY_ID, query('flow regulator'));
    const elapsed = performance.now() - started;
    expect(res.mode).toBe('hybrid');
    expect(res.results[0]).toMatchObject({ key: target, matchedBy: 'meaning' });
    expect(elapsed).toBeLessThan(500);
    expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(300 * 1024);
  });

  it('answers a lexical search within 500 ms', async () => {
    const { service } = setup({ concepts, graph, provider: 'off' });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await service.search(ONTOLOGY_ID, query('valve 1506'));
    const started = performance.now();
    const res = await service.search(ONTOLOGY_ID, query('valve 1506', { limit: '50' }));
    expect(performance.now() - started).toBeLessThan(500);
    expect(res.mode).toBe('lexical');
    expect(res.results[0]).toMatchObject({ key: target, matchedBy: 'name' });
    expect(res.results).toHaveLength(50);
  });

  it('reads flat pages with only one page of rows in each, and descriptions only where they are searched', async () => {
    const { service, prisma } = setup({ concepts, graph, provider: 'off' });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await service.search(ONTOLOGY_ID, query('valve 1506', { types: 'relationship' }));
    const calls = (table: { findMany: jest.Mock }) => table.findMany.mock.calls.map((c: any[]) => c[0]);
    expect(calls(prisma.ontologyConcept)).toHaveLength(Math.ceil((N + 1) / SEARCH_PAGE_SIZE));
    expect(calls(prisma.ontologyConceptRelationship)).toHaveLength(Math.ceil((N + 1) / SEARCH_PAGE_SIZE));
    for (const args of [...calls(prisma.ontologyConcept), ...calls(prisma.ontologyConceptRelationship)]) {
      expect(args).toMatchObject({ where: { ontologyId: ONTOLOGY_ID }, take: SEARCH_PAGE_SIZE, orderBy: { id: 'asc' } });
      expect(args.include).toBeUndefined();
      for (const v of Object.values(args.select)) expect(v).toBe(true);
    }
    expect(calls(prisma.ontologyConcept)[0].select).toEqual({ id: true, name: true, type: true, displayName: true });
  });

  it('gives the results of the whole-layer ranking, by words and by meaning (#713)', async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const modelRequires = ['Valve1506.size > 0', 'Lease.area > 0'];
    const near = targetVector.map((x, i) => x + graph.relationships[7].embedding![i]);
    const everyType = 'concept,relationship,kpi,rule';
    const small = [everyType, 'concept', 'relationship', 'kpi', 'rule', 'relationship,kpi'];
    const cases: Array<{ rows: ConceptRow[]; nodes: FakeGraph; embed?: (t: string) => number[]; types: string[]; queries: string[]; limits: number[] }> = [
      { rows: CONCEPTS, nodes: GRAPH, types: small, queries: ['how much comes out of the ground', 'which well produces product', 'borehole depth', 'throughput'], limits: [1, 3, 20] },
      // More than one page, with words and meaning pointing at different candidates.
      { rows: concepts, nodes: graph, embed: () => near, types: [everyType], queries: ['valve 1506', 'size of tank'], limits: [1, 20] },
    ];
    for (const { rows, nodes, embed, types, queries, limits } of cases) {
      const metrics = nodes.metricNodes.map((m) => ({ name: m.key, description: m.description, synonyms: m.synonyms, concepts: m.concepts }));
      for (const [t, q, limit, provider] of combinations(types, queries, limits, ['on', 'off'] as const)) {
        const { service, neo } = setup({ concepts: rows, graph: nodes, embed, provider, modelRequires });
        const parsed = query(q, { types: t, limit: String(limit) });
        const res = await service.search(ONTOLOGY_ID, parsed);
        // The vector hits the service was given, read back from the same graph.
        const hits = res.mode === 'lexical' ? [] : await vectorHits(neo, parsed, embed ? embed(q) : (QUERY_VECTORS[q] ?? vec({ people: 1 })));
        expect(res.results).toEqual(rankBusinessSearch(q, buildCandidates(new Set(parsed.types), rows, modelRequires, metrics), hits, limit));
      }
    }
  });

  function combinations<A, B, C, D>(as: A[], bs: B[], cs: C[], ds: readonly D[]): Array<[A, B, C, D]> {
    return as.flatMap((a) => bs.flatMap((b) => cs.flatMap((c) => ds.map((d): [A, B, C, D] => [a, b, c, d]))));
  }

  async function vectorHits(neo: ReturnType<typeof fakeNeo>, parsed: BusinessSearchQuery, embedding: number[]) {
    const params = { ontologyId: ONTOLOGY_ID, embedding, minScore: MIN_VECTOR_SCORE, topK: { toNumber: () => Math.max(parsed.limit * 2, 20) } };
    const cypher = { concept: SEARCH_CYPHER.conceptsExact, relationship: SEARCH_CYPHER.relationshipsExact, kpi: SEARCH_CYPHER.metricVectors };
    const out: Array<{ id: string; score: number }> = [];
    for (const type of ['concept', 'relationship', 'kpi'] as const) {
      if (!parsed.types.includes(type)) continue;
      const records = (await neo.neoGraph.readTransaction((tx) => tx.run(cypher[type], params))) as { records: Array<{ get: (k: string) => any }> };
      out.push(...records.records.map((rec) => ({ id: candidateId(type, rec.get('key')), score: rec.get('score') })));
    }
    return out;
  }
});
