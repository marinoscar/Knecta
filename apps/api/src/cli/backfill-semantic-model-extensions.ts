/**
 * One-off backfill for SMQ.4 (#312): moves Knecta-only values of every stored
 * semantic model from `ai_context` into the Knecta extension, adds the root
 * Ossie `version`, and records the Ossie schema result (`spec_*` columns).
 * Idempotent; not a migration: run it once after deploying SMQ.4.
 *
 *   node scripts/backfill-semantic-model-extensions.mjs [--dry-run]   (repo root)
 *   npm run semantic-models:extensions-backfill -- [--dry-run]         (apps/api)
 *   node dist/cli/backfill-semantic-model-extensions.js [--dry-run]    (production image)
 *
 * Prints model ids and counts only. Exit 1 when any model failed.
 */
async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');

  // Loaded late: these modules read the configuration when imported.
  const { PrismaClient } = await import('@prisma/client');
  const { backfillSemanticModelExtensions } = await import('../semantic-models/utils/backfill-extensions');
  // DATABASE_URL from the POSTGRES_* variables, the same way the API does.
  const { default: configuration } = await import('../config/configuration');
  configuration();

  const prisma = new PrismaClient();
  try {
    const result = await backfillSemanticModelExtensions(prisma as never, { dryRun });
    console.log(`[backfill] semantic models scanned: ${result.scanned}${dryRun ? ' (dry run, nothing written)' : ''}`);
    console.log(`[backfill] normalized: ${result.normalized.length}`);
    for (const id of result.normalized) console.log(`[backfill]   ${id}`);
    console.log(`[backfill] skipped (no document): ${result.skipped.length}`);
    for (const i of result.invalid) console.log(`[backfill] NOT VALID ${i.id}: ${i.problems} Ossie schema problem(s)`);
    for (const f of result.failed) console.log(`[backfill] FAILED ${f.id}: ${f.reason}`);
    return result.failed.length > 0 ? 1 : 0;
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[backfill] failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });

export {};
