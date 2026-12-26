#!/usr/bin/env node
// Measures change history on a large semantic model against the limits of
// docs/specs/CHANGE-HISTORY.md ("Limits", #1209). Exit 1 on a missed target.
//
//   POSTGRES_HOST=... POSTGRES_DB=<throwaway> \
//     node scripts/change-history-scale-check.mjs --yes-throwaway-database
//
// Needs apps/api built (cd apps/api && npm run build) and a throwaway PostgreSQL
// database with the migrations applied. Calls no model. Options: --help. Not run
// in CI: a time measured on a shared runner proves nothing (see docs/TESTING.md).
//
// It drives the API's own services (from apps/api/dist), so a time is that of
// the service call, without HTTP. The cost of history is the difference between
// the same write on two equal models: one is recorded, and for the other the
// recorder only takes the lock and runs the write. The two take turns, so a busy
// machine slows both.

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { FULL_COPY_EVERY, USAGE, formatReport, parseArgs, versionsToFarthest } from './lib/change-history-scale.mjs';
import { generateModel } from './lib/ontology-build-scale.mjs';

const apiPackage = new URL('../apps/api/package.json', import.meta.url);
const require = createRequire(apiPackage);
const fromDist = (path) => require(`./dist/${path}.js`);

/** Exit 2: the check did not run. */
class SetupError extends Error {}
class Interrupted extends Error {}

const NAMES = {
  bulk: 'bulk accept of every field',
  small: 'review of one element',
  afterBulk: 'review of one element, bulk accept in the chain',
  rebuild: 'rebuild of the farthest version, small edits',
  rebuildBulk: 'rebuild of the farthest version, bulk accept',
  list: 'version list, first page',
  listLast: 'version list, last page',
  listType: 'version list, by kind of change',
  listName: 'version list, by element name',
};

/** The models whose writes are not recorded. */
const unrecorded = new Set();

function loadServices() {
  if (!existsSync(new URL('dist/app.module.js', apiPackage))) throw new SetupError('apps/api is not built: cd apps/api && npm run build');
  require('reflect-metadata');
  fromDist('config/configuration').default(); // Builds DATABASE_URL from the POSTGRES_* variables
  const { PrismaClient } = require('@prisma/client');

  // Before the service that imports it is loaded
  const history = fromDist('change-history/model-history');
  const { lockModelUnlessDeleting } = fromDist('semantic-models/deletion/model-deletion-guard');
  const withModelHistory = async (tx, id, meta, write) => {
    if (!unrecorded.has(id)) return history.withModelHistory(tx, id, meta, write);
    await lockModelUnlessDeleting(tx, id);
    return write();
  };
  require.cache[require.resolve('./dist/change-history/model-history.js')].exports = { ...history, withModelHistory };

  const { SemanticModelElementsService } = fromDist('semantic-models/elements/semantic-model-elements.service');
  const { SemanticModelHistoryService } = fromDist('semantic-models/history/semantic-model-history.service');
  const { createFirstRows } = fromDist('semantic-models/elements/element-sync');
  const { runBulkTransaction } = fromDist('semantic-models/elements/element-batch');
  const { historyListQuerySchema } = fromDist('change-history/history-query');
  const store = fromDist('change-history/change-store');
  require('@nestjs/common').Logger.overrideLogger(['error', 'warn']);
  const prisma = new PrismaClient();
  return {
    prisma,
    store,
    history: { ...history, withModelHistory },
    elements: new SemanticModelElementsService(prisma),
    reads: new SemanticModelHistoryService(prisma),
    transaction: (work) => runBulkTransaction(prisma, work),
    createFirstRows,
    listQuery: (query) => historyListQuerySchema.parse(query),
  };
}

const timed = async (work) => {
  const from = performance.now();
  const value = await work();
  return { value, ms: performance.now() - from };
};

function check(ok, what) {
  if (!ok) throw new Error(`Not what should have been measured: ${what}`);
}

/** Everything is named after the run's tag, so cleanup finds it whatever failed. */
async function setUp(services, tag, opts) {
  const { prisma, transaction, createFirstRows, history } = services;
  const user = await prisma.user.create({ data: { email: `${tag}@example.com`, displayName: 'Lucía Herrera' } });
  const connection = await prisma.dataConnection.create({ data: { name: tag, dbType: 'postgresql', host: 'x', port: 1 } });
  const create = async (name, model) => {
    const { id } = await prisma.semanticModel.create({
      data: { connectionId: connection.id, name: `${tag} ${name}`, status: 'ready', model, databaseName: 'db' },
      select: { id: true },
    });
    await transaction((tx) => createFirstRows(tx, id));
    return id;
  };
  const model = generateModel(opts.datasets, opts.fields);
  const recorded = await create('recorded', model);
  const plain = await create('not recorded', model);
  const listed = await create('list', generateModel(1, 2));
  unrecorded.add(plain);
  await history.openModelHistory(prisma, recorded); // Version 1, a baseline with a full copy
  await insertVersions(prisma, listed, user.id, opts.versions);
  await prisma.$executeRaw`ANALYZE change_versions, change_items, semantic_model_elements`;
  return { userId: user.id, recorded, plain, listed, modelMb: +(JSON.stringify(model).length / 1e6).toFixed(1) };
}

/** Versions of a model that is only listed: PostgreSQL makes the rows, 3 changed fields each. Every 25th was an import. */
async function insertVersions(prisma, semanticModelId, userId, count) {
  await prisma.$executeRaw`
    WITH versions AS (
      INSERT INTO change_versions (id, semantic_model_id, version, action, actor_user_id, created_at, summary, item_count, state_hash)
      SELECT gen_random_uuid(), ${semanticModelId}::uuid, n, CASE WHEN n % 25 = 0 THEN 'imported' ELSE 'element_edited' END, ${userId}::uuid,
             now() - (${count}::int - n) * interval '1 hour',
             '{"counts":{"field":{"added":0,"changed":3,"removed":0,"affected":0}},"labels":[]}'::jsonb, 3, 'sha256:none'
      FROM generate_series(1, ${count}::int) n
      RETURNING id, version
    )
    INSERT INTO change_items (id, version_id, kind, lineage_id, key, change, fields, before, after)
    SELECT gen_random_uuid(), v.id, 'field', gen_random_uuid(), 'orders.attr_' || v.version || '_' || k, 'changed', ARRAY['description'],
           side.value, side.value
    FROM versions v, generate_series(1, 3) k,
         (SELECT jsonb_build_object('fragment', jsonb_build_object('name', 'attr', 'description', repeat('Sample text. ', 20)), 'row', null) AS value) side`;
  await prisma.semanticModel.update({ where: { id: semanticModelId }, data: { modelVersion: count } });
}

async function measure(services, ids, opts, measures, stopIfInterrupted) {
  const { prisma, store, history, elements, reads, transaction } = services;
  const { userId, recorded, plain, listed } = ids;
  const fieldCount = opts.datasets * opts.fields;
  const versionOf = async (id) => (await prisma.semanticModel.findUniqueOrThrow({ where: { id }, select: { modelVersion: true } })).modelVersion;
  const add = (name, target, extra = {}) => {
    const entry = { name: NAMES[name], target, ms: [], ...extra };
    measures.push(entry);
    return entry;
  };
  const last = (id) =>
    prisma.changeVersion.findFirstOrThrow({
      where: { semanticModelId: id },
      orderBy: { version: 'desc' },
      select: { id: true, version: true, itemCount: true, detailOmitted: true, untrackedBefore: true, snapshot: { select: { rawBytes: true } } },
    });

  const accept = async (id) => {
    const version = await versionOf(id);
    const { value, ms } = await timed(() => elements.bulk(id, { action: 'accept', filter: { kind: ['field'] } }, version, userId));
    check(value.changed === fieldCount, `${value.changed} fields accepted of ${fieldCount}`);
    if (id === recorded) {
      const row = await last(id);
      const stored = await prisma.changeItem.count({ where: { versionId: row.id } });
      check(row.version === version + 1 && stored === fieldCount && !row.detailOmitted && !row.untrackedBefore, 'a version that lists every field');
    }
    return ms;
  };
  /** Every field back to "needs review". The recorded one gets a full copy, as after a generation run. */
  const reset = async (id) => {
    await transaction((tx) =>
      history.withModelHistory(tx, id, { action: 'bulk_reviewed', actorUserId: userId }, async () => {
        await tx.semanticModel.update({ where: { id }, data: { modelVersion: { increment: 1 } } });
        await tx.semanticModelElement.updateMany({
          where: { semanticModelId: id, kind: 'field' },
          data: { reviewStatus: 'needs_review', decidedAt: null, decidedByUserId: null },
        });
      }),
    );
    if (id === recorded) await store.storeFullCopy(prisma, { semanticModelId: id }, await versionOf(id));
  };

  const reviewed = new Map();
  const review = async (id) => {
    if (!reviewed.has(id)) {
      reviewed.set(id, await prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: id, kind: 'dataset' }, orderBy: { key: 'asc' }, select: { id: true } }));
    }
    const row = await prisma.semanticModelElement.findUniqueOrThrow({ where: { id: reviewed.get(id).id }, select: { id: true, reviewStatus: true } });
    const status = row.reviewStatus === 'accepted' ? 'needs_review' : 'accepted';
    const version = await versionOf(id);
    const { ms } = await timed(() => elements.review(id, row.id, status, version, userId));
    if (id === recorded) check((await last(id)).itemCount === 1, 'a version with one element');
    return ms;
  };
  const reviewBoth = async (entry, times) => {
    for (let i = 0; i < times; i += 1) {
      stopIfInterrupted();
      entry.withoutMs.push(await review(plain));
      entry.ms.push(await review(recorded));
    }
  };
  const rebuild = async (entry) => {
    const { version, snapshot } = await last(recorded);
    check(version % FULL_COPY_EVERY === FULL_COPY_EVERY - 1 && !snapshot, `version ${version} is the farthest from a full copy`);
    const between = await prisma.changeVersion.count({ where: { semanticModelId: recorded, version: { gt: version - FULL_COPY_EVERY + 1 }, snapshot: { isNot: null } } });
    check(between === 0, 'no full copy on the way');
    for (let i = 0; i < opts.repeats; i += 1) {
      stopIfInterrupted();
      const { value, ms } = await timed(() => store.loadState(prisma, { semanticModelId: recorded }, version));
      check(value.items.size > fieldCount, 'the whole model');
      entry.ms.push(ms);
    }
  };

  const bulk = add('bulk', 'maxAddedMs', { withoutMs: [] });
  for (let i = 0; i < opts.repeats; i += 1) {
    stopIfInterrupted();
    bulk.withoutMs.push(await accept(plain));
    bulk.ms.push(await accept(recorded));
    await reset(plain);
    await reset(recorded);
  }

  // To a version with a full copy by the rule of every 25, then 24 small edits
  const small = add('small', 'maxAddedMs', { withoutMs: [] });
  await reviewBoth(small, versionsToFarthest(await versionOf(recorded)) + 1);
  await reviewBoth(small, FULL_COPY_EVERY - 1);
  await rebuild(add('rebuild', 'maxRebuildMs'));

  // The same with a bulk accept as the first of the 24
  await reviewBoth(small, 1);
  await accept(plain);
  await accept(recorded);
  await reviewBoth(add('afterBulk', 'maxAddedMs', { withoutMs: [] }), FULL_COPY_EVERY - 2);
  await rebuild(add('rebuildBulk', 'maxRebuildMs'));

  const lastPage = Math.ceil(opts.versions / 25);
  for (const [name, query, total] of [
    ['list', {}, opts.versions],
    ['listLast', { page: lastPage }, opts.versions],
    ['listType', { type: 'import' }, Math.floor(opts.versions / 25)],
    ['listName', { q: 'attr_77_' }, 1],
  ]) {
    const entry = add(name, 'maxListMs');
    for (let i = 0; i < opts.repeats; i += 1) {
      stopIfInterrupted();
      const { value, ms } = await timed(() => reads.list(listed, userId, services.listQuery(query)));
      check(value.total === total && value.items.length > 0, `${value.total} versions listed of ${total}`);
      entry.ms.push(ms);
    }
  }
}

async function cleanup({ prisma }, tag) {
  await prisma.semanticModel.deleteMany({ where: { name: { startsWith: tag } } });
  await prisma.dataConnection.deleteMany({ where: { name: tag } });
  const user = await prisma.user.findUnique({ where: { email: `${tag}@example.com` }, select: { id: true } });
  if (!user) return;
  await prisma.auditEvent.deleteMany({ where: { actorUserId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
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

  let interrupted = false;
  const onSignal = () => {
    console.error(interrupted ? 'Still removing what the run created...' : '\nInterrupted: stopping after this step and removing what the run created...');
    interrupted = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  const stopIfInterrupted = () => {
    if (interrupted) throw new Interrupted();
  };

  const tag = `history-scale-${randomUUID()}`;
  const services = loadServices();
  const { prisma } = services;
  let exit = 2;
  try {
    const [{ fsync }] = await prisma.$queryRaw`SELECT current_setting('fsync') AS fsync`;
    console.log(`Writing the models (${tag})...`);
    const { modelMb, ...ids } = await setUp(services, tag, opts);
    const result = { ...opts, modelMb, fsync, expected: Object.values(NAMES), measures: [] };
    console.log('Measuring...');
    try {
      await measure(services, ids, opts, result.measures, stopIfInterrupted);
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      result.failed = `failed: ${error.message}`;
    }
    const report = formatReport(result);
    console.log(`\n${report.text}\n`);
    exit = report.misses.length === 0 ? 0 : 1;
  } catch (error) {
    if (!(error instanceof Interrupted)) throw error;
  } finally {
    try {
      await cleanup(services, tag);
      console.log('Removed what the run created.');
    } catch (error) {
      console.error(`Cleanup failed, remove the rows named ${tag} by hand: ${error.message}`);
      exit = 2;
    }
    await prisma.$disconnect();
  }
  return interrupted ? 130 : exit;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof SetupError || !error.stack ? error.message : error.stack);
    process.exit(2);
  },
);
