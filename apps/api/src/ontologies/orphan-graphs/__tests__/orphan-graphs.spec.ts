import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { cleanOrphanGraphs, GRAPH_LABELS, type OrphanGraphDeps } from '../orphan-graphs';
import { formatCleanOrphanGraphsRun, parseCleanOrphanGraphsArgs } from '../orphan-graphs-cli';

const REAL = '11111111-1111-4111-8111-111111111111';
const LOST = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';

/** Neo4j as counts per `Label id`, and PostgreSQL as a list of ids; `order` records who was asked when. */
function databases(graph: Record<string, number>, rows: string[]) {
  const order: string[] = [];
  const run = async (cypher: string, params?: { ontologyId: string; limit: { toNumber(): number } }) => {
    const label = /n:(\w+)/.exec(cypher)![1];
    if (!params) {
      order.push('graph');
      const found = Object.entries(graph).filter(([key, n]) => key.startsWith(`${label} `) && n > 0);
      return { records: found.map(([key, n]) => ({ get: (k: string) => (k === 'nodes' ? n : key.slice(label.length + 1)) })) };
    }
    const key = `${label} ${params.ontologyId}`;
    const deleted = Math.min(graph[key] ?? 0, params.limit.toNumber());
    order.push(`delete ${key}`);
    if (deleted) graph[key] -= deleted;
    return { records: [{ get: () => deleted }] };
  };
  const ontology = {
    findMany: jest.fn(async () => (order.push('rows'), rows.map((id) => ({ id })))),
    findUnique: jest.fn(async ({ where }: any) => (order.push(`check ${where.id}`), rows.includes(where.id) ? { id: where.id } : null)),
  };
  const writeTransaction = jest.fn((work: any) => work({ run }));
  const deps = { prisma: { ontology }, neoGraph: { readTransaction: (work: any) => work({ run }), writeTransaction } };
  return { deps: deps as unknown as OrphanGraphDeps, ontology, writeTransaction, graph, order };
}

const graphs = () => ({
  [`Dataset ${REAL}`]: 3,
  [`Concept ${REAL}`]: 2,
  [`Dataset ${LOST}`]: 2,
  [`Field ${LOST}`]: 2500,
  [`ConceptRelationship ${GONE}`]: 4,
});
const REAL_RUN = { dryRun: false, allowEmpty: false };

describe('orphan graphs (#752)', () => {
  it('the dry run lists the orphans with their counts and writes nothing', async () => {
    const db = databases(graphs(), [REAL]);
    const run = await cleanOrphanGraphs(db.deps, { dryRun: true, allowEmpty: false });
    expect(run.scan.orphans).toEqual([
      { ontologyId: LOST, nodes: { Field: 2500, Dataset: 2 } },
      { ontologyId: GONE, nodes: { ConceptRelationship: 4 } },
    ]);
    expect(db.writeTransaction).not.toHaveBeenCalled();
    const text = formatCleanOrphanGraphsRun(run, true).join('\n');
    expect(text).toContain(`${LOST}: Field 2500, Dataset 2 (2502 nodes)`);
    expect(text).toContain('total: 2506 nodes in 2 orphan graphs');
    expect(text).toContain('another Knecta deployment uses this same Neo4j');
    expect(text).not.toContain(REAL);
  });

  it('the real run deletes the orphans only, in batches, after a second look at each id', async () => {
    const db = databases(graphs(), [REAL]);
    const run = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(run.deleted).toEqual([{ ontologyId: LOST, nodes: 2502 }, { ontologyId: GONE, nodes: 4 }]);
    expect(db.graph).toEqual({ ...graphs(), [`Dataset ${LOST}`]: 0, [`Field ${LOST}`]: 0, [`ConceptRelationship ${GONE}`]: 0 });
    // The graph before the rows, so an ontology created meanwhile is no orphan
    expect(db.order.lastIndexOf('graph')).toBeLessThan(db.order.indexOf('rows'));
    for (const id of [LOST, GONE]) {
      expect(db.order.indexOf(`check ${id}`)).toBeLessThan(db.order.findIndex((o) => o.startsWith('delete') && o.endsWith(id)));
    }
  });

  it('a fence of a build alone (#772) is a leftover when its ontology is gone', async () => {
    const db = databases({ [`OntologyBuildFence ${REAL}`]: 1, [`OntologyBuildFence ${LOST}`]: 1 }, [REAL]);
    const run = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(run.deleted).toEqual([{ ontologyId: LOST, nodes: 1 }]);
    expect(db.graph).toEqual({ [`OntologyBuildFence ${REAL}`]: 1, [`OntologyBuildFence ${LOST}`]: 0 });
  });

  it('keeps an id that has a row at the second look', async () => {
    const db = databases(graphs(), [REAL]);
    db.ontology.findUnique.mockImplementation(async ({ where }: any) => (where.id === LOST ? { id: LOST } : null));
    const run = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(run).toMatchObject({ kept: [LOST], deleted: [{ ontologyId: GONE }] });
    expect(db.graph[`Field ${LOST}`]).toBe(2500);
  });

  it('deletes nothing when PostgreSQL cannot be read', async () => {
    const db = databases(graphs(), [REAL]);
    db.ontology.findMany.mockRejectedValue(new Error('down'));
    await expect(cleanOrphanGraphs(db.deps, { dryRun: false, allowEmpty: true })).rejects.toThrow('down');
    expect(db.writeTransaction).not.toHaveBeenCalled();
  });

  it('deletes nothing of an id PostgreSQL cannot be asked about, reports it and goes on', async () => {
    const db = databases(graphs(), [REAL]);
    db.ontology.findUnique.mockRejectedValueOnce(Object.assign(new Error('host secret'), { code: 'P1001' }));
    const run = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(run.failed).toEqual([{ ontologyId: LOST, reason: 'P1001' }]);
    expect(run.deleted.map((d) => d.ontologyId)).toEqual([GONE]);
    expect(db.graph[`Field ${LOST}`]).toBe(2500);
  });

  it('refuses when there is no ontology but graphs exist, unless --allow-empty', async () => {
    const db = databases(graphs(), []);
    const refused = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(refused).toMatchObject({ looksWrong: true, refused: true, deleted: [] });
    expect(db.writeTransaction).not.toHaveBeenCalled();
    expect(formatCleanOrphanGraphsRun(refused, false).join('\n')).toMatch(/wrong database[\s\S]*REFUSED/);

    const allowed = await cleanOrphanGraphs(db.deps, { dryRun: false, allowEmpty: true });
    expect(allowed).toMatchObject({ refused: false, deleted: [{}, {}, {}] });
  });

  it('an empty table and an empty graph are nothing to refuse', async () => {
    expect(await cleanOrphanGraphs(databases({}, []).deps, REAL_RUN)).toMatchObject({ refused: false, deleted: [], failed: [] });
  });

  it('leaves nodes alone whose ontologyId is not one of ours', async () => {
    const db = databases({ 'Dataset wine-ontology': 7 }, [REAL]);
    const run = await cleanOrphanGraphs(db.deps, REAL_RUN);
    expect(run.scan).toMatchObject({ orphans: [], foreignNodes: 7 });
    expect(db.graph).toEqual({ 'Dataset wine-ontology': 7 });
  });

  it('knows every label the product creates', () => {
    const src = join(__dirname, '..', '..', '..');
    const created = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .flatMap((f) => [...readFileSync(join(src, f), 'utf8').matchAll(/\b(?:CREATE|MERGE) \(\w*:(\w+)/g)].map((m) => m[1]));
    expect([...new Set(created)].sort()).toEqual([...GRAPH_LABELS].sort());
  });
});

describe('clean-orphan-graphs arguments', () => {
  it('needs exactly one of --dry-run and --yes', () => {
    expect(parseCleanOrphanGraphsArgs(['--dry-run'])).toEqual({ dryRun: true, allowEmpty: false });
    expect(parseCleanOrphanGraphsArgs(['--yes', '--allow-empty'])).toEqual({ dryRun: false, allowEmpty: true });
  });

  it.each([[[]], [['--allow-empty']], [['--dry-run', '--yes']], [['--yes', '--dryrun']]])('refuses %j', (argv) => {
    expect(() => parseCleanOrphanGraphsArgs(argv)).toThrow();
  });
});
