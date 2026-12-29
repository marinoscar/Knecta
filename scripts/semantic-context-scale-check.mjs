#!/usr/bin/env node
// Builds a large generated catalog in PostgreSQL and runs the scale checks of
// epic #1334 against it (#1336). Today it reports how long the catalog search
// takes; later issues of the epic add their targets. Exit 1 on a missed check.
//
//   POSTGRES_HOST=... POSTGRES_DB=<throwaway> \
//     node scripts/semantic-context-scale-check.mjs --databases 200 --schemas 50 --tables 20 --yes-throwaway-database
//
// Needs apps/api built (cd apps/api && npm run build) and a throwaway
// PostgreSQL database; no migrations, no Neo4j, no model. Options: --help. Not
// run in CI: it is too slow (see docs/TESTING.md).
//
// It drives the API's own catalog service (from apps/api/dist), so a time is
// that of the service call, without HTTP.

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  SCHEMA_PREFIX,
  SEARCH_TERM,
  USAGE,
  expectedMatches,
  formatReport,
  parseArgs,
  schemaNames,
  schemaStatements,
} from './lib/semantic-context-scale.mjs';

const apiPackage = new URL('../apps/api/package.json', import.meta.url);
const require = createRequire(apiPackage);
const fromDist = (path) => require(`./dist/${path}.js`);

/** Exit 2: the check did not run. */
class SetupError extends Error {}
class Interrupted extends Error {}

let interrupted = false;

function database() {
  return {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT || 5432),
    user: process.env.POSTGRES_USER || 'postgres',
    password: process.env.POSTGRES_PASSWORD || 'postgres',
    database: process.env.POSTGRES_DB,
  };
}

async function connect() {
  const { Client } = require('pg');
  const client = new Client(database());
  await client.connect();
  return client;
}

/** Runs `work` for every item over `workers` sessions of their own. */
async function inParallel(items, workers, work) {
  let next = 0;
  const run = async () => {
    const client = await connect();
    try {
      while (next < items.length) {
        if (interrupted) throw new Interrupted();
        await work(client, items[next++]);
      }
    } finally {
      await client.end();
    }
  };
  const ended = await Promise.allSettled(Array.from({ length: Math.min(workers, items.length) }, run));
  const failed = ended.find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

async function existingCatalog() {
  const client = await connect();
  try {
    const { rows } = await client.query(
      `SELECT n.nspname AS schema, count(c.oid)::int AS tables
         FROM pg_namespace n LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind = 'r'
        WHERE starts_with(n.nspname, $1) GROUP BY n.nspname`,
      [SCHEMA_PREFIX],
    );
    return new Map(rows.map((r) => [r.schema, r.tables]));
  } finally {
    await client.end();
  }
}

/** The catalog is only reused when it is exactly the one asked for. */
function isAskedFor(existing, names, tables) {
  return existing.size === names.length && names.every((name) => existing.get(name) === tables);
}

async function buildCatalog(names, opts) {
  let done = 0;
  const step = Math.max(1, Math.floor(names.length / 10));
  await inParallel(names, opts.workers, async (client, schema) => {
    for (const statement of schemaStatements(schema, opts.tables)) await client.query(statement);
    if (++done % step === 0) console.log(`  ${done} of ${names.length} schemas`);
  });
  // What autovacuum would do in time: the planner must know how large the catalog is
  const client = await connect();
  try {
    for (const table of ['pg_namespace', 'pg_class', 'pg_attribute', 'pg_type']) await client.query(`ANALYZE pg_catalog.${table}`);
  } finally {
    await client.end();
  }
}

async function dropCatalog(workers) {
  interrupted = false;
  const names = [...(await existingCatalog()).keys()];
  if (names.length === 0) return;
  console.log(`Removing the catalog (${names.length} schemas)...`);
  await inParallel(names, workers, (client, schema) => client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`));
}

/** The API's catalog service over one connection to the generated catalog, its cache empty. */
function loadCatalog() {
  if (!existsSync(new URL('dist/app.module.js', apiPackage))) throw new SetupError('apps/api is not built: cd apps/api && npm run build');
  require('reflect-metadata');
  require('@nestjs/common').Logger.overrideLogger(false);
  process.env.ENCRYPTION_KEY ||= randomBytes(16).toString('hex');
  const { encrypt, getEncryptionKey } = fromDist('common/utils/encryption.util');
  const { DiscoveryService } = fromDist('discovery/discovery.service');
  const { CatalogService } = fromDist('catalog/catalog.service');
  const { CatalogListingCache } = fromDist('connections/catalog-cache/catalog-listing-cache.service');
  const pg = database();
  const row = {
    id: randomUUID(), name: 'scale check', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: pg.database, username: pg.user,
    encryptedCredential: encrypt(pg.password, getEncryptionKey()), useSsl: false, options: null, updatedAt: new Date(),
  };
  const prisma = { dataConnection: { findUnique: async () => row, findMany: async () => [row] } };
  return () => {
    const cache = new CatalogListingCache();
    return { connectionId: row.id, cache, service: new CatalogService(prisma, new DiscoveryService(prisma), cache) };
  };
}

async function searchOnce(catalog, filter, label, key, expected) {
  const started = performance.now();
  const page = await catalog.service.listTables({
    connectionIds: [catalog.connectionId], q: SEARCH_TERM, page: 1, pageSize: 50, sort: 'name', ...filter,
  });
  const search = { key, label, ms: performance.now() - started, found: page.total, expected, partial: page.partial[0]?.reason ?? null };
  console.log(`  ${label}: ${(search.ms / 1000).toFixed(2)} s`);
  return search;
}

/** Waits until the reads a search left behind have ended, so that they do not slow the next one. */
async function settle(catalog) {
  while (catalog.cache.stats().running > 0) await new Promise((resolve) => setTimeout(resolve, 100));
}

async function measureSearches(fresh, names, opts) {
  const expected = expectedMatches(opts);
  console.log('Searching...');
  const first = fresh();
  const limit = first.service.timeLimits.perConnection / 1000;
  const searches = [await searchOnce(first, {}, `first request (limit ${limit} s per connection)`, 'first', expected)];
  searches.push(await searchOnce(first, {}, 'the same request again', 'again', expected));
  await settle(first);

  const whole = fresh();
  whole.service.timeLimits.perConnection = opts.maxSeconds * 1000;
  searches.push(await searchOnce(whole, {}, 'complete search, no time limit, empty cache', 'complete', expected));
  const listingsKept = whole.cache.stats().listings;
  searches.push(await searchOnce(whole, {}, 'complete search again', 'complete_again', expected));
  await settle(whole);

  const one = fresh();
  searches.push(
    await searchOnce(
      one,
      { database: database().database, schema: names[0] },
      'one schema',
      'schema',
      expectedMatches({ databases: 1, schemas: 1, tables: opts.tables }),
    ),
  );
  return { searches, listingsKept };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (!opts.confirmed) throw new SetupError('Refusing to run without --yes-throwaway-database: it writes to PostgreSQL.');
  if (!process.env.POSTGRES_HOST || !process.env.POSTGRES_DB) {
    throw new SetupError('Set POSTGRES_HOST and POSTGRES_DB to a throwaway database (there is no default).');
  }
  const fresh = loadCatalog();

  const onSignal = () => {
    console.error(interrupted ? 'Still stopping...' : '\nInterrupted: stopping and removing the catalog...');
    interrupted = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const names = schemaNames(opts.databases, opts.schemas);
  const existing = await existingCatalog();
  const reused = existing.size > 0 && isAskedFor(existing, names, opts.tables);
  if (existing.size > 0 && !reused) {
    throw new SetupError(`The database already holds ${existing.size} schemas named ${SCHEMA_PREFIX}* of another size: use another database.`);
  }

  let exit = 2;
  try {
    const started = performance.now();
    if (!reused) {
      console.log(`Building ${names.length * opts.tables} tables in ${names.length} schemas...`);
      await buildCatalog(names, opts);
    }
    const build = { ms: performance.now() - started, reused };
    const measured = await measureSearches(fresh, names, opts);
    const report = formatReport({ size: opts, build, ...measured });
    console.log(`\n${report.text}\n`);
    exit = interrupted ? 130 : report.misses.length === 0 ? 0 : 1;
  } catch (error) {
    if (!(error instanceof Interrupted)) throw error;
    exit = 130;
  } finally {
    if (!opts.keep) {
      try {
        await dropCatalog(opts.workers);
      } catch (error) {
        console.error(`Cleanup failed, drop the schemas named ${SCHEMA_PREFIX}* or the database: ${error.message}`);
        exit = 2;
      }
    }
  }
  return exit;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof SetupError ? error.message : error);
    process.exit(2);
  },
);
