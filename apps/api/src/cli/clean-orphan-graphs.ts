/**
 * Finds and removes graph data in Neo4j that belongs to no ontology (#752):
 * what deletions made before epic #744 left behind. Run by hand, never on a
 * schedule or at start-up.
 *
 *   node scripts/clean-orphan-graphs.mjs --dry-run | --yes [--allow-empty]           (repo root)
 *   npm run ontologies:clean-orphan-graphs -- --dry-run | --yes [--allow-empty]      (apps/api)
 *   node dist/cli/clean-orphan-graphs.js --dry-run | --yes [--allow-empty]           (production image)
 *
 * WARNING: an orphan is a graph whose id is not in the PostgreSQL database this
 * command connects to. When two deployments share one Neo4j, each sees the
 * graphs of the other as orphans. Read the dry run before `--yes`.
 *
 * Deletes nothing when PostgreSQL cannot be read, or when it has no ontology at
 * all while graphs exist (`--allow-empty` overrides the second). Prints ids,
 * labels and counts. Exit 1 on any failure or refusal.
 */
import {
  CLEAN_ORPHAN_GRAPHS_USAGE,
  formatCleanOrphanGraphsRun,
  parseCleanOrphanGraphsArgs,
} from '../ontologies/orphan-graphs/orphan-graphs-cli';
import { errorReason } from '../ontologies/orphan-graphs/orphan-graphs';

async function main(): Promise<number> {
  let args: ReturnType<typeof parseCleanOrphanGraphsArgs>;
  try {
    args = parseCleanOrphanGraphsArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[orphan-graphs] ${(err as Error).message}\n${CLEAN_ORPHAN_GRAPHS_USAGE}`);
    return 1;
  }

  // Loaded late: these modules read the configuration when imported.
  const { Module } = await import('@nestjs/common');
  const { ConfigModule } = await import('@nestjs/config');
  const { NestFactory } = await import('@nestjs/core');
  const { default: configuration } = await import('../config/configuration');
  const { NeoGraphModule } = await import('../neo-graph/neo-graph.module');
  const { NeoGraphService } = await import('../neo-graph/neo-graph.service');
  const { PrismaModule } = await import('../prisma/prisma.module');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { cleanOrphanGraphs } = await import('../ontologies/orphan-graphs/orphan-graphs');

  // The two databases only, not AppModule: its start-up tasks write, and a dry run must not.
  class CleanOrphanGraphsModule {}
  Module({
    imports: [ConfigModule.forRoot({ isGlobal: true, load: [configuration] }), PrismaModule, NeoGraphModule],
  })(CleanOrphanGraphsModule);

  const app = await NestFactory.createApplicationContext(CleanOrphanGraphsModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });
  try {
    const run = await cleanOrphanGraphs({ prisma: app.get(PrismaService), neoGraph: app.get(NeoGraphService) }, args);
    for (const line of formatCleanOrphanGraphsRun(run, args.dryRun)) console.log(`[orphan-graphs] ${line}`);
    return run.refused || run.failed.length > 0 ? 1 : 0;
  } finally {
    // The work is done or has failed by now: what closing says changes neither
    await app.close().catch(() => undefined);
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    // Only a database that does not answer before the first deletion ends here
    console.error(`[orphan-graphs] FAILED, nothing was deleted: PostgreSQL or Neo4j could not be read (${errorReason(err)})`);
    process.exit(1);
  });
