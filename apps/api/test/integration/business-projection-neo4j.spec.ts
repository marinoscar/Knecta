/**
 * Live Neo4j timing of the business projection refresh (BO.18, #235).
 * Skipped unless BUSINESS_NEO4J_URL is set (CI has no Neo4j):
 *
 *   docker run -d --name neo4j-bo18 -p 7689:7687 -e NEO4J_AUTH=neo4j/changeme123 neo4j:5
 *   BUSINESS_NEO4J_URL=bolt://localhost:7689 BUSINESS_NEO4J_PASSWORD=changeme123 \
 *     npx jest --config ./test/jest.config.js test/integration/business-projection-neo4j
 *   docker rm -f neo4j-bo18
 *
 * Projects the generated 3,000-concept fixture with the real
 * BusinessProjectionService and a stub embedding provider (fixed vectors, no
 * network: embedding cost is out of scope), and checks the targets of the
 * issue: a full refresh under 3 s, a refresh of one concept under 300 ms.
 *
 * The case that was slow (BO.18): the first projection of a large layer on a
 * Neo4j whose statistics do not know it yet. A warm-up first refreshes the
 * small 31-concept fixture many times in another ontology id, as a running
 * server would have done (on a Neo4j that has just started, the JVM compiles
 * its code and every statement is planned for the first time, which takes
 * seconds that no Cypher change removes; reported, not asserted). The
 * statistics then still describe a small graph when the 3,000 concepts are
 * projected, which is when Neo4j used to choose a scan per UNWIND row.
 *
 * The first one-concept refresh after the large projection is reported but
 * not asserted: Neo4j discards cached plans whose statistics changed, so it
 * re-plans about a dozen statements once. The one-concept target is asserted
 * on the median of the refreshes that follow.
 *
 * After the refreshes the graph is compared with the planned projection (every
 * node property and every edge), so the speed work cannot change the output.
 * The time of every statement is logged. Deletes only its own ontology ids.
 */
import { randomUUID } from 'crypto';
import type { ManagedTransaction } from 'neo4j-driver';
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { BusinessProjectionService, PROJECTION_CYPHER } from '../../src/ontologies/business/business-projection.service';
import { buildBusinessProjection } from '../../src/ontologies/business/business-projection-plan';
import type { OntologyDocument } from '../../src/ontologies/business/business.types';
import type { ConceptMapping } from '../../src/ontologies/business/business.types';
import { buildLargeBusinessOntology } from '../fixtures/large-business-ontology';
import { SMALL_BUSINESS_MAPPINGS, SMALL_BUSINESS_ONTOLOGY } from '../fixtures/small-business-ontology';

const url = process.env.BUSINESS_NEO4J_URL;
const maybe = url ? describe : describe.skip;

const FULL_MAX_MS = 3000;
const ONE_CONCEPT_MAX_MS = 300;
const DIMS = 8;
const WARM_UP_FULL = 5;
const WARM_UP_ONE = 40;

const statementName = new Map<string, string>(Object.entries(PROJECTION_CYPHER).map(([k, v]) => [v, k]));

maybe('business projection refresh against a live Neo4j', () => {
  const WARM = randomUUID();
  const ID = randomUUID();
  const large = buildLargeBusinessOntology();
  const documents = new Map<string, OntologyDocument>([
    [WARM, SMALL_BUSINESS_ONTOLOGY],
    [ID, large.document],
  ]);
  const mappings = new Map<string, ConceptMapping[]>([
    [WARM, SMALL_BUSINESS_MAPPINGS],
    [ID, large.mappings],
  ]);
  let graph: NeoGraphService;
  let projection: BusinessProjectionService;
  const report: string[] = [];
  // Statements of one transaction are pipelined: a statement's own time is
  // from when it was sent, or when the one before it finished, to its result.
  let statements: Array<{ name: string; sent: bigint; done: bigint }> = [];

  const prisma = {
    ontology: { findUnique: async ({ where }: any) => ({ id: where.id }) },
    ontologyBusinessModel: { findUnique: async () => ({ version: 1, projectionStale: false }) },
    $executeRaw: async () => 0,
  };

  /** Wrap a transaction so every statement is timed. */
  function timed(tx: ManagedTransaction): ManagedTransaction {
    return new Proxy(tx, {
      get(target, prop) {
        if (prop !== 'run') return (target as any)[prop];
        return async (cypher: string, params?: any) => {
          const sent = process.hrtime.bigint();
          const result = await target.run(cypher, params);
          statements.push({ name: statementName.get(cypher) ?? cypher.trim().slice(0, 30), sent, done: process.hrtime.bigint() });
          return result;
        };
      },
    });
  }

  async function measure(label: string, call: () => Promise<unknown>): Promise<number> {
    statements = [];
    const started = process.hrtime.bigint();
    await call();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    let previous = 0n;
    const own = [...statements]
      .sort((a, b) => (a.done < b.done ? -1 : 1))
      .map((s) => {
        const from = s.sent > previous ? s.sent : previous;
        previous = s.done;
        return { name: s.name, ms: Number(s.done - from) / 1e6 };
      });
    const inNeo = own.reduce((n, s) => n + s.ms, 0);
    const slowest = [...own].sort((a, b) => b.ms - a.ms).slice(0, 4);
    report.push(
      `${label.padEnd(56)} ${ms.toFixed(0).padStart(6)} ms  (${statements.length} statements, ${inNeo.toFixed(0)} ms in Neo4j; slowest: ${slowest
        .map((s) => `${s.name} ${s.ms.toFixed(0)}`)
        .join(', ')})`,
    );
    return ms;
  }

  const planOf = (id: string) => buildBusinessProjection({ document: documents.get(id)!, mappings: mappings.get(id)!, semanticModel: null });

  /** The projected graph of one ontology must equal the plan: every property, every edge, no duplicates. */
  async function expectGraphMatchesPlan(id: string) {
    const plan = planOf(id);
    const read = (cypher: string) => graph.readTransaction((tx) => tx.run(cypher, { id }));
    const plain = (v: any): any => (v && typeof v.toNumber === 'function' ? v.toNumber() : Array.isArray(v) ? v.map(plain) : v);
    const fromGraph = (record: any) => {
      const { ontologyId: _o, embedding, embeddingHash, ...rest } = record.get('p');
      return { ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, plain(v)])), hasEmbedding: embedding != null && embeddingHash != null };
    };
    // Neo4j stores no null property: drop them from the plan side.
    const fromPlan = <T extends { embeddingText: string }>({ embeddingText, ...rest }: T) => ({
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null)),
      hasEmbedding: embeddingText.trim().length > 0,
    });
    const sorted = (rows: Array<Record<string, any>>) => [...rows].sort((a, b) => String(a.name ?? a.key).localeCompare(String(b.name ?? b.key)));
    const sortedByKey = (rows: Array<Record<string, any>>) => [...rows].sort((a, b) => String(a.key).localeCompare(String(b.key)));

    const concepts = (await read('MATCH (c:Concept {ontologyId: $id}) RETURN properties(c) AS p')).records.map(fromGraph);
    expect(sorted(concepts)).toEqual(sorted(plan.concepts.map(fromPlan)));
    const relationships = (await read('MATCH (r:ConceptRelationship {ontologyId: $id}) RETURN properties(r) AS p')).records.map(fromGraph);
    expect(sortedByKey(relationships)).toEqual(sortedByKey(plan.relationships.map(fromPlan)));

    const edges = (
      await read(
        `MATCH (c:Concept {ontologyId: $id})-[e]->(t)
         RETURN type(e) + '|' + c.name + '|' + CASE WHEN t:ConceptRelationship THEN t.key ELSE t.name END + '|' + coalesce(toString(e.position), '') + '|' +
                coalesce(e.roleName, '~') + '|' + coalesce(reduce(s = '', v IN e.via | s + v + ','), '') AS sig`,
      )
    ).records.map((r) => r.get('sig') as string);
    const expected = [
      ...plan.plays.map((p) => `PLAYS|${p.concept}|${p.key}|${p.position}|${p.roleName ?? '~'}|`),
      ...plan.extends.map((e) => `EXTENDS|${e.from}|${e.to}||~|`),
      ...plan.mapsTo.map((m) => `MAPS_TO|${m.concept}|${m.dataset}||~|${m.via.map((v) => `${v},`).join('')}`),
    ];
    expect(edges.sort()).toEqual(expected.sort());
  }

  type Concept = OntologyDocument['concepts'][number];
  function edit(id: string, name: string, change: (c: Concept) => Concept) {
    const doc = documents.get(id)!;
    documents.set(id, { ...doc, concepts: doc.concepts.map((c) => (c.name === name ? change(c) : c)) });
  }

  beforeAll(async () => {
    const parsed = new URL(url!);
    const values: Record<string, unknown> = {
      'neo4j.host': parsed.hostname,
      'neo4j.port': Number(parsed.port || 7687),
      'neo4j.user': process.env.BUSINESS_NEO4J_USER ?? 'neo4j',
      'neo4j.password': process.env.BUSINESS_NEO4J_PASSWORD ?? '',
    };
    graph = new NeoGraphService({ get: (k: string) => values[k] } as any);
    await graph.onModuleInit();
    // The Dataset index the physical projection creates (neo-ontology.service.ts).
    await graph.writeTransaction((tx) => tx.run('CREATE INDEX dataset_ontology_id_name IF NOT EXISTS FOR (n:Dataset) ON (n.ontologyId, n.name)'));
    const timedGraph = {
      readTransaction: (work: (tx: ManagedTransaction) => Promise<unknown>) => graph.readTransaction((tx) => work(timed(tx))),
      writeTransaction: (work: (tx: ManagedTransaction) => Promise<unknown>) => graph.writeTransaction((tx) => work(timed(tx))),
    };
    const provider = {
      getProviderName: () => 'stub',
      getDimensions: () => DIMS,
      generateEmbeddings: async (texts: string[]) => texts.map((t) => Array.from({ length: DIMS }, (_, i) => ((t.length + i) % 7) / 7)),
    };
    projection = new BusinessProjectionService(
      prisma as any,
      timedGraph as any,
      { ensureVectorIndex: async () => undefined } as any,
      { getProvider: () => provider } as any,
    );
    // Test seam: the projection reads these layers instead of Postgres.
    (projection as any).reader = {
      loadLayer: async (id: string) => ({
        ontology: { id, name: 'Large', description: null, semanticModelName: null, semanticModel: null },
        model: { projectionStale: false },
        document: documents.get(id)!,
        concepts: [],
        mappings: mappings.get(id)!,
      }),
    };
    // The physical Dataset nodes MAPS_TO points at, written before the projection as in production.
    for (const id of [WARM, ID]) {
      const datasets = [...new Set(planOf(id).mapsTo.map((m) => m.dataset))];
      await graph.writeTransaction((tx) => tx.run('UNWIND $names AS name CREATE (:Dataset {ontologyId: $id, name: name})', { id, names: datasets }));
    }
  }, 120000);

  afterAll(async () => {
    if (graph) {
      await graph.writeTransaction((tx) =>
        tx.run('MATCH (n) WHERE n.ontologyId IN $ids AND (n:Concept OR n:ConceptRelationship OR n:Dataset) DETACH DELETE n', { ids: [WARM, ID] }),
      );
      await graph.onModuleDestroy();
    }
    // eslint-disable-next-line no-console
    console.log(`Business projection refresh on a live Neo4j (3,000 concepts, embeddings stubbed)\n${report.join('\n')}`);
  }, 120000);

  it(`refreshes the whole fixture in under ${FULL_MAX_MS} ms and one concept in under ${ONE_CONCEPT_MAX_MS} ms, with the planned output`, async () => {
    // Warm-up (not asserted): what a running server has already done.
    for (let i = 1; i <= WARM_UP_FULL; i++) {
      await measure(`warm-up: full refresh ${i} of the small fixture`, () => projection.refresh(WARM));
    }
    const small = SMALL_BUSINESS_ONTOLOGY.concepts.map((c) => c.name);
    const warmUpConcepts = Array.from({ length: WARM_UP_ONE }, (_, i) => small[i % small.length]);
    const warmUpTimes: number[] = [];
    for (const name of warmUpConcepts) {
      const started = process.hrtime.bigint();
      await projection.refresh(WARM, [name]);
      warmUpTimes.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    report.push(`warm-up: ${WARM_UP_ONE} one-concept refreshes of the small fixture, in ms: ${warmUpTimes.map((t) => t.toFixed(0)).join(' ')}`);

    const fulls: number[] = [];
    fulls.push(await measure('first full refresh of the 3,000 concepts (embeds 6,000 texts)', () => projection.refresh(ID)));
    await expectGraphMatchesPlan(ID);
    fulls.push(await measure('full refresh over the projection, unchanged', () => projection.refresh(ID)));

    // One concept at a time: a description edit, removed links (the partner's counts change), added attributes.
    const first = large.names.ternaryOwner;
    edit(ID, first, (c) => ({ ...c, description: `${c.description} Edited.` }));
    await measure(`one concept, first after the projection (${first})`, () => projection.refresh(ID, [first]));

    const ones: number[] = [];
    const owners = documents
      .get(ID)!
      .concepts.filter((c) => c.name !== first && c.name !== large.names.hub && (c.relationships ?? []).some((r) => r.name.startsWith('link_')))
      .slice(0, 7);
    for (const [i, owner] of owners.entries()) {
      const removeLink = i % 2 === 0;
      edit(ID, owner.name, (c) =>
        removeLink
          ? { ...c, relationships: c.relationships!.filter((r) => r !== c.relationships!.find((x) => x.name.startsWith('link_'))) }
          : { ...c, description: `${c.description} Edited.`, relationships: [...(c.relationships ?? []), { name: 'new_attribute', roles: [{ concept: 'String' }] }] },
      );
      ones.push(await measure(`one concept (${owner.name}), ${removeLink ? 'link removed' : 'attribute added'}`, () => projection.refresh(ID, [owner.name])));
    }
    await expectGraphMatchesPlan(ID);

    // The hub is referenced by 150 concepts: all of them are re-projected (reported, no target).
    edit(ID, large.names.hub, (c) => ({ ...c, description: `${c.description} Edited.` }));
    await measure(`hub (${large.names.hub}) and its referrers`, () => projection.refresh(ID, [large.names.hub]));
    await expectGraphMatchesPlan(ID);

    fulls.push(await measure('full refresh over the projection, after the edits', () => projection.refresh(ID)));
    await expectGraphMatchesPlan(ID);

    const median = [...ones].sort((a, b) => a - b)[Math.floor(ones.length / 2)];
    report.push(`one concept: median ${median.toFixed(0)} ms of ${ones.length}; full refresh: at most ${Math.max(...fulls).toFixed(0)} ms`);
    expect(Math.max(...fulls)).toBeLessThan(FULL_MAX_MS);
    expect(median).toBeLessThan(ONE_CONCEPT_MAX_MS);
  }, 300000);
});
