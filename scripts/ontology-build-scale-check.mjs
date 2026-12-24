#!/usr/bin/env node
// Builds an ontology of a given size with the real API services and reports, per
// step of the build, whether it stays inside the production limits of epic #690
// (#700). Embeddings are a stub, so it spends nothing. Exit 1 on a missed target.
//
//   POSTGRES_HOST=... POSTGRES_DB=<throwaway> NEO4J_HOST=... NEO4J_PASSWORD=... \
//     node scripts/ontology-build-scale-check.mjs --tables 500 --yes-throwaway-database
//
// Needs apps/api built (cd apps/api && npm run build), a throwaway PostgreSQL
// database with the migrations applied, and Neo4j with a 512 MB heap. Options:
// --help. Not run in CI: it is too slow (see docs/TESTING.md).
//
// Two processes. This one writes the generated semantic model, starts the
// measured one and removes what was created, also after a failure, an out of
// memory crash or Ctrl-C. The measured one (--measure) runs with
// NODE_OPTIONS=--max-old-space-size=1024, as the API does, and only builds. The
// model is written here because Prisma's native memory for inserting a large
// model (13 MB at 2,000 tables) stays in the process: in the measured one it
// would raise the process memory before the build starts.
//
// The measured process wires the API's own services (from apps/api/dist) around
// a stub embedding provider and drives OntologiesService, the path that records
// the build. The value index and verified queries are not wired: both need a
// warehouse.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  USAGE,
  formatReport,
  generateModel,
  longestBlock,
  parseArgs,
  peakMemory,
  withHeapLimit,
} from './lib/ontology-build-scale.mjs';

const apiPackage = new URL('../apps/api/package.json', import.meta.url);
const require = createRequire(apiPackage);
const fromDist = (path) => require(`./dist/${path}.js`);

/** Exit 2: the check did not run. */
class SetupError extends Error {}

// --- The services, wired as the API wires them --------------------------------

const DIMENSIONS = 1536;

function stubProvider(delayMs, stats) {
  return {
    async generateEmbeddings(texts) {
      stats.calls += 1;
      stats.texts += texts.length;
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return texts.map((_, i) => Array.from({ length: DIMENSIONS }, (_, k) => Math.sin(i * 31 + k) / 40 + 0.0001));
    },
    getDimensions: () => DIMENSIONS,
    getProviderName: () => 'stub',
  };
}

async function loadServices({ embeddingDelayMs = 0, embeddings = { calls: 0, texts: 0 } } = {}) {
  if (!existsSync(new URL('dist/app.module.js', apiPackage))) {
    throw new SetupError('apps/api is not built: cd apps/api && npm run build');
  }
  require('reflect-metadata');
  // Also builds DATABASE_URL from the POSTGRES_* variables.
  const config = fromDist('config/configuration').default();
  const configService = { get: (key) => key.split('.').reduce((value, part) => value?.[part], config) };

  const { Module } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { ConfigService } = require('@nestjs/config');
  const classes = {};
  for (const [name, path] of [
    ['PrismaService', 'prisma/prisma.service'],
    ['NeoGraphService', 'neo-graph/neo-graph.service'],
    ['NeoVectorService', 'neo-graph/neo-vector.service'],
    ['EmbeddingService', 'embedding/embedding.service'],
    ['NeoOntologyService', 'ontologies/neo-ontology.service'],
    ['JoinPathResolverService', 'ontologies/join-paths/join-path-resolver.service'],
    ['GraphSlicesService', 'ontologies/graph-slices.service'],
    ['BusinessOntologyReadService', 'ontologies/business/business-ontology-read.service'],
    ['BusinessProjectionService', 'ontologies/business/business-projection.service'],
    ['BusinessOntologyService', 'ontologies/business/business-ontology.service'],
    ['BusinessSeedService', 'ontologies/business/business-seed.service'],
    ['BusinessSlicesService', 'ontologies/business/business-slices.service'],
    ['OntologyBuildService', 'ontologies/build/ontology-build.service'],
    ['OntologiesService', 'ontologies/ontologies.service'],
  ]) {
    classes[name] = fromDist(path)[name];
  }
  const provider = stubProvider(embeddingDelayMs, embeddings);
  const replaced = new Set([classes.EmbeddingService]);
  class ScaleCheckModule {}
  Module({
    providers: [
      ...Object.values(classes).filter((c) => !replaced.has(c)),
      { provide: ConfigService, useValue: configService },
      { provide: classes.EmbeddingService, useValue: { getProvider: () => provider } },
    ],
  })(ScaleCheckModule);
  const app = await NestFactory.createApplicationContext(ScaleCheckModule, { logger: ['error'], abortOnError: false });
  const get = (name) => app.get(classes[name]);
  return { app, get, prisma: get('PrismaService'), neo: get('NeoGraphService') };
}

async function countNodes(neo, ontologyId) {
  return neo.readTransaction(async (tx) => {
    const res = await tx.run('MATCH (n {ontologyId: $ontologyId}) RETURN count(n) AS n', { ontologyId });
    return Number(res.records[0].get('n'));
  });
}

// --- Setup and cleanup (this process) -----------------------------------------

/** Everything is named after the run's tag, so cleanup finds it whatever failed. */
const named = (tag) => ({ name: tag, email: `${tag}@example.com` });

async function insertModel(services, tag, tables, fields) {
  const { prisma } = services;
  const { name, email } = named(tag);
  const model = generateModel(tables, fields);
  const user = await prisma.user.create({ data: { email } });
  const connection = await prisma.dataConnection.create({ data: { name, dbType: 'postgresql', host: 'x', port: 1 } });
  const semanticModel = await prisma.semanticModel.create({
    data: { connectionId: connection.id, name, status: 'ready', model, databaseName: 'db' },
    select: { id: true },
  });
  return { userId: user.id, semanticModelId: semanticModel.id, modelMb: +(JSON.stringify(model).length / 1e6).toFixed(1) };
}

async function cleanup(services, tag) {
  const { prisma, neo, get } = services;
  const { name, email } = named(tag);
  const ontologies = await prisma.ontology.findMany({ where: { name }, select: { id: true } });
  for (const { id } of ontologies) {
    await get('NeoOntologyService').deleteGraph(id);
    await get('BusinessProjectionService').removeAll(id);
    const left = await countNodes(neo, id);
    if (left > 0) throw new Error(`${left} graph nodes of ontology ${id} are left`);
  }
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (user) await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
  await prisma.ontology.deleteMany({ where: { name } });
  await prisma.semanticModel.deleteMany({ where: { name } });
  await prisma.dataConnection.deleteMany({ where: { name } });
  await prisma.user.deleteMany({ where: { email } });
  return ontologies.map((o) => o.id);
}

/** Runs the measured process; its last message is the result so far. */
function measure(job, onChild) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--measure', JSON.stringify(job)], {
      env: { ...process.env, NODE_OPTIONS: withHeapLimit(process.env.NODE_OPTIONS) },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    onChild(child);
    let last = null;
    child.on('message', (message) => (last = message));
    child.on('error', (error) => resolve({ code: null, signal: null, last, error }));
    child.on('close', (code, signal) => resolve({ code, signal, last }));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (!opts.confirmed) throw new SetupError('Refusing to run without --yes-throwaway-database: it writes to PostgreSQL and Neo4j.');
  if (!process.env.POSTGRES_HOST || !process.env.POSTGRES_DB) {
    throw new SetupError('Set POSTGRES_HOST and POSTGRES_DB to a throwaway database (there is no default).');
  }

  let interrupted = false;
  let child = null;
  const onSignal = () => {
    if (interrupted) return console.error('Still removing what the run created...');
    interrupted = true;
    console.error('\nInterrupted: stopping and removing what the run created...');
    child?.kill('SIGKILL');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const tag = `scale-check-${randomUUID()}`;
  const services = await loadServices();
  let exit = 2;
  try {
    console.log(`Writing the semantic model (${tag})...`);
    const { modelMb, ...ids } = await insertModel(services, tag, opts.tables, opts.fields);
    if (!interrupted) {
      console.log('Building...');
      const ended = await measure({ ...opts, ...ids, tag, modelMb }, (c) => (child = c));
      const message = ended.last;
      if (!interrupted) {
        if (message?.setupError) throw new SetupError(message.setupError);
        const result = message?.result;
        if (!result) throw new SetupError(`the measured process ended with no result (${ended.signal ?? ended.code ?? ended.error?.message})`);
        if (ended.code !== 0) {
          const at = message.at ? ` during ${message.at}` : '';
          result.crashed = `the measured process ended (${ended.signal ?? `exit ${ended.code}`})${at}`;
        }
        const report = formatReport(result);
        console.log(`\n${report.text}\n`);
        exit = report.misses.length === 0 ? 0 : 1;
      }
    }
  } finally {
    try {
      const removed = await cleanup(services, tag);
      console.log(`Removed what the run created${removed.length ? ` (ontology ${removed.join(', ')})` : ''}.`);
    } catch (error) {
      console.error(`Cleanup failed, remove the rows and graph named ${tag} by hand: ${error.message}`);
      exit = 2;
    }
    await services.app.close();
  }
  return interrupted ? 130 : exit;
}

// --- The measured process -----------------------------------------------------

const INTERVAL_MS = 50;

/** Blocks of the main thread and memory peaks, with the time they happened. */
function startMeter() {
  const blocks = [];
  const samples = [];
  // Linux keeps the exact peak of process memory and lets it be reset, so a
  // peak inside a block of the main thread is not lost.
  const resetPeak = () => {
    try {
      writeFileSync('/proc/self/clear_refs', '5');
      return true;
    } catch {
      return false;
    }
  };
  const exact = resetPeak();
  const peakRss = () => {
    if (!exact) return process.memoryUsage.rss();
    const kb = Number(/VmHWM:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1]);
    resetPeak();
    return kb * 1024;
  };
  let lastTick = performance.now();
  let lastSample = lastTick;
  const sample = () => {
    const now = performance.now();
    if (now - lastTick > INTERVAL_MS) blocks.push({ from: lastTick + INTERVAL_MS, to: now });
    samples.push({ from: lastSample, to: now, heap: process.memoryUsage().heapUsed, rss: peakRss() });
    lastSample = now;
    return now;
  };
  const timer = setInterval(() => (lastTick = sample()), INTERVAL_MS);
  return {
    sample,
    stats: (from, to) => ({ ms: Math.round(to - from), blockMs: longestBlock(blocks, from, to), ...peakMemory(samples, from, to) }),
    stop: () => clearInterval(timer),
  };
}

/** Code or class of an error: the report holds no message. */
const errorCode = (error) => error?.response?.code ?? error?.code ?? error?.constructor?.name ?? 'Error';

async function measured(job) {
  const embeddings = { calls: 0, texts: 0 };
  let services;
  let recorderClass;
  try {
    services = await loadServices({ embeddingDelayMs: job.embeddingDelayMs, embeddings });
    recorderClass = fromDist('ontologies/build/ontology-build-recorder').OntologyBuildRecorder;
    // The API process holds the code of every module: load it, start none.
    require('./dist/app.module.js');
  } catch (error) {
    await send({ setupError: error.message });
    return 2;
  }
  const { prisma, neo, get } = services;
  const ontologies = get('OntologiesService');

  const result = {
    tables: job.tables,
    fields: job.fields,
    modelMb: job.modelMb,
    embeddingDelayMs: job.embeddingDelayMs,
    extraChecks: job.extraChecks,
    builds: [],
    reads: [],
    deleted: null,
    overall: null,
    crashed: null,
  };
  result.startRssMb = Math.round(process.memoryUsage.rss() / 1e6);
  const meter = startMeter();
  const started = meter.sample();
  let phase = 'start';
  // Sent at each step, so a crash (out of memory) still leaves what was measured.
  const report = () => {
    const now = meter.sample();
    const running = result.builds.at(-1);
    if (running && !running.finished) {
      running.steps = Object.entries(current.marks).map(([key, mark]) => ({
        key,
        state: mark.to ? 'ended' : 'running',
        ...meter.stats(mark.from, mark.to ?? now),
      }));
    }
    return send({ result: { ...result, overall: meter.stats(started, now) }, at: phase });
  };

  // The start and end of each step, from the calls that record the build.
  let current = null;
  const open = (key, total) => {
    const at = meter.sample();
    current.marks[key] = { from: at, total };
    phase = `${current.name} ${key}`;
    void report();
  };
  const close = (key) => {
    const mark = current.marks[key];
    if (mark) mark.to ??= meter.sample();
  };
  const hook = (name, before) => {
    const original = recorderClass.prototype[name];
    if (typeof original !== 'function') throw new Error(`the build recorder has no ${name}`);
    recorderClass.prototype[name] = function (...args) {
      before(...args);
      return original.apply(this, args);
    };
  };

  // How long each interactive database transaction took (the seed is one).
  const transactions = [];
  const transaction = prisma.$transaction.bind(prisma);
  prisma.$transaction = async (work, options) => {
    if (typeof work !== 'function') return transaction(work, options);
    const from = performance.now();
    try {
      return await transaction(work, options);
    } finally {
      transactions.push({ from, to: performance.now() });
    }
  };

  const build = async (name, run) => {
    current = { name, marks: {} };
    phase = name;
    const entry = { name, finished: false, steps: [] };
    result.builds.push(entry);
    const calls = embeddings.calls;
    const texts = embeddings.texts;
    const from = meter.sample();
    let ontology = null;
    try {
      ontology = await run();
    } catch (error) {
      entry.error = errorCode(error);
    }
    const to = meter.sample();
    Object.assign(entry, meter.stats(from, to), { finished: true });

    // What was stored, not what was returned.
    const row = await prisma.ontology.findFirst({ where: { name: job.tag }, include: { build: true } });
    const business = row ? await prisma.ontologyBusinessModel.findUnique({ where: { ontologyId: row.id } }) : null;
    entry.buildStatus = row?.build?.status ?? null;
    entry.ontologyStatus = row?.status ?? ontology?.status ?? null;
    entry.projectionStale = business?.projectionStale ?? null;
    entry.steps = (Array.isArray(row?.build?.steps) ? row.build.steps : []).map((step) => {
      const mark = current.marks[step.key];
      const stats = mark ? meter.stats(mark.from, mark.to ?? to) : { ms: null, blockMs: null, peakHeapMb: null, peakRssMb: null };
      return { key: step.key, state: step.state, done: step.done, total: step.total, errorCode: step.errorCode, ...stats };
    });
    const seed = current.marks.seed_concepts;
    const inSeed = seed ? transactions.filter((t) => t.from >= seed.from && t.from <= (seed.to ?? to)) : [];
    entry.seedTransactionMs = inSeed.length ? Math.round(Math.max(...inSeed.map((t) => t.to - t.from))) : null;
    entry.counts = {
      nodes: row?.nodeCount ?? 0,
      relationships: row?.relationshipCount ?? 0,
      concepts: row ? await prisma.ontologyConcept.count({ where: { ontologyId: row.id } }) : 0,
      embeddingTexts: embeddings.texts - texts,
      embeddingCalls: embeddings.calls - calls,
    };
    await report();
    return row;
  };

  const timed = async (name, work) => {
    phase = name;
    await report();
    const from = meter.sample();
    let value;
    let error;
    try {
      value = await work();
    } catch (e) {
      error = errorCode(e);
    }
    return { value, entry: { ...meter.stats(from, meter.sample()), ...(error ? { error } : {}) } };
  };

  try {
    hook('stepStarted', (key, total) => open(key, total));
    hook('stepEnded', (key) => close(key));
    hook('skip', (key) => close(key));

    const dto = { name: job.tag, semanticModelId: job.semanticModelId };
    const ontology = await build('create', () => ontologies.create(dto, job.userId));

    if (job.extraChecks && ontology?.status === 'ready') {
      await openPage({ result, timed, get, ontologyId: ontology.id });
      await build('rebuild', () => ontologies.rebuild(ontology.id, job.userId));
      const { entry } = await timed('delete', () => ontologies.deleteAndWait(ontology.id, job.userId));
      const rows = await Promise.all([
        prisma.ontology.count({ where: { id: ontology.id } }),
        prisma.ontologyBuild.count({ where: { ontologyId: ontology.id } }),
        prisma.ontologyConcept.count({ where: { ontologyId: ontology.id } }),
      ]);
      result.deleted = { ...entry, leftRows: rows.reduce((a, b) => a + b, 0), leftNodes: await countNodes(neo, ontology.id) };
    }
    phase = 'end';
    await report();
    return 0;
  } catch (error) {
    console.error(`The measured process failed in ${phase}: ${error.stack ?? error}`);
    await report();
    return 3;
  } finally {
    meter.stop();
    await services.app.close();
  }
}

/** The reads behind opening the ontology page, on a cold cache, in the order the web asks. */
async function openPage({ result, timed, get, ontologyId }) {
  const { listConceptsQuerySchema, neighbourhoodQuerySchema } = fromDist('ontologies/business/dto/business-slices.dto');
  const slices = get('BusinessSlicesService');
  const read = async (label, slice, work) => {
    const { value, entry } = await timed(`page ${label}`, async () => {
      const answer = await work();
      return { answer, bytes: Buffer.byteLength(JSON.stringify(answer) ?? '') };
    });
    result.reads.push({ label, slice, bytes: value?.bytes ?? 0, ...entry });
    return value?.answer;
  };
  await read('ontology', false, () => get('OntologiesService').getById(ontologyId));
  await read('business record', false, () => get('BusinessOntologyReadService').getModel(ontologyId));
  await read('summary', true, () => slices.summary(ontologyId));
  const top = await read('most connected concept', true, () =>
    slices.list(ontologyId, listConceptsQuerySchema.parse({ sort: 'degree', pageSize: 1, type: 'entity' })),
  );
  await read('not connected', true, () =>
    slices.list(ontologyId, listConceptsQuerySchema.parse({ connected: 'false', type: 'entity', sort: 'name', pageSize: 5 })),
  );
  const centre = top?.items?.[0]?.name;
  if (centre) {
    await read('neighbourhood', true, () => slices.neighbourhood(ontologyId, centre, neighbourhoodQuerySchema.parse({ depth: 1, limit: 60 })));
  }
  await read('overview', true, () => slices.overview(ontologyId));
  await read('data graph overview', false, () => get('GraphSlicesService').overview(ontologyId));
}

const send = (message) => new Promise((resolve) => (process.connected ? process.send(message, resolve) : resolve()));

const run = process.argv[2] === '--measure' ? measured(JSON.parse(process.argv[3])) : main();
run.then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof SetupError || !error.stack ? error.message : error.stack);
    process.exit(2);
  },
);
