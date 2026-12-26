/**
 * One-off backfill of the business layer (epic #202, BO.5): runs the
 * deterministic seed for every ready ontology that has no business model.
 * Ontologies that have one are never touched. Not a migration: run it once
 * after deploying BO.5.
 *
 *   node scripts/backfill-business-seed.mjs [--fill-domains | --map-unmapped | --refresh-descriptions [--include-unrecorded]] [--dry-run]   (repo root)
 *   npm run business:seed-backfill -- [--dry-run]             (apps/api)
 *   node dist/cli/backfill-business-seed.js [--dry-run]       (production image)
 *
 * With `--fill-domains` (SMQ.20, #483) it seeds nothing: every ready ontology
 * that has a business model gets, on each concept that is still a seeded
 * draft and has no domain, the domain of its one mapped dataset in the
 * semantic model. A concept with a domain, or one a person changed, is never
 * touched. `--dry-run` prints what would be filled.
 *
 * With `--map-unmapped` (#508) it seeds nothing: every ready ontology that has
 * a business model gets, on each entity concept that has no mapping at all,
 * the mapping the seed produces for the concept of the same name. A concept
 * that has a mapping is never touched. `--dry-run` prints what would be mapped.
 *
 * With `--refresh-descriptions` (#1139) it seeds nothing: every ready ontology
 * that has a business model gets, on each concept that is still a seeded
 * draft and whose description nobody changed, the current description of its
 * dataset or field in the semantic model. Nothing else of a concept changes.
 * A concept seeded before the seed recorded its text is skipped ("no seed
 * record") unless `--include-unrecorded`, which refreshes those that nothing
 * has written since they were seeded (version 1). `--dry-run` prints what
 * would be refreshed.
 *
 * Prints ontology ids and counts only. Exit 1 when any seed failed.
 */
async function main(): Promise<number> {
  const dryRun = process.argv.includes('--dry-run');
  const fillDomains = process.argv.includes('--fill-domains');
  const mapUnmapped = process.argv.includes('--map-unmapped');
  const refreshDescriptions = process.argv.includes('--refresh-descriptions');
  const includeUnrecorded = process.argv.includes('--include-unrecorded');
  if (includeUnrecorded && !refreshDescriptions) {
    console.error('[backfill] --include-unrecorded is only for --refresh-descriptions');
    return 1;
  }
  if ([fillDomains, mapUnmapped, refreshDescriptions].filter(Boolean).length > 1) {
    console.error('[backfill] choose one of --fill-domains, --map-unmapped and --refresh-descriptions');
    return 1;
  }

  // Loaded late: these modules read the configuration when imported.
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../app.module');
  const { BusinessSeedService } = await import('../ontologies/business/business-seed.service');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    if (fillDomains) {
      const result = await app.get(BusinessSeedService, { strict: false }).backfillDomains({ dryRun });
      console.log(`[backfill] ontologies with a business model: ${result.ontologies.length + result.failed.length}${dryRun ? ' (dry run, nothing written)' : ''}`);
      for (const o of result.ontologies) {
        console.log(
          `[backfill] ${o.ontologyId}: ${dryRun ? 'would fill' : 'filled'} ${o.filled}, already assigned ${o.alreadyAssigned}, ` +
            `no dataset domain ${o.noDatasetDomain}, not a seeded draft ${o.notSeededDraft}`,
        );
      }
      for (const f of result.failed) console.log(`[backfill] FAILED ${f.ontologyId}: ${f.reason}`);
      return result.failed.length > 0 ? 1 : 0;
    }
    if (mapUnmapped) {
      const result = await app.get(BusinessSeedService, { strict: false }).backfillMappings({ dryRun });
      console.log(`[backfill] ontologies with a business model: ${result.ontologies.length + result.failed.length}${dryRun ? ' (dry run, nothing written)' : ''}`);
      for (const o of result.ontologies) {
        console.log(`[backfill] ${o.ontologyId}: ${dryRun ? 'would map' : 'mapped'} ${o.mapped}, skipped ${o.skipped}`);
      }
      for (const f of result.failed) console.log(`[backfill] FAILED ${f.ontologyId}: ${f.reason}`);
      return result.failed.length > 0 ? 1 : 0;
    }
    if (refreshDescriptions) {
      const result = await app.get(BusinessSeedService, { strict: false }).backfillDescriptions({ dryRun, includeUnrecorded });
      console.log(`[backfill] ontologies with a business model: ${result.ontologies.length + result.failed.length}${dryRun ? ' (dry run, nothing written)' : ''}`);
      for (const o of result.ontologies) {
        console.log(
          `[backfill] ${o.ontologyId}: ${dryRun ? 'would refresh' : 'refreshed'} ${o.refreshed}, unchanged ${o.skipped.unchanged}, ` +
            `edited ${o.skipped.edited}, no seed record ${o.skipped.no_seed_record}, reviewed ${o.skipped.reviewed}, not seeded ${o.skipped.not_seeded}`,
        );
      }
      for (const f of result.failed) console.log(`[backfill] FAILED ${f.ontologyId}: ${f.reason}`);
      return result.failed.length > 0 ? 1 : 0;
    }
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
