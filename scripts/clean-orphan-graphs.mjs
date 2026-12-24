#!/usr/bin/env node
/**
 * Finds and removes graph data in Neo4j that belongs to no ontology (#752):
 * what deletions made before epic #744 left behind.
 *
 *   node scripts/clean-orphan-graphs.mjs --dry-run              # lists, writes nothing
 *   node scripts/clean-orphan-graphs.mjs --yes [--allow-empty]  # deletes for good
 *
 * Runs inside the dev API container when it is up (the DB host resolves
 * there); otherwise on this machine with infra/compose/.env. Prints ids, labels
 * and counts. Exit 1 on any failure or refusal.
 */
import { join } from "node:path";
import { REPO_ROOT, composeContainer, loadComposeEnv, run } from "./lib/dev-env.mjs";

const USAGE = `Usage: node scripts/clean-orphan-graphs.mjs --dry-run | --yes [--allow-empty]

  --dry-run      List the graphs in Neo4j that belong to no ontology. Writes nothing.
  --yes          Delete them for good. Run --dry-run first and read its list.
  --allow-empty  Delete even when the ontologies table is empty.

WARNING: an orphan is a graph whose id is not in the PostgreSQL database this
command connects to. If another Knecta deployment uses the same Neo4j with its
own PostgreSQL, its graphs are listed as orphans, and --yes deletes them.`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
// The command checks them again; exactly one of --dry-run and --yes, and nothing unknown
const known = args.every((arg) => ["--dry-run", "--yes", "--allow-empty"].includes(arg));
if (!known || args.includes("--dry-run") === args.includes("--yes")) {
  console.error(USAGE);
  process.exit(1);
}

const command = ["run", "ontologies:clean-orphan-graphs", "--", ...args];
const api = composeContainer("api");
let result;
if (api) {
  console.log("Running in the dev API container");
  result = run("docker", ["exec", api, "npm", ...command]);
} else {
  const env = loadComposeEnv();
  if (!env) {
    console.error("No dev API container and no infra/compose/.env: nothing to connect to.");
    process.exit(1);
  }
  console.log("Running on this machine with infra/compose/.env");
  result = run("npm", command, { cwd: join(REPO_ROOT, "apps", "api"), env });
}
process.exit(result.ok ? 0 : 1);
