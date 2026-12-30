/**
 * Reads and writes the four tables of change history (CH.2, #1163). The only
 * file of `change-history/` that writes them (the API reads in
 * `change-reads.ts`), and it has no log line: its rows hold descriptions,
 * expressions, query text and context.
 *
 * A version is written inside the transaction of the write it records, while
 * the caller holds the lock of the subject.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CREATE_CHUNK_SIZE, chunked } from '../semantic-models/elements/element-batch';
import {
  type ChangeItemData,
  type ChangeMeta,
  type ElementSide,
  type HistoryItemKind,
  type HistoryState,
  type HistorySubject,
  type OrderChange,
  type StateDiff,
} from './change-types';
import { diffStatesYielding, summaryOf } from './diff';
import { createLineageOf, lineageKey, type LineageEntry, type LineageOf } from './lineage';
import { blobHash, blobHashesOf, keyFits } from './model-state';
import { applyChangeSet, rebuild, stateHashYielding, type ChangeSet, type ChangeSetItem, type SideCache } from './rebuild';
import { packState, unpackState, wantsFullCopy } from './snapshot';

type Tables = 'changeVersion' | 'changeItem' | 'changeSnapshot' | 'changeBlob';
/** A Prisma client or a transaction client. */
export type HistoryDb = Pick<PrismaClient | Prisma.TransactionClient, Tables | '$executeRaw'>;

/** Most elements a version lists. Above it `detail_omitted`, and two full copies hold the change. */
export const MAX_LISTED_ITEMS = 5000;
/** A text can be megabytes: fewer per statement. */
const BLOB_CHUNK = 20;

/** The subject has no such version (never recorded, or removed by retention). */
export class HistoryVersionNotFoundError extends Error {
  constructor(readonly version: number) {
    super(`Change history: version ${version} not found`);
    this.name = 'HistoryVersionNotFoundError';
  }
}

/** A version cannot be rebuilt to the state it recorded. Nothing may be restored from it. */
export class HistoryUnreadableError extends Error {
  constructor(
    readonly version: number,
    readonly reason: 'no_full_copy' | 'snapshot_unreadable' | 'hash_differs',
  ) {
    super(`Change history: version ${version} cannot be rebuilt (${reason})`);
    this.name = 'HistoryUnreadableError';
  }
}

const versionRow = (db: HistoryDb, subject: HistorySubject, version: number) =>
  db.changeVersion.findFirst({
    where: { ...subject, version },
    select: { id: true, stateHash: true, blobHashes: true, snapshot: { select: { versionId: true } } },
  });

// ---------------------------------------------------------------- rebuild

/** The nearest full copy at or below a version, with the change sets after it applied; not checked against its hash. */
async function rebuildUnchecked(db: HistoryDb, subject: HistorySubject, version: number): Promise<HistoryState> {
  const start = await db.changeVersion.findFirst({
    where: { ...subject, version: { lte: version }, snapshot: { isNot: null } },
    orderBy: { version: 'desc' },
    select: { version: true, snapshot: { select: { data: true } } },
  });
  if (!start?.snapshot) throw new HistoryUnreadableError(version, 'no_full_copy');
  const copy = await unpackState(start.snapshot.data).catch(() => {
    throw new HistoryUnreadableError(version, 'snapshot_unreadable');
  });
  const sets = await db.changeVersion.findMany({
    where: { ...subject, version: { gt: start.version, lte: version } },
    orderBy: { version: 'asc' },
    select: {
      listOrder: true,
      detailOmitted: true,
      items: { select: { kind: true, lineageId: true, parentLineageId: true, elementId: true, key: true, change: true, after: true } },
    },
  });
  if (sets.some((s) => s.detailOmitted)) throw new HistoryUnreadableError(version, 'no_full_copy');
  return rebuild(
    copy,
    sets.map(
      (s): ChangeSet => ({
        items: s.items.map((i): ChangeSetItem => ({
          ...i,
          kind: i.kind as HistoryItemKind,
          change: i.change as ChangeSetItem['change'],
          after: i.after as unknown as ElementSide | null,
        })),
        order: s.listOrder as unknown as OrderChange | null,
      }),
    ),
  );
}

/**
 * The state after a version. Throws `HistoryVersionNotFoundError`, or
 * `HistoryUnreadableError` when the rebuilt state is not the one the version
 * recorded: never a guess.
 */
export async function loadState(db: HistoryDb, subject: HistorySubject, version: number): Promise<HistoryState> {
  const row = await versionRow(db, subject, version);
  if (!row) throw new HistoryVersionNotFoundError(version);
  const state = await rebuildUnchecked(db, subject, version);
  if ((await stateHashYielding(state)) !== row.stateHash) throw new HistoryUnreadableError(version, 'hash_differs');
  return state;
}

/**
 * The newest version and its state, for a recorder that needs the lineages of
 * the elements; null for a subject without history. It never fails on a
 * version that cannot be rebuilt, since that must not stop a write: `state` is
 * then null, or not the state recorded. `insertVersion` compares the hash
 * itself, and never builds on such a state.
 */
export async function latestVersion(db: HistoryDb, subject: HistorySubject): Promise<{ version: number; state: HistoryState | null } | null> {
  const last = await db.changeVersion.findFirst({ where: { ...subject }, orderBy: { version: 'desc' }, select: { version: true } });
  if (!last) return null;
  const state = await rebuildUnchecked(db, subject, last.version).catch((error: unknown) => {
    if (error instanceof HistoryUnreadableError) return null;
    throw error;
  });
  return { version: last.version, state };
}

// ---------------------------------------------------------------- lineage

/**
 * The lineages for reading a state (`modelStateOf`): of `previous`, else of the
 * element with the same kind and key that was removed last, else new ones
 * (`lineage.ts`). A removal in a version with `detail_omitted` is in no item:
 * an element that comes back after one gets a new lineage.
 */
export async function lineagesFor(
  db: HistoryDb,
  subject: HistorySubject,
  previous: HistoryState | null,
  entries: readonly LineageEntry[],
  /** The lineages of elements that a restore brings back, by `lineageKey`: before what the kind and key say. */
  returning: ReadonlyMap<string, string> = new Map(),
): Promise<LineageOf> {
  const removed = await removedLineages(db, subject, previous, entries);
  return createLineageOf({ previous, entries, removed: new Map([...removed, ...returning]) });
}

async function removedLineages(
  db: HistoryDb,
  subject: HistorySubject,
  previous: HistoryState | null,
  entries: readonly LineageEntry[],
): Promise<Map<string, string>> {
  const removed = new Map<string, string>();
  if (!previous) return removed;
  const live = new Set([...previous.items.values()].map(lineageKey));
  const wanted = new Set(entries.map(lineageKey).filter((key) => !live.has(key)));
  if (wanted.size === 0) return removed;
  const keys = [...new Set(entries.filter((e) => wanted.has(lineageKey(e)) && keyFits(e.key)).map((e) => e.key))];
  const newest = new Map<string, { lineageId: string; version: number }>();
  for (const some of chunked(keys)) {
    const items = await db.changeItem.findMany({
      where: { key: { in: some }, change: 'removed', version: { ...subject } },
      select: { kind: true, key: true, lineageId: true, parentLineageId: true, version: { select: { version: true } } },
    });
    for (const item of items) {
      const key = lineageKey({ ...item, kind: item.kind as HistoryItemKind });
      const found = newest.get(key);
      if (wanted.has(key) && (!found || found.version < item.version.version)) {
        newest.set(key, { lineageId: item.lineageId, version: item.version.version });
      }
    }
  }
  // An element that came back since, and was then renamed, is another key's by now
  const later = new Map<string, number>();
  for (const some of chunked([...new Set([...newest.values()].map((n) => n.lineageId))])) {
    const items = await db.changeItem.findMany({
      where: { lineageId: { in: some }, version: { ...subject } },
      select: { lineageId: true, version: { select: { version: true } } },
    });
    for (const i of items) later.set(i.lineageId, Math.max(later.get(i.lineageId) ?? 0, i.version.version));
  }
  for (const [key, { lineageId, version }] of newest) if (later.get(lineageId) === version) removed.set(key, lineageId);
  return removed;
}

// ---------------------------------------------------------------- write

export interface NewVersion {
  /** The number of the subject after the write; above every recorded one. */
  version: number;
  meta: ChangeMeta;
  /**
   * The state before the write, read in the same transaction. Null for a
   * baseline (the state is recorded and no element is listed); `emptyState()`
   * for a subject that did not exist (every element is listed as added).
   */
  before: HistoryState | null;
  after: HistoryState;
  /** A full copy every this many versions. */
  fullCopyEvery: number;
}

export interface InsertedVersion {
  id: string;
  itemCount: number;
  stateHash: string;
  fullCopy: boolean;
  untrackedBefore: boolean;
  detailOmitted: boolean;
}

/**
 * Records one version. Whatever the states are, the version can be rebuilt:
 * the change set is applied to `before` and compared, and a full copy is
 * stored when that does not give `after`, when `before` is not what the
 * previous version recorded (`untracked_before`), when there are too many
 * elements to list, or by the rules of `wantsFullCopy`. An import or a restore
 * also marks the previous version and gives it a full copy.
 *
 * The texts of the context parts of `after` must be stored first (`putBlobs`).
 */
export async function insertVersion(tx: HistoryDb, subject: HistorySubject, input: NewVersion): Promise<InsertedVersion> {
  const { version, meta, before, after, fullCopyEvery } = input;
  const previous = await tx.changeVersion.findFirst({
    where: { ...subject },
    orderBy: { version: 'desc' },
    select: { version: true, stateHash: true },
  });
  if (previous && (previous.version >= version || before === null)) {
    throw new Error(`Change history: version ${version} cannot follow version ${previous.version}`);
  }

  const cache: SideCache = new Map();
  const hash = await stateHashYielding(after, cache);
  const hashBefore = before && previous ? await stateHashYielding(before, cache) : null;
  const untrackedBefore = previous !== null && hashBefore !== previous.stateHash;
  const diff: StateDiff = before ? await diffStatesYielding(before, after) : { items: [], order: null, summary: summaryOf([]) };
  const detailOmitted = diff.items.length > MAX_LISTED_ITEMS || diff.items.some((i) => !keyFits(i.key) || !keyFits(i.previousKey ?? ''));
  const fullCopy =
    !previous ||
    untrackedBefore ||
    detailOmitted ||
    wantsFullCopy(version, meta.action, fullCopyEvery) ||
    (await stateHashYielding(applyChangeSet(before!, diff.items, diff.order), cache)) !== hash;

  const beforeImport = meta.action === 'imported';
  const beforeRestore = meta.action === 'restored';
  if (previous && (detailOmitted || beforeImport || beforeRestore)) {
    await storeFullCopy(tx, subject, previous.version, untrackedBefore ? undefined : before!).catch((error: unknown) => {
      // An older version that cannot be rebuilt does not stop a write; reading it says so
      if (!(error instanceof HistoryUnreadableError)) throw error;
    });
    if (beforeImport || beforeRestore) {
      await markVersion(tx, subject, previous.version, { ...(beforeImport ? { beforeImport } : {}), ...(beforeRestore ? { beforeRestore } : {}) });
    }
  }

  const items = detailOmitted ? [] : diff.items;
  const { id } = await tx.changeVersion.create({
    data: {
      ...subject,
      version,
      action: meta.action,
      actorUserId: meta.actorUserId,
      runId: meta.runId ?? null,
      fileName: atMost(meta.fileName, 200),
      reason: atMost(meta.reason, 500),
      restoredFromVersion: meta.restoredFromVersion ?? null,
      summary: {
        ...diff.summary,
        ...(meta.regenerationScope ? { regenerationScope: meta.regenerationScope } : {}),
        ...(meta.semanticModel ? { semanticModel: meta.semanticModel } : {}),
        ...(meta.renamedDomains ? { renamedDomains: meta.renamedDomains } : {}),
      } as unknown as Prisma.InputJsonValue,
      itemCount: diff.items.length,
      stateHash: hash,
      listOrder: diff.order && !detailOmitted ? (diff.order as Prisma.InputJsonValue) : Prisma.DbNull,
      untrackedBefore,
      detailOmitted,
      blobHashes: blobHashesOf([...sidesOf(items), ...(fullCopy ? after.items.values() : [])]),
    },
    select: { id: true },
  });
  for (const some of chunked(items, CREATE_CHUNK_SIZE)) await tx.$executeRaw(insertItemsSql(id, some));
  if (fullCopy) await tx.changeSnapshot.create({ data: { versionId: id, ...(await packState(after)) } });
  return { id, itemCount: diff.items.length, stateHash: hash, fullCopy, untrackedBefore, detailOmitted };
}

const atMost = (text: string | null | undefined, length: number): string | null => (text ? [...text].slice(0, length).join('') : null);

const sidesOf = (items: readonly ChangeItemData[]) =>
  items.flatMap(({ kind, before, after }) => [
    { kind, side: before },
    { kind, side: after },
  ]);

/**
 * One JSON parameter for all the rows, not a bound parameter per value (#1209):
 * for 5,000 elements `createMany` took 1.4 s, and this takes 0.3 s. The names in the JSON are those of `ChangeItemData`; the columns
 * must match `ChangeItem` in schema.prisma. A side that is null is a null of the
 * column; a null inside a side stays JSON. A number is stored exactly, which
 * `createMany` does not do for one of 17 digits: its version had another hash.
 */
const insertItemsSql = (versionId: string, items: readonly ChangeItemData[]): Prisma.Sql => Prisma.sql`
  INSERT INTO change_items (
    id, version_id, kind, lineage_id, parent_lineage_id, element_id, key, previous_key, change, fields, before, after)
  SELECT
    r.id, ${versionId}::uuid, r.kind, r."lineageId", r."parentLineageId", r."elementId", r.key, r."previousKey", r.change, r.fields,
    r.before, r.after
  FROM json_to_recordset(${JSON.stringify(items.map((i) => ({ id: randomUUID(), ...i })))}::text::json) AS r(
    id uuid, kind text, "lineageId" uuid, "parentLineageId" uuid, "elementId" uuid, key text, "previousKey" text, change text,
    fields text[], before jsonb, after jsonb)`;

/**
 * Gives a recorded version a full copy, if it has none. Without `state` it is
 * rebuilt first. Throws `HistoryVersionNotFoundError`, or
 * `HistoryUnreadableError` when the state is not the one the version recorded.
 */
export async function storeFullCopy(tx: HistoryDb, subject: HistorySubject, version: number, state?: HistoryState): Promise<void> {
  const row = await versionRow(tx, subject, version);
  if (!row) throw new HistoryVersionNotFoundError(version);
  if (row.snapshot) return;
  const whole = state ?? (await rebuildUnchecked(tx, subject, version));
  if ((await stateHashYielding(whole)) !== row.stateHash) throw new HistoryUnreadableError(version, 'hash_differs');
  await tx.changeSnapshot.create({ data: { versionId: row.id, ...(await packState(whole)) } });
  const blobs = [...new Set([...row.blobHashes, ...blobHashesOf(whole.items.values())])].sort();
  if (blobs.length > row.blobHashes.length) await tx.changeVersion.update({ where: { id: row.id }, data: { blobHashes: blobs } });
}

/** Marks a version as one that retention keeps. */
export async function markVersion(
  tx: HistoryDb,
  subject: HistorySubject,
  version: number,
  marks: { beforeImport?: true; beforeRestore?: true; builtOntology?: true },
): Promise<void> {
  await tx.changeVersion.updateMany({ where: { ...subject, version }, data: marks });
}

/** Names a version, or with null takes its name away. False when no version changed: there is none, or it had no name. */
export async function setPin(
  tx: HistoryDb,
  subject: HistorySubject,
  version: number,
  pin: { name: string; userId: string } | null,
): Promise<boolean> {
  const { count } = await tx.changeVersion.updateMany({
    where: { ...subject, version, ...(pin ? {} : { pinnedAt: { not: null } }) },
    data: { pinName: pin?.name ?? null, pinnedByUserId: pin?.userId ?? null, pinnedAt: pin ? new Date() : null },
  });
  return count > 0;
}

// ---------------------------------------------------------------- context texts

/** Stores the texts that are not stored yet for this model. */
export async function putBlobs(tx: HistoryDb, semanticModelId: string, texts: readonly string[]): Promise<void> {
  const byHash = new Map(texts.map((text) => [blobHash(text), text]));
  if (byHash.size === 0) return;
  const stored = await tx.changeBlob.findMany({ where: { semanticModelId, sha256: { in: [...byHash.keys()] } }, select: { sha256: true } });
  for (const { sha256 } of stored) byHash.delete(sha256);
  for (const some of chunked([...byHash], BLOB_CHUNK)) {
    await tx.changeBlob.createMany({ data: some.map(([sha256, text]) => ({ semanticModelId, sha256, text })), skipDuplicates: true });
  }
}

/** The texts by their hash; one that is not stored is absent. */
export async function getBlobs(db: HistoryDb, semanticModelId: string, hashes: readonly string[]): Promise<Map<string, string>> {
  const rows = await db.changeBlob.findMany({ where: { semanticModelId, sha256: { in: [...new Set(hashes)] } }, select: { sha256: true, text: true } });
  return new Map(rows.map((r) => [r.sha256, r.text]));
}

// ---------------------------------------------------------------- retention

/**
 * Deletes versions with their items and full copies, and the context texts
 * that no version left names. The caller holds the lock of the subject and has
 * given a full copy to each version that stood on one of these.
 */
export async function deleteVersions(tx: HistoryDb, subject: HistorySubject, ids: readonly string[]): Promise<void> {
  for (const some of chunked(ids)) await tx.changeVersion.deleteMany({ where: { ...subject, id: { in: some } } });
  if (!('semanticModelId' in subject)) return;
  const stored = await tx.changeBlob.findMany({ where: { ...subject }, select: { id: true, sha256: true } });
  if (stored.length === 0) return;
  const naming = await tx.changeVersion.findMany({ where: { ...subject, blobHashes: { isEmpty: false } }, select: { blobHashes: true } });
  const named = new Set(naming.flatMap((v) => v.blobHashes));
  const unnamed = stored.filter((b) => !named.has(b.sha256)).map((b) => b.id);
  for (const some of chunked(unnamed)) await tx.changeBlob.deleteMany({ where: { id: { in: some } } });
}
