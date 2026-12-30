/**
 * Change history (CH.5, #1166): the reads behind the API, over the tables of
 * both layers. Reads only, and no log line: the rows hold descriptions,
 * expressions, query text and context.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { HistoryUnreadableError, HistoryVersionNotFoundError, loadState, type HistoryDb } from './change-store';
import {
  emptyState,
  type ChangeAction,
  type ChangedField,
  type ChangeItemData,
  type ChangeSummary,
  type ElementSide,
  type HistoryItem,
  type HistoryItemKind,
  type HistoryState,
  type HistorySubject,
} from './change-types';
import { diffStates } from './diff';
import { ACTIONS_OF_TYPE, type HistoryElementsQuery, type HistoryListQuery } from './history-query';
import { inViewOrder, ITEM_SELECT, itemOfRow, personOf, VERSION_SELECT, type HistoryEntryView, type HistoryPerson, type VersionRow } from './history-view';

export type HistoryReadDb = HistoryDb & Pick<PrismaClient, '$queryRaw'>;

type Page = Pick<HistoryElementsQuery, 'page' | 'pageSize'>;
const skipOf = ({ page, pageSize }: Page) => (page - 1) * pageSize;

/** The subject has no such element, now or in what is kept of its history. */
export class HistoryElementNotFoundError extends Error {
  constructor() {
    super('Change history: element not found');
    this.name = 'HistoryElementNotFoundError';
  }
}

// ---------------------------------------------------------------- versions

/** `%` and `_` are a part of a name here, not a pattern. */
const literal = (text: string) => text.replace(/[\\%_]/g, '\\$&');

function whereOf(subject: HistorySubject, { userId, type, from, to, q }: HistoryListQuery): Prisma.ChangeVersionWhereInput {
  const contains = q === undefined ? null : ({ contains: literal(q), mode: 'insensitive' } as const);
  return {
    ...subject,
    ...(userId ? { actorUserId: userId } : {}),
    ...(type === 'pinned' ? { pinnedAt: { not: null } } : type ? { action: { in: [...ACTIONS_OF_TYPE[type]] } } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
    ...(contains ? { items: { some: { OR: [{ key: contains }, { previousKey: contains }] } } } : {}),
  };
}

export async function listVersions(
  db: HistoryReadDb,
  subject: HistorySubject,
  query: HistoryListQuery,
): Promise<{ rows: VersionRow[]; total: number }> {
  const where = whereOf(subject, query);
  const [rows, total] = await Promise.all([
    db.changeVersion.findMany({ where, orderBy: { version: 'desc' }, skip: skipOf(query), take: query.pageSize, select: VERSION_SELECT }),
    db.changeVersion.count({ where }),
  ]);
  return { rows, total };
}

const START_SELECT = { version: true, action: true, createdAt: true, actorUser: VERSION_SELECT.actorUser } satisfies Prisma.ChangeVersionSelect;
type StartRow = Prisma.ChangeVersionGetPayload<{ select: typeof START_SELECT }>;

const ownerOf = (subject: HistorySubject) =>
  'semanticModelId' in subject
    ? { column: Prisma.sql`semantic_model_id`, id: Prisma.sql`${subject.semanticModelId}::uuid` }
    : { column: Prisma.sql`ontology_id`, id: Prisma.sql`${subject.ontologyId}::uuid` };

/**
 * Where the history starts: the oldest version after which no number is
 * missing. Retention also keeps single versions behind it (a pinned one), and
 * nothing tells what happened between them. Null without history.
 */
export async function historyStart(db: HistoryReadDb, subject: HistorySubject): Promise<StartRow | null> {
  const [oldest, newest, count] = await Promise.all([
    db.changeVersion.findFirst({ where: { ...subject }, orderBy: { version: 'asc' }, select: START_SELECT }),
    db.changeVersion.findFirst({ where: { ...subject }, orderBy: { version: 'desc' }, select: { version: true } }),
    db.changeVersion.count({ where: { ...subject } }),
  ]);
  if (!oldest || !newest || newest.version - oldest.version + 1 === count) return oldest;
  const { column, id } = ownerOf(subject);
  const [start] = await db.$queryRaw<{ version: number | null }[]>`
    SELECT max(v.version) AS version
    FROM change_versions v
    WHERE v.${column} = ${id}
      AND NOT EXISTS (SELECT 1 FROM change_versions p WHERE p.${column} = ${id} AND p.version = v.version - 1)`;
  return db.changeVersion.findFirst({ where: { ...subject, version: start?.version ?? oldest.version }, select: START_SELECT });
}

export interface HistoryStats {
  versions: number;
  semanticModels: number;
  ontologies: number;
  bytes: number;
  pinnedVersions: number;
}

/** What all history takes: `bytes` is the size of the four tables with their indexes. */
export async function readHistoryStats(db: Pick<PrismaClient, '$queryRaw'>): Promise<HistoryStats> {
  const [stats] = await db.$queryRaw<HistoryStats[]>`
    SELECT count(*)::float8 AS versions,
      count(DISTINCT semantic_model_id)::float8 AS "semanticModels",
      count(DISTINCT ontology_id)::float8 AS ontologies,
      count(pinned_at)::float8 AS "pinnedVersions",
      (SELECT sum(pg_total_relation_size(name::regclass)) FROM unnest(ARRAY['change_versions', 'change_items', 'change_snapshots', 'change_blobs']) AS t(name))::float8 AS bytes
    FROM change_versions`;
  return stats;
}

export const hasHistory = async (db: HistoryDb, subject: HistorySubject): Promise<boolean> =>
  (await db.changeVersion.findFirst({ where: { ...subject }, select: { id: true } })) !== null;

/** Whether a version lists this element. One that is in the first version only is in no list. */
export const hasElement = async (db: HistoryDb, subject: HistorySubject, lineageId: string): Promise<boolean> =>
  (await db.changeItem.findFirst({ where: { lineageId, version: { ...subject } }, select: { id: true } })) !== null;

/** What a restore of the whole subject undoes: the versions after one, newest first, and how many there are (CH.8). */
export async function versionsAfter(db: HistoryDb, subject: HistorySubject, version: number, take: number): Promise<{ rows: VersionRow[]; total: number }> {
  const where = { ...subject, version: { gt: version } };
  const [rows, total] = await Promise.all([
    db.changeVersion.findMany({ where, orderBy: { version: 'desc' }, take, select: VERSION_SELECT }),
    db.changeVersion.count({ where }),
  ]);
  return { rows, total };
}

/** Everyone who made a version, by name. */
export async function listAuthors(db: HistoryReadDb, subject: HistorySubject): Promise<HistoryPerson[]> {
  const made = await db.changeVersion.findMany({
    where: { ...subject, actorUserId: { not: null } },
    distinct: ['actorUserId'],
    select: { actorUser: VERSION_SELECT.actorUser },
  });
  const name = (p: HistoryPerson) => p.displayName ?? '';
  return made.flatMap((v) => personOf(v.actorUser) ?? []).sort((a, b) => name(a).localeCompare(name(b), 'en') || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- elements of a version

export interface ElementsPage {
  items: ChangeItemData[];
  total: number;
}

const pageOfItems = (items: readonly ChangeItemData[], query: Page): ElementsPage => ({
  items: inViewOrder(items).slice(skipOf(query), skipOf(query) + query.pageSize),
  total: items.length,
});

/** One version with a page of its elements; the states are read only when it does not list them. */
export async function readVersion(
  db: HistoryReadDb,
  subject: HistorySubject,
  version: number,
  query: Page,
): Promise<{ row: VersionRow; previousVersion: number | null } & ElementsPage> {
  const [row, previous] = await Promise.all([
    db.changeVersion.findFirst({ where: { ...subject, version }, select: VERSION_SELECT }),
    db.changeVersion.findFirst({ where: { ...subject, version: { lt: version } }, orderBy: { version: 'desc' }, select: { version: true } }),
  ]);
  if (!row) throw new HistoryVersionNotFoundError(version);
  const previousVersion = previous?.version ?? null;
  const page = row.detailOmitted ? pageOfItems(await omittedItems(db, subject, row, previousVersion), query) : await listedItems(db, row, query);
  return { row, previousVersion, ...page };
}

/** What `isAffectedOnly` tells of an item. */
const AFFECTED: Prisma.ChangeItemWhereInput = { change: 'changed', previousKey: null, fields: { equals: ['check_status'] } };

async function listedItems(db: HistoryReadDb, row: VersionRow, query: Page): Promise<ElementsPage> {
  const { counts } = row.summary as unknown as ChangeSummary;
  const changed = row.itemCount - Object.values(counts).reduce((sum, c) => sum + c.affected, 0);
  const skip = skipOf(query);
  const read = (where: Prisma.ChangeItemWhereInput, skipped: number, take: number) =>
    take <= 0
      ? []
      : db.changeItem.findMany({
          where: { versionId: row.id, ...where },
          orderBy: [{ kind: 'asc' }, { key: 'asc' }, { lineageId: 'asc' }],
          skip: skipped,
          take,
          select: ITEM_SELECT,
        });
  const ofChanged = Math.min(query.pageSize, Math.max(0, changed - skip));
  const [first, then] = await Promise.all([
    read({ NOT: AFFECTED }, skip, ofChanged),
    read(AFFECTED, Math.max(0, skip - changed), Math.min(query.pageSize - ofChanged, row.itemCount - Math.max(skip, changed))),
  ]);
  return { items: [...first, ...then].map(itemOfRow), total: row.itemCount };
}

/** The elements of a version that touched too many to list: the version before it compared with it. */
async function omittedItems(db: HistoryReadDb, subject: HistorySubject, row: VersionRow, previous: number | null): Promise<ChangeItemData[]> {
  const first = previous === null && (row.version === 1 || row.action === 'created');
  // Another version than the one just before it (that one is gone) would be another comparison
  if (previous === null ? !first : previous !== row.version - 1) throw new HistoryUnreadableError(row.version, 'no_full_copy');
  const before = previous === null ? emptyState() : await loadState(db, subject, previous);
  const { items } = diffStates(before, await loadState(db, subject, row.version));
  if (!row.untrackedBefore && items.length !== row.itemCount) throw new HistoryUnreadableError(row.version, 'no_full_copy');
  return items;
}

/** What differs between two versions, in the direction asked for. */
export async function compareVersions(
  db: HistoryReadDb,
  subject: HistorySubject,
  { from, to, ...query }: Page & { from: number; to: number },
): Promise<ElementsPage & Pick<ChangeSummary, 'counts' | 'contextChange'>> {
  // One after the other: each state can be large
  const before = await loadState(db, subject, from);
  const { items, summary } = diffStates(before, from === to ? before : await loadState(db, subject, to));
  const { counts, contextChange } = summary;
  return { ...pageOfItems(items, query), counts, ...(contextChange ? { contextChange } : {}) };
}

// ---------------------------------------------------------------- one element

export const MAX_OMITTED_VERSIONS = 100;

export interface Timeline extends Page {
  lineageId: string;
  kind: HistoryItemKind;
  key: string;
  exists: boolean;
  omittedVersions: number[];
  items: HistoryEntryView[];
  total: number;
}

/** Versions kept alone behind the start in which an element that no version lists is looked for, the newest ones. */
const MAX_KEPT_ALONE = 20;

/**
 * The versions that changed an element, newest first. One that was there when
 * the history starts has an entry more at that version: how it was then. What
 * versions kept alone behind the start changed comes after it.
 */
export async function readTimeline(db: HistoryReadDb, subject: HistorySubject, lineageId: string, query: Page): Promise<Timeline> {
  const start = await historyStart(db, subject);
  if (!start) throw new HistoryElementNotFoundError();
  const since = { lineageId, version: { ...subject, version: { gte: start.version } } };
  const behind = { lineageId, version: { ...subject, version: { lt: start.version } } };
  const ends = { kind: true, key: true, change: true, version: { select: { version: true } } } satisfies Prisma.ChangeItemSelect;
  const [listed, listedBehind, newest, oldest, newestBehind, omitted] = await Promise.all([
    db.changeItem.count({ where: since }),
    db.changeItem.count({ where: behind }),
    db.changeItem.findFirst({ where: since, orderBy: { version: { version: 'desc' } }, select: ends }),
    db.changeItem.findFirst({ where: since, orderBy: { version: { version: 'asc' } }, select: ends }),
    db.changeItem.findFirst({ where: behind, orderBy: { version: { version: 'desc' } }, select: ends }),
    db.changeVersion.findMany({
      where: { ...subject, detailOmitted: true },
      orderBy: { version: 'desc' },
      take: MAX_OMITTED_VERSIONS,
      select: { version: true },
    }),
  ]);

  let atStart: HistoryItem | undefined;
  if (!oldest || (oldest.change !== 'added' && oldest.version.version > start.version)) {
    atStart = (await loadState(db, subject, start.version)).items.get(lineageId);
  }
  // What a version that lists nothing did to the element shows only in the state after it
  let now: HistoryItem | undefined;
  const unseen = (omitted[0]?.version ?? 0) > (newest?.version.version ?? start.version);
  if (unseen) {
    const last = await db.changeVersion.findFirst({ where: { ...subject }, orderBy: { version: 'desc' }, select: { version: true } });
    now = (await loadState(db, subject, last!.version)).items.get(lineageId);
  }
  const alone = now ?? newest ?? atStart ?? newestBehind ? null : await keptAlone(db, subject, start.version, lineageId);
  const known = now ?? newest ?? atStart ?? newestBehind ?? alone?.item;
  if (!known) throw new HistoryElementNotFoundError();

  const items: HistoryEntryView[] = [];
  let skip = skipOf(query);
  const addListed = async (where: Prisma.ChangeItemWhereInput, count: number) => {
    const take = query.pageSize - items.length;
    if (take > 0 && skip < count) {
      const rows = await db.changeItem.findMany({
        where,
        orderBy: { version: { version: 'desc' } },
        skip,
        take,
        select: { ...ITEM_SELECT, version: { select: START_SELECT } },
      });
      for (const { version, ...row } of rows) {
        const { key, previousKey, change, fields, after } = itemOfRow(row);
        items.push({ ...entryOf(version), key, previousKey, change, fields, after });
      }
    }
    skip = Math.max(0, skip - count);
  };
  const addState = (version: StartRow, item: HistoryItem) => {
    if (skip > 0) skip -= 1;
    else if (items.length < query.pageSize) {
      items.push({ ...entryOf(version), key: item.key, previousKey: null, change: 'unchanged', fields: [] as ChangedField[], after: item.side });
    }
  };
  await addListed(since, listed);
  if (atStart) addState(start, atStart);
  await addListed(behind, listedBehind);
  if (alone) addState(alone.version, alone.item);
  return {
    lineageId,
    kind: known.kind as HistoryItemKind,
    key: known.key,
    exists: unseen ? now !== undefined : newest ? newest.change !== 'removed' : atStart !== undefined,
    omittedVersions: omitted.map((v) => v.version),
    page: query.page,
    pageSize: query.pageSize,
    items,
    total: listed + (atStart ? 1 : 0) + listedBehind + (alone ? 1 : 0),
  };
}

/** The newest version behind the start whose state has the element. */
async function keptAlone(db: HistoryReadDb, subject: HistorySubject, start: number, lineageId: string): Promise<{ version: StartRow; item: HistoryItem } | null> {
  const versions = await db.changeVersion.findMany({
    where: { ...subject, version: { lt: start } },
    orderBy: { version: 'desc' },
    take: MAX_KEPT_ALONE,
    select: START_SELECT,
  });
  for (const version of versions) {
    const item = (await loadState(db, subject, version.version)).items.get(lineageId);
    if (item) return { version, item };
  }
  return null;
}

const entryOf = ({ version, action, createdAt, actorUser }: StartRow) => ({
  version,
  action: action as ChangeAction,
  createdAt,
  actor: personOf(actorUser),
});

/** The lineage of the last change of an element, found by its row id or by its kind and name; null when no version lists it. */
export async function lineageOfItem(db: HistoryDb, subject: HistorySubject, by: { elementId: string } | { kind: HistoryItemKind; key: string }): Promise<string | null> {
  const found = await db.changeItem.findFirst({
    where: { ...by, version: { ...subject } },
    orderBy: { version: { version: 'desc' } },
    select: { lineageId: true },
  });
  return found?.lineageId ?? null;
}

type NewestItem = Pick<ChangeItemData, 'key' | 'elementId' | 'change'>;

/** The last change of each element that a version lists. */
export async function newestItems(
  db: HistoryReadDb,
  subject: HistorySubject,
  lineageIds: readonly string[],
): Promise<Map<string, NewestItem>> {
  if (lineageIds.length === 0) return new Map();
  const { column, id } = ownerOf(subject);
  const rows = await db.$queryRaw<(NewestItem & { lineageId: string })[]>`
    SELECT DISTINCT ON (i.lineage_id) i.lineage_id AS "lineageId", i.key, i.element_id AS "elementId", i.change
    FROM change_items i
    JOIN change_versions v ON v.id = i.version_id
    WHERE i.lineage_id = ANY(${[...new Set(lineageIds)]}::uuid[]) AND v.${column} = ${id}
    ORDER BY i.lineage_id, v.version DESC`;
  return new Map(rows.map(({ lineageId, ...row }) => [lineageId, row]));
}

/** The newest state recorded; empty without history. */
export async function readLatestState(db: HistoryDb, subject: HistorySubject): Promise<HistoryState> {
  const last = await db.changeVersion.findFirst({ where: { ...subject }, orderBy: { version: 'desc' }, select: { version: true } });
  return last ? loadState(db, subject, last.version) : emptyState();
}

// ---------------------------------------------------------------- context texts

/** Characters of a context text that a read answers. */
export const MAX_CONTEXT_CHARACTERS = 20_000;

/** The fragments of context parts with their text, which history keeps apart from them. */
export async function contextTexts(
  db: HistoryReadDb,
  semanticModelId: string,
  sides: readonly (ElementSide | null)[],
): Promise<(side: ElementSide | null) => ElementSide | null> {
  const hashes = [...new Set(sides.flatMap((s) => (typeof s?.fragment?.blob === 'string' ? [s.fragment.blob] : [])))];
  if (hashes.length === 0) return (side) => side;
  const rows = await db.$queryRaw<{ sha256: string; text: string; length: number }[]>`
    SELECT sha256, left(text, ${MAX_CONTEXT_CHARACTERS}::int) AS text, char_length(text) AS length
    FROM change_blobs
    WHERE semantic_model_id = ${semanticModelId}::uuid AND sha256 IN (${Prisma.join(hashes)})`;
  const texts = new Map(rows.map((r) => [r.sha256, r]));
  return (side) => {
    if (!side?.fragment) return side;
    const found = texts.get(side.fragment.blob as string);
    return {
      ...side,
      fragment: {
        ...side.fragment,
        text: found?.text ?? null,
        textLength: found?.length ?? null,
        textTruncated: found ? found.length > MAX_CONTEXT_CHARACTERS : false,
      },
    };
  };
}
