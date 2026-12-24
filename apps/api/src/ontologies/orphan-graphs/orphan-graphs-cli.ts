/** Arguments and output of `cli/clean-orphan-graphs.ts` (#752). Pure. */
import { GRAPH_LABELS, type LabelCounts, type OrphanGraphRun } from './orphan-graphs';

export const CLEAN_ORPHAN_GRAPHS_USAGE = 'Usage: clean-orphan-graphs --dry-run | --yes [--allow-empty]';

export const SHARED_NEO4J_WARNING =
  'WARNING: if another Knecta deployment uses this same Neo4j with its own PostgreSQL, its graphs are listed here as orphans, and --yes deletes them.';

/** Throws on anything it does not know, and unless exactly one of `--dry-run` and `--yes` is given. */
export function parseCleanOrphanGraphsArgs(argv: readonly string[]): { dryRun: boolean; allowEmpty: boolean } {
  const unknown = argv.find((arg) => !['--dry-run', '--yes', '--allow-empty'].includes(arg));
  if (unknown !== undefined) throw new Error(`Unknown argument: ${unknown}`);
  const dryRun = argv.includes('--dry-run');
  if (dryRun === argv.includes('--yes')) {
    throw new Error('Say --dry-run to list the orphan graphs, or --yes to delete them for good');
  }
  return { dryRun, allowEmpty: argv.includes('--allow-empty') };
}

const total = (nodes: LabelCounts) => Object.values(nodes).reduce((sum, n) => sum + n, 0);

/** Ids, labels and counts only. */
export function formatCleanOrphanGraphsRun(run: OrphanGraphRun, dryRun: boolean): string[] {
  const { scan } = run;
  const orphans = scan.orphans.length;
  const lines = [
    `graphs in Neo4j: ${scan.graphs}, ontologies in PostgreSQL: ${scan.ontologies}, orphan graphs: ${orphans}` +
      (dryRun ? ' (dry run, nothing written)' : ''),
  ];
  for (const { ontologyId, nodes } of scan.orphans) {
    const labels = GRAPH_LABELS.filter((label) => nodes[label]).map((label) => `${label} ${nodes[label]}`);
    lines.push(`  ${ontologyId}: ${labels.join(', ')} (${total(nodes)} nodes)`);
  }
  if (orphans > 0) {
    lines.push(`total: ${scan.orphans.reduce((sum, o) => sum + total(o.nodes), 0)} nodes in ${orphans} orphan graphs`);
  }
  if (scan.foreignNodes > 0) lines.push(`left alone: ${scan.foreignNodes} nodes whose ontologyId is not a Knecta id`);
  if (run.looksWrong) {
    lines.push('WARNING: the ontologies table is empty but graphs exist. This looks like the wrong database.');
  }
  if (orphans > 0) lines.push(SHARED_NEO4J_WARNING);
  if (dryRun) return lines;

  if (run.refused) {
    lines.push('REFUSED: nothing was deleted. Use --allow-empty if this database really has no ontologies.');
    return lines;
  }
  for (const d of run.deleted) lines.push(`deleted ${d.ontologyId}: ${d.nodes} nodes`);
  for (const id of run.kept) lines.push(`kept ${id}: it has an ontology now`);
  for (const f of run.failed) lines.push(`FAILED ${f.ontologyId}: ${f.reason} (run again to finish)`);
  lines.push(`deleted ${run.deleted.length} of ${orphans} orphan graphs`);
  return lines;
}
