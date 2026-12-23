#!/usr/bin/env node
/**
 * One-off fix of wrong time-dimension flags (#561) on semantic models
 * generated before #511: clears `dimension.is_time` on numbers and on text
 * columns that hold no dates. Not a migration.
 *
 *   node scripts/fix-time-flags.mjs [--model <id>] [--dry-run]
 *
 * Reads flagged text columns through their connection (read-only), prints
 * field names and reasons, never a value. Ontologies are not rebuilt.
 *
 * Runs inside the dev API container when it is up (the DB host resolves
 * there); otherwise on this machine with infra/compose/.env. Exit 1 on failure.
 */
import { join } from "node:path";
import { REPO_ROOT, composeContainer, loadComposeEnv, run } from "./lib/dev-env.mjs";

const USAGE = "Usage: node scripts/fix-time-flags.mjs [--model <id>] [--dry-run]";
const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
// The command checks the arguments; only plain ones may reach a shell (Windows)
if (!args.every((arg) => /^[\w=-]+$/.test(arg))) {
  console.error(USAGE);
  process.exit(1);
}

const api = composeContainer("api");
let result;
if (api) {
  console.log("Running in the dev API container");
  result = run("docker", ["exec", api, "npm", "run", "semantic-models:fix-time-flags", "--", ...args]);
} else {
  const env = loadComposeEnv();
  if (!env) {
    console.error("No dev API container and no infra/compose/.env: nothing to connect to.");
    process.exit(1);
  }
  console.log("Running on this machine with infra/compose/.env");
  result = run("npm", ["run", "semantic-models:fix-time-flags", "--", ...args], { cwd: join(REPO_ROOT, "apps", "api"), env });
}
process.exit(result.ok ? 0 : 1);
