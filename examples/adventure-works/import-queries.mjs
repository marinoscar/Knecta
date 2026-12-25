#!/usr/bin/env node
/**
 * Adds the questions of verified-queries.yaml to an ontology as verified
 * queries. Node only, no packages.
 *
 *   export KNECTA_URL=https://knecta.example.com KNECTA_PAT=pat_...
 *   node import-queries.mjs --ontology <id> --dry-run   # what would be added; writes nothing
 *   node import-queries.mjs --ontology <id>
 *
 * A question the ontology has already is skipped, so it can be run again.
 * Knecta checks each query and runs it once as a dry run on the database; one
 * that it refuses is listed and the others are still added.
 *
 * Exit codes: 0 every question is there (or, with --dry-run, the check ended);
 * 1 some were refused; 2 nothing was added (usage, the file, the address, the
 * token or the ontology). The token is read from KNECTA_PAT only and is never
 * printed. It needs ontologies:read and ontologies:write.
 */
import { readFileSync } from 'node:fs';
import { importQueries, parseArgs, parseQueries } from './lib/verified-queries.mjs';

const USAGE = 'Usage: KNECTA_URL=https://... KNECTA_PAT=pat_... node import-queries.mjs --ontology <id> [--dry-run]';
const FILE = new URL('./verified-queries.yaml', import.meta.url);

let token = '';
/** An error text comes from the server, so the token is taken out of it. */
const safe = (text) => (token ? text.replaceAll(token, '[token]') : text);

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2), process.env);
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`);
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  token = opts.token;
  let queries;
  try {
    queries = parseQueries(readFileSync(FILE, 'utf8'));
  } catch (error) {
    throw new Error(`verified-queries.yaml, ${error.message}`);
  }

  const result = await importQueries({ ...opts, queries, log: (line) => console.log(line) });
  if (opts.dryRun) {
    console.log(`${result.missing.length} would be added, ${result.present} already there. Nothing was written.`);
    if (result.missing.length) console.log(`Would be added: ${result.missing.join(', ')}`);
    return 0;
  }
  console.log(`${result.added} added, ${result.present} already there, ${result.refused.length} refused.`);
  for (const { id, message } of result.refused) console.error(safe(`  ${id}: ${message}`));
  return result.refused.length ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`${safe(error.message)}\nNothing was added.`);
  process.exitCode = 2;
}
