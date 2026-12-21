/**
 * One-off backfill of the business layer (epic #202, BO.5): runs the
 * deterministic seed for every ready ontology that has no business model.
 * Ontologies that have one are never touched. Not a migration: run it once
 * after deploying BO.5.
 *
 *   node scripts/backfill-business-seed.mjs [--dry-run]       (repo root)
 *   npm run business:seed-backfill -- [--dry-run]             (apps/api)
 *   node dist/cli/backfill-business-seed.js [--dry-run]       (production image)
 *
 * Prints ontology ids and counts only. Exit 1 when any seed failed.
 */
async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');

  // The application context registers the Google OAuth strategy, which refuses
  // to construct without a client id. This script never signs anyone in.
  process.env.GOOGLE_CLIENT_ID ||= 'backfill-unused';
  process.env.GOOGLE_CLIENT_SECRET ||= 'backfill-unused';
  process.env.GOOGLE_CALLBACK_URL ||= 'http://localhost/api/auth/google/callback';

  // Loaded late: these modules read the configuration when imported.
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../app.module');
  const { BusinessSeedService } = await import('../ontologies/business/business-seed.service');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(BusinessSeedService, { strict: false }).backfill({ dryRun });
    console.log(`[backfill] ontologies without a business model: ${result.candidates.length}${dryRun ? ' (dry run, nothing written)' : ''}`);
    for (const c of result.candidates) console.log(`[backfill]   ${c.ontologyId}`);
    for (const s of result.seeded) console.log(`[backfill] seeded ${s.ontologyId}: ${s.concepts} concepts`);
    for (const f of result.failed) console.log(`[backfill] FAILED ${f.ontologyId}: ${f.reason}`);
    return result.failed.length > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[backfill] failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
