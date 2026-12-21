#!/usr/bin/env node
/**
 * One-off backfill for SMQ.4 (#312): move the Knecta-only values of every
 * stored semantic model from ai_context into the Knecta extension, add the
 * root Ossie version and record the Ossie schema result. Idempotent; the
 * model hash does not change, so no ontology is reported out of date. Not a
 * migration.
 *
 *   node scripts/backfill-semantic-model-extensions.mjs [--dry-run]
 *
 * Runs inside the dev API container when it is up (the DB host resolves
 * there); otherwise on this machine with infra/compose/.env. Exit 1 on failure.
 */
import { join } from "node:path";
import { REPO_ROOT, composeContainer, loadComposeEnv, run } from "./lib/dev-env.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/backfill-semantic-model-extensions.mjs [--dry-run]");
  process.exit(0);
}
const passThrough = args.includes("--dry-run") ? ["--dry-run"] : [];

const api = composeContainer("api");
let result;
if (api) {
  console.log("Running in the dev API container");
  result = run("docker", ["exec", api, "npm", "run", "semantic-models:extensions-backfill", "--", ...passThrough]);
} else {
  const env = loadComposeEnv();
  if (!env) {
    console.error("No dev API container and no infra/compose/.env: nothing to connect to.");
    process.exit(1);
  }
  console.log("Running on this machine with infra/compose/.env");
  result = run("npm", ["run", "semantic-models:extensions-backfill", "--", ...passThrough], { cwd: join(REPO_ROOT, "apps", "api"), env });
}
process.exit(result.ok ? 0 : 1);
