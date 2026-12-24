/**
 * Graph data in Neo4j that belongs to no ontology (#752): left behind by
 * deletions made before epic #744. Used by `cli/clean-orphan-graphs.ts` only.
 *
 * A row of `ontologies` exists for as long as its graph may: a creation inserts
 * the row before the first node, and a deletion removes it after the last one.
 * So the graph is read first and the rows second. The other way round, an
 * ontology created in between would look like an orphan.
 */
import { deleteInBatches, toCount } from '../../neo-graph/neo-batch.util';
import type { NeoGraphService } from '../../neo-graph/neo-graph.service';
import type { PrismaService } from '../../prisma/prisma.service';

/** Every label the product writes, the fence of its builds (#772) included. A node with any other label is never touched. */
export const GRAPH_LABELS = ['OntologyBuildFence', 'Field', 'Metric', 'Dataset', 'OntologyMeta', 'ConceptRelationship', 'Concept'] as const;
export type GraphLabel = (typeof GRAPH_LABELS)[number];

export type LabelCounts = Partial<Record<GraphLabel, number>>;

export interface OrphanGraphDeps {
  prisma: { ontology: Pick<PrismaService['ontology'], 'findMany' | 'findUnique'> };
  neoGraph: Pick<NeoGraphService, 'readTransaction' | 'writeTransaction'>;
}

export interface OrphanGraphScan {
  /** Distinct ontology ids found in the graph database. */
  graphs: number;
  /** Rows of the `ontologies` table. */
  ontologies: number;
  orphans: { ontologyId: string; nodes: LabelCounts }[];
  /** Nodes whose `ontologyId` is not an id Knecta makes: left alone. */
  foreignNodes: number;
}

export interface OrphanGraphRun {
  scan: OrphanGraphScan;
  /** No ontology in the database although graphs exist: probably the wrong database. */
  looksWrong: boolean;
  /** Nothing was deleted because of `looksWrong`. */
  refused: boolean;
  deleted: { ontologyId: string; nodes: number }[];
  /** Ids that had a row when checked again just before the deletion. */
  kept: string[];
  failed: { ontologyId: string; reason: string }[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A node that also has a label of someone else is not one of ours
const OWN = 'size(labels(n)) = 1';

export const countCypher = (label: GraphLabel) =>
  `MATCH (n:${label}) WHERE n.ontologyId IS NOT NULL AND ${OWN}
   RETURN n.ontologyId AS ontologyId, count(n) AS nodes`;

export const deleteCypher = (label: GraphLabel) =>
  `MATCH (n:${label} {ontologyId: $ontologyId}) WHERE ${OWN}
   WITH n LIMIT $limit
   DETACH DELETE n
   RETURN count(*) AS deleted`;

/** Compares the graphs with the `ontologies` table. Reads only; throws when either database cannot be read. */
export async function scanOrphanGraphs({ prisma, neoGraph }: OrphanGraphDeps): Promise<OrphanGraphScan> {
  const graphs = new Map<string, LabelCounts>();
  let foreignNodes = 0;
  for (const label of GRAPH_LABELS) {
    const { records } = await neoGraph.readTransaction((tx) => tx.run(countCypher(label)));
    for (const record of records) {
      const id: unknown = record.get('ontologyId');
      const nodes = toCount(record.get('nodes'));
      if (typeof id !== 'string' || !UUID.test(id)) foreignNodes += nodes;
      else graphs.set(id, { ...graphs.get(id), [label]: nodes });
    }
  }

  const known = new Set((await prisma.ontology.findMany({ select: { id: true } })).map((row) => row.id));
  const orphans = [...graphs]
    .filter(([id]) => !known.has(id.toLowerCase()))
    .map(([ontologyId, nodes]) => ({ ontologyId, nodes }))
    .sort((a, b) => a.ontologyId.localeCompare(b.ontologyId));
  return { graphs: graphs.size, ontologies: known.size, orphans, foreignNodes };
}

/** The dry run, or the deletion of every orphan. One that fails does not stop the others. */
export async function cleanOrphanGraphs(
  deps: OrphanGraphDeps,
  options: { dryRun: boolean; allowEmpty: boolean },
): Promise<OrphanGraphRun> {
  const scan = await scanOrphanGraphs(deps);
  const looksWrong = scan.ontologies === 0 && scan.orphans.length > 0;
  const refused = looksWrong && !options.allowEmpty && !options.dryRun;
  const run: OrphanGraphRun = { scan, looksWrong, refused, deleted: [], kept: [], failed: [] };
  if (options.dryRun || refused) return run;

  for (const { ontologyId } of scan.orphans) {
    try {
      // Throws when PostgreSQL does not answer: then nothing of this id is deleted
      if (await deps.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { id: true } })) {
        run.kept.push(ontologyId);
        continue;
      }
      let nodes = 0;
      for (const label of GRAPH_LABELS) nodes += await deleteInBatches(deps.neoGraph, deleteCypher(label), ontologyId);
      run.deleted.push({ ontologyId, nodes });
    } catch (error) {
      run.failed.push({ ontologyId, reason: errorReason(error) });
    }
  }
  return run;
}

/** The code or class of an error, never its message. */
export function errorReason(error: unknown): string {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return String(code || name || 'Error');
}
