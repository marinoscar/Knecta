#!/usr/bin/env node
/**
 * One-off backfill of the business layer (epic #202, BO.5): seed a draft
 * business model for every ready ontology that has none. Ontologies with a
 * business model are never touched. Not a migration.
 *
 *   node scripts/backfill-business-seed.mjs [--fill-domains | --map-unmapped] [--dry-run]
 *
 * --fill-domains (SMQ.20) seeds nothing: concepts that are still seeded
 * drafts and have no domain get the domain of their one mapped dataset.
 *
 * --map-unmapped (#508) seeds nothing: entity concepts that have no mapping
 * get the mapping the seed produces for the concept of the same name (a
 * semantic model without primary keys used to seed concepts with no mapping).
 * A concept that has a mapping is never touched.
 *
 * Runs inside the dev API container when it is up (the DB host resolves
 * there); otherwise on this machine with infra/compose/.env. Exit 1 on failure.
 */
import { join } from "node:path";
import { REPO_ROOT, composeContainer, loadComposeEnv, run } from "./lib/dev-env.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/backfill-business-seed.mjs [--fill-domains | --map-unmapped] [--dry-run]");
  process.exit(0);
}
const passThrough = ["--fill-domains", "--map-unmapped", "--dry-run"].filter((flag) => args.includes(flag));

const api = composeContainer("api");
let result;
if (api) {
  console.log("Running in the dev API container");
  result = run("docker", ["exec", api, "npm", "run", "business:seed-backfill", "--", ...passThrough]);
} else {
  const env = loadComposeEnv();
  if (!env) {
    console.error("No dev API container and no infra/compose/.env: nothing to connect to.");
    process.exit(1);
  }
  console.log("Running on this machine with infra/compose/.env");
  result = run("npm", ["run", "business:seed-backfill", "--", ...passThrough], { cwd: join(REPO_ROOT, "apps", "api"), env });
}
process.exit(result.ok ? 0 : 1);
