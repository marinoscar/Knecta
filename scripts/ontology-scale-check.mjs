#!/usr/bin/env node
// Measures the business-ontology slice endpoints on the generated 3,000-concept
// ontology against the scale targets of epic #202 (4.9). Exit 1 on a miss.
//
//   KNECTA_PAT=pat_... KNECTA_ONTOLOGY_ID=<uuid> node scripts/ontology-scale-check.mjs --seed
//
// --seed writes in process (needs apps/api built and the API's POSTGRES_* and NEO4J_* env);
// the measured calls always go over HTTP to the running API.
//
// Options (or env): --base-url / KNECTA_API_URL (default http://localhost:8319/api),
// --token / KNECTA_PAT (a personal access token with ontologies:read, and
// ontologies:write for --seed), --ontology / KNECTA_ONTOLOGY_ID,
// --seed (replace the ontology's business layer with the generated fixture first, in process),
// --runs N (warm repeats per call, default 5), --query (the search text).
// The fixture is apps/api/test/fixtures/large-business-ontology.ts (also used by
// the API's scale tests); Node 22.18+ loads it directly. Search without an
// embedding provider answers in lexical mode: it is reported as such.

import { TARGETS, formatReport, parseArgs, seedLayer } from './lib/ontology-scale.mjs';

const opts = parseArgs(process.argv.slice(2), process.env);
if (opts.help) {
  console.log('Usage: KNECTA_PAT=pat_... KNECTA_ONTOLOGY_ID=<uuid> node scripts/ontology-scale-check.mjs [--seed] [--runs N] [--base-url URL] [--query TEXT]');
  process.exit(0);
}
if (!opts.token || !opts.ontologyId) {
  console.error('KNECTA_PAT and KNECTA_ONTOLOGY_ID (or --token and --ontology) are required.');
  process.exit(2);
}

const base = `${opts.baseUrl}/ontologies/${opts.ontologyId}/business`;
const headers = { Authorization: `Bearer ${opts.token}`, Accept: 'application/json' };

async function request(method, path, body) {
  const started = process.hrtime.bigint();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  let json = text ? JSON.parse(text) : null;
  // The API wraps every answer as { data, meta } (bytes are counted on the wire).
  if (json && typeof json === 'object' && 'data' in json && 'meta' in json) json = json.data;
  return { ms, bytes: Buffer.byteLength(text), json };
}

async function measure(label, path, inspect = () => ({})) {
  const first = await request('GET', path);
  const warmMs = [];
  for (let i = 0; i < opts.runs; i += 1) warmMs.push((await request('GET', path)).ms);
  return { label, coldMs: first.ms, warmMs, bytes: first.bytes, ...inspect(first.json) };
}

let hub;
if (opts.seed) {
  const { buildLargeBusinessOntology } = await import('../apps/api/test/fixtures/large-business-ontology.ts');
  const buildDocument = () => {
    const large = buildLargeBusinessOntology();
    hub = large.names.hub;
    // The test fixture is written straight to rows in the API's tests; the validator the write path runs
    // wants every value type to extend a built-in one, so give the bare ones Decimal.
    for (const c of large.document.concepts) if (c.type === 'ValueType' && !(c.extends?.length)) c.extends = ['Decimal'];
    return large.document;
  };
  // POST /import cannot carry it (the API's body limit is 1 MiB, the fixture is about 2 MB, and the
  // merge mode validates the whole layer after each chunk), so the seed runs in process, as the build of
  // an ontology does it: BusinessOntologyService.seed (validation, one transaction) over the layer version
  // read first, then BusinessOntologyService.refreshProjection, which writes the concepts to Neo4j.
  // It needs the built API (cd apps/api && npm run build) and the API's database and Neo4j env.
  const { createRequire } = await import('node:module');
  const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
  const { NestFactory } = require('@nestjs/core');
  const { AppModule } = require('./dist/app.module.js');
  const { PrismaService } = require('./dist/prisma/prisma.service.js');
  const { BusinessOntologyService } = require('./dist/ontologies/business/business-ontology.service.js');
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  try {
    console.log('Seeding the generated business layer (mode replace)...');
    const started = Date.now();
    const prisma = app.get(PrismaService, { strict: false });
    const seeded = await seedLayer({
      ontologyId: opts.ontologyId,
      readModel: () =>
        prisma.ontologyBusinessModel.findUnique({ where: { ontologyId: opts.ontologyId }, select: { version: true, projectionStale: true } }),
      buildDocument,
      writer: app.get(BusinessOntologyService, { strict: false }),
    });
    console.log(
      `Stored ${seeded.concepts} concepts (${seeded.added} added, ${seeded.changed} changed, ${seeded.removed} removed; ` +
        `layer version ${seeded.replacedVersion} -> ${seeded.layerVersion}) and refreshed the projection in ${Date.now() - started} ms.`,
    );
  } finally {
    await app.close();
  }
}

// One cheap authenticated call first, so "cold" below means the first read of the projection
// (and of the per-version caches), not the first request after the server started.
await request('GET', '');

const calls = [];
calls.push(await measure('summary', '/summary', (j) => ({ notes: [`${j.concepts} concepts, ${j.domains.length} domains`] })));
calls.push(await measure('overview', '/overview', (j) => ({ notes: [`${j.names.length} entity concepts, ${j.links.length / 2} links`] })));

if (!hub) {
  const top = await request('GET', '/concepts?sort=degree&pageSize=1');
  hub = top.json.items[0]?.name;
}
calls.push(
  await measure('concepts (page 1, 50)', '/concepts?page=1&pageSize=50', (j) => ({ items: j.items.length, notes: [`total ${j.total}`] })),
);
calls.push(
  await measure('concepts (q, domain filter)', `/concepts?q=${encodeURIComponent(hub.slice(0, 4))}&sort=degree&pageSize=50`, (j) => ({ items: j.items.length, notes: [`total ${j.total}`] })),
);
let firstGroup;
calls.push(
  await measure(`neighbourhood (hub, depth 1)`, `/concepts/${encodeURIComponent(hub)}/neighbourhood?depth=1&limit=150`, (j) => {
    firstGroup = j.groups[0]?.id;
    return {
    concepts: j.concepts.length,
    notes: [`${j.concepts.length} concepts, ${j.groups.length} groups, truncated=${j.truncated}`],
    };
  }),
);
if (firstGroup) {
  calls.push(
    await measure('neighbourhood (hub, group expanded)', `/concepts/${encodeURIComponent(hub)}/neighbourhood?depth=1&limit=150&expand=${encodeURIComponent(firstGroup)}`, (j) => ({
      concepts: j.concepts.length,
      notes: [`${j.concepts.length} concepts, truncated=${j.truncated}`],
    })),
  );
}
calls.push(
  await measure(`neighbourhood (hub, depth 3)`, `/concepts/${encodeURIComponent(hub)}/neighbourhood?depth=3&limit=150`, (j) => ({
    concepts: j.concepts.length,
    notes: [`${j.concepts.length} concepts, truncated=${j.truncated}`],
  })),
);

// Search is rate limited to 60 per user per minute: cold plus a few repeats stay well under it.
const search = await measure('search', `/search?q=${encodeURIComponent(opts.query)}&limit=20`, (j) => ({
  notes: [`mode ${j.mode}, ${j.results.length} results, tookMs ${j.tookMs}`],
  mode: j.mode,
}));
if (search.mode === 'lexical') search.notes.push('no embedding provider: meaning leg not measured');
calls.push(search);

console.log(`\nOntology ${opts.ontologyId} at ${opts.baseUrl}\n`);
const { text, misses } = formatReport(calls, TARGETS);
console.log(text);
process.exit(misses === 0 ? 0 : 1);
