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
//
// With --extra-checks the ontology is deleted as DELETE /api/ontologies/:id does
// it (epic #744): the call answers, the steps run in the background, and the
// check polls as the web does. --chats N puts chats on it first. PostgreSQL
// writes them itself, so they add nothing to the memory that is measured.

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
    ['OntologyDeletionStore', 'ontologies/deletion/ontology-deletion.store'],
    ['OntologyDeletionService', 'ontologies/deletion/ontology-deletion.service'],
    ['DeletionPreviewService', 'ontologies/deletion/deletion-preview.service'],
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

/** Rows of the ontology in every table that has an `ontology_id`, its own row, and the rows of its chats. */
async function countRows(prisma, ontologyId, tag) {
  const tables = await prisma.$queryRaw`
    SELECT table_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'ontology_id'`;
  const parts = [
    `SELECT count(*) AS n FROM ontologies WHERE id = $1::uuid`,
    ...tables.map((t) => `SELECT count(*) FROM "${t.name}" WHERE ontology_id = $1::uuid`),
    // These have no ontology_id: they are found by the tag they were written with
    `SELECT count(*) FROM llm_traces WHERE model = $2`,
    `SELECT count(*) FROM data_chat_messages WHERE metadata->>'tag' = $2`,
    `SELECT count(*) FROM data_chat_shares WHERE share_token LIKE $2 || '-%'`,
  ];
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT sum(n)::int AS n FROM (${parts.join(' UNION ALL ')}) t`, ontologyId, shortTag(tag));
  return n;
}

// --- Setup and cleanup (this process) -----------------------------------------

/** Everything is named after the run's tag, so cleanup finds it whatever failed. */
const named = (tag) => ({ name: tag, email: `${tag}@example.com` });

/** A share token holds 64 characters. */
const shortTag = (tag) => tag.slice(0, 40);

const CHATS_PER_INSERT = 100;
/** Random text of n * 32 characters for the row `row`: a constant would compress to almost nothing. */
const text = (n, row) => `(SELECT string_agg(md5(random()::text || k || ${row}), '') FROM generate_series(1, ${n}) k)`;

/**
 * Chats as the Data Agent leaves them: 6 messages (an answer has 8 KB of
 * metadata), 8 traces with 20 KB of prompt and 2 KB of response, a rating on
 * the last answer, and a shared link on every tenth chat. PostgreSQL makes the rows.
 */
async function insertChats(prisma, { ontologyId, userId, tag, chats }) {
  const from = performance.now();
  const id = shortTag(tag);
  for (let first = 1; first <= chats; first += CHATS_PER_INSERT) {
    const last = Math.min(chats, first + CHATS_PER_INSERT - 1);
    await prisma.$executeRawUnsafe(
      `WITH chats AS (
         INSERT INTO data_chats (id, name, ontology_id, owner_id, updated_at)
         SELECT gen_random_uuid(), $3 || '-' || n, $1::uuid, $2::uuid, now() FROM generate_series($4::int, $5::int) n
         RETURNING id, name
       ), new_messages AS MATERIALIZED (
         SELECT gen_random_uuid() AS id, c.id AS chat_id, k FROM chats c, generate_series(1, 6) k
       ), messages AS (
         INSERT INTO data_chat_messages (id, chat_id, role, content, metadata, created_at)
         SELECT m.id, m.chat_id, CASE WHEN k % 2 = 1 THEN 'user' ELSE 'assistant' END,
                CASE WHEN k % 2 = 1 THEN ${text(4, 'k')} ELSE ${text(64, 'm.id')} END,
                CASE WHEN k % 2 = 1 THEN jsonb_build_object('tag', $3::text)
                     ELSE jsonb_build_object('tag', $3::text, 'steps', ${text(250, 'm.id')}) END,
                now() + k * interval '1 second'
         FROM new_messages m
       ), traces AS (
         INSERT INTO llm_traces (id, message_id, phase, call_index, purpose, provider, model, prompt_messages, response_content,
                                 prompt_tokens, completion_tokens, total_tokens, started_at, completed_at, duration_ms)
         SELECT gen_random_uuid(), m.id, 'sql', t, 'scale check', 'stub', $3,
                jsonb_build_array(jsonb_build_object('role', 'user', 'content', ${text(625, 't || m.id::text')})), ${text(64, 't || m.id::text')},
                5000, 500, 5500, now(), now(), 1000
         FROM new_messages m, generate_series(1, 3) t
         WHERE m.k IN (2, 4) OR (m.k = 6 AND t <= 2)
       ), ratings AS (
         INSERT INTO data_agent_answer_feedback (id, message_id, chat_id, ontology_id, user_id, rating, updated_at)
         SELECT gen_random_uuid(), m.id, m.chat_id, $1::uuid, $2::uuid, 'up', now() FROM new_messages m WHERE m.k = 6
       )
       INSERT INTO data_chat_shares (id, chat_id, share_token, created_by_id, updated_at)
       SELECT gen_random_uuid(), id, name, $2::uuid, now() FROM chats WHERE name LIKE '%0'`,
      ontologyId,
      userId,
      id,
      first,
      last,
    );
  }
  const [counts] = await prisma.$queryRawUnsafe(
    `SELECT (SELECT count(*)::int FROM data_chats WHERE ontology_id = $1::uuid) AS chats,
            (SELECT count(*)::int FROM data_chat_messages WHERE metadata->>'tag' = $2) AS messages,
            (SELECT count(*)::int FROM llm_traces WHERE model = $2) AS traces,
            (SELECT coalesce(round(sum(pg_column_size(prompt_messages)) / 1e6), 0)::int FROM llm_traces WHERE model = $2) AS prompts_mb`,
    ontologyId,
    id,
  );
  return { chats: counts.chats, messages: counts.messages, traces: counts.traces, 'MB of prompts': counts.prompts_mb, 'seconds to write': Math.round((performance.now() - from) / 1000) };
}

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
    await get('NeoOntologyService').fence.remove(id);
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
    chats: null,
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
      if (job.chats > 0) {
        phase = 'writing chats';
        await report();
        result.chats = await insertChats(prisma, { ontologyId: ontology.id, userId: job.userId, tag: job.tag, chats: job.chats });
      }
      const count = () => countRows(prisma, ontology.id, job.tag);
      await deleteOntology({ result, timed, get, meter, report, count, ontologyId: ontology.id, userId: job.userId });
      result.deleted.leftRows = await count();
      result.deleted.leftNodes = await countNodes(neo, ontology.id);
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

/** How often the deletion is polled. The web asks less often. */
const POLL_MS = 250;

/** The preview behind the confirmation, twice, then the deletion as the API runs it: answer, background, poll until 404. */
async function deleteOntology({ result, timed, get, meter, report, count, ontologyId, userId }) {
  const ontologies = get('OntologiesService');
  const deleted = { previews: [], answer: null, steps: [], polls: { count: 0, slowestMs: 0 }, ms: null };
  result.deleted = deleted;
  for (const label of ['preview, first', 'preview, second']) {
    const { value, entry } = await timed(label, () => get('DeletionPreviewService').preview(ontologyId, userId));
    deleted.previews.push({ label, ...entry, chats: value?.chats.count ?? null, graphCounted: Boolean(value?.graph) });
  }

  // Proof that the count of what is left finds the rows
  deleted.rowsBefore = await count();

  // The start and end of each step, from the writes that record them.
  const marks = {};
  let last = [];
  const see = (steps, now) => {
    last = steps;
    for (const { key, state } of steps) {
      if (state === 'running') marks[key] ??= { from: now };
      else if (state === 'done' && marks[key]) marks[key].to ??= now;
    }
  };
  const store = get('OntologyDeletionStore');
  const hold = store.hold.bind(store);
  store.hold = (claim, steps) => {
    if (steps) see(steps, meter.sample());
    return hold(claim, steps);
  };
  const finish = store.finish.bind(store);
  let finished = null;
  store.finish = async (claim) => {
    const done = await finish(claim);
    // The last step includes the transaction that deletes the ontology
    if (done) see(claim.steps, (finished = meter.sample()));
    return done;
  };

  const from = meter.sample();
  const sum = () => {
    const now = finished ?? meter.sample();
    Object.assign(deleted, meter.stats(from, now));
    deleted.steps = last.map(({ key, state, done, total }) => ({
      key,
      state,
      done,
      total,
      ...(marks[key] ? meter.stats(marks[key].from, marks[key].to ?? now) : { ms: null, blockMs: null, peakHeapMb: null, peakRssMb: null }),
    }));
  };
  const { entry } = await timed('delete', () => ontologies.delete(ontologyId, userId));
  deleted.answer = entry;
  if (entry.error) {
    deleted.error = entry.error;
    return sum();
  }
  let reported = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const asked = performance.now();
    let view;
    try {
      view = await ontologies.getById(ontologyId);
    } catch (error) {
      if (error?.getStatus?.() !== 404) deleted.error = errorCode(error);
    }
    deleted.polls.count += 1;
    deleted.polls.slowestMs = Math.max(deleted.polls.slowestMs, Math.round(performance.now() - asked));
    if (view?.deletion?.status === 'stopped') deleted.error = view.deletion.errorCode ?? 'stopped';
    // A crash still leaves what was measured up to here
    if (performance.now() - reported > 5000) {
      reported = performance.now();
      sum();
      await report();
    }
    if (!view || deleted.error) return sum();
  }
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
