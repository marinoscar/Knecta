/**
 * One-off fix of wrong time-dimension flags (#561) on semantic models
 * generated before #511: `dimension.is_time` on a number, or on text that
 * holds no dates. Not a migration: run it once.
 *
 *   node scripts/fix-time-flags.mjs [--model <id>] [--dry-run]                 (repo root)
 *   npm run semantic-models:fix-time-flags -- [--model <id>] [--dry-run]       (apps/api)
 *   node dist/cli/fix-time-flags.js [--model <id>] [--dry-run]                 (production image)
 *
 * A flagged text column is read through its connection (read-only) to look
 * for a date format; a deny-pattern column is never read. A field that cannot
 * be decided keeps its flag and is listed with the reason. A changed model
 * gets one write and a new version; a second run changes nothing.
 * `--dry-run` reads the same columns and prints the same plan without
 * writing. Ontologies are not rebuilt.
 *
 * Prints model ids, field names and reason codes, never a value. Exit 1 when
 * any model failed.
 */
import { FIX_TIME_FLAGS_USAGE, formatFixTimeFlagsResult, parseFixTimeFlagsArgs } from '../semantic-models/time-flags/time-flag-cli';

async function main(): Promise<number> {
  let args: ReturnType<typeof parseFixTimeFlagsArgs>;
  try {
    args = parseFixTimeFlagsArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[time-flags] ${(err as Error).message}\n${FIX_TIME_FLAGS_USAGE}`);
    return 1;
  }

  // Loaded late: these modules read the configuration when imported.
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../app.module');
  const { TimeFlagFixService } = await import('../semantic-models/time-flags/time-flag-fix.service');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(TimeFlagFixService, { strict: false }).fixAll(args);
    for (const line of formatFixTimeFlagsResult(result, args.dryRun)) console.log(`[time-flags] ${line}`);
    return result.failed.length > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[time-flags] failed: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
