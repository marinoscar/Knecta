#!/usr/bin/env node
/**
 * Apply pending database migrations and generate the Prisma client.
 *
 *   node scripts/run-migrations.mjs [--skip-db]      (or: npm run db:migrate)
 *
 * Migrations run inside the dev API container (the DB host resolves only
 * there); without Docker, the stack or infra/compose/.env they are SKIP.
 * Exit code 1 when any step fails.
 */
import { Steps, migrateAndGenerate } from "./lib/dev-env.mjs";

const args = new Set(process.argv.slice(2));
if (args.has("--help") || args.has("-h")) {
  console.log("Usage: node scripts/run-migrations.mjs [--skip-db]");
  process.exit(0);
}

const steps = new Steps("Migration Summary");
migrateAndGenerate(steps, { skipDb: args.has("--skip-db") });
steps.summary();
process.exit(steps.failed ? 1 : 0);
