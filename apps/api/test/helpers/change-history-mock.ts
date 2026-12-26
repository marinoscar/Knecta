import { randomUUID } from 'crypto';
import { insertVersion } from '../../src/change-history/change-store';
import type { ChangeMeta, HistoryState, HistorySubject } from '../../src/change-history/change-types';
import { insertedChangeItems } from './change-history-tables';
import { prismaRow } from './prisma-row.helper';

const matchesNumber = (value: number, want: any): boolean =>
  want === undefined ||
  (typeof want === 'number'
    ? value === want
    : (want.lt === undefined || value < want.lt) && (want.gte === undefined || value >= want.gte) && (want.lte === undefined || value <= want.lte) && (want.gt === undefined || value > want.gt));

const selected = (row: any, select?: object) => (select ? Object.fromEntries(Object.keys(select).map((column) => [column, row[column]])) : row);

/**
 * The history tables of one subject in memory, behind the mocked Prisma client
 * (#1166). It knows only what the reads and `insertVersion` filter by: numbers,
 * element ids and names. A row has the columns that the query selects, and every
 * relation of a version whole. The filters of the list are not applied.
 */
export function historyTables(db: any, subject: HistorySubject) {
  const versions: any[] = [];

  const find = ({ where = {}, orderBy, skip = 0, take, select }: any) => {
    const found = versions.filter(
      (v) => matchesNumber(v.version, where.version) && (where.detailOmitted === undefined || v.detailOmitted === where.detailOmitted) && (!where.snapshot || v.snapshot),
    );
    if (orderBy?.version === 'desc') found.reverse();
    return found.slice(skip, take === undefined ? undefined : skip + take).map((row) => selected(row, select));
  };
  const affected = (i: any) => i.change === 'changed' && i.previousKey === null && i.fields.length === 1 && i.fields[0] === 'check_status';
  const findItems = ({ where, orderBy, skip = 0, take, select }: any) => {
    const found = versions
      .flatMap((v) => v.items.map((i: any) => ({ ...i, version: v })))
      .filter((i) => ['versionId', 'lineageId', 'elementId', 'kind', 'key'].every((c) => where[c] === undefined || where[c] === i[c]))
      .filter((i) => matchesNumber(i.version.version, where.version?.version))
      .filter((i) => (where.NOT ? !affected(i) : where.fields ? affected(i) : true));
    if (orderBy?.version?.version === 'desc') found.reverse();
    return found.slice(skip, take === undefined ? undefined : skip + take).map((row) => selected(row, select));
  };

  db.changeVersion.findFirst.mockImplementation(async (args: any) => find(args)[0] ?? null);
  db.changeVersion.findFirstOrThrow.mockImplementation(async (args: any) => find(args)[0] ?? Promise.reject(new Error('no such version')));
  db.changeVersion.updateMany.mockImplementation(async ({ where, data }: any) => {
    const found = versions.filter((v) => matchesNumber(v.version, where.version) && (!where.pinnedAt || v.pinnedAt));
    for (const row of found) {
      Object.assign(row, data);
      if ('pinnedByUserId' in data) row.pinnedByUser = data.pinnedByUserId && { id: data.pinnedByUserId, displayName: 'Lucía Herrera', providerDisplayName: null, email: 'lucia.herrera@example.test' };
    }
    return { count: found.length };
  });
  db.changeVersion.findMany.mockImplementation(async (args: any) => find(args));
  db.changeVersion.count.mockImplementation(async () => versions.length);
  db.changeVersion.create.mockImplementation(async ({ data }: any) => {
    const row = prismaRow('ChangeVersion', {
      beforeImport: false, beforeRestore: false, builtOntology: false, actorUser: null, pinnedByUser: null, ...data, id: randomUUID(), items: [], snapshot: null,
    });
    versions.push(row);
    return row;
  });
  db.changeItem.findFirst.mockImplementation(async (args: any) => findItems(args)[0] ?? null);
  db.changeItem.findMany.mockImplementation(async (args: any) => findItems(args));
  db.changeItem.count.mockImplementation(async (args: any) => findItems(args).length);
  db.$executeRaw.mockImplementation(async (query: any) => {
    for (const item of insertedChangeItems(query) ?? []) versions.find((v) => v.id === item.versionId).items.push(prismaRow('ChangeItem', item));
  });
  db.changeSnapshot.create.mockImplementation(async ({ data }: any) => {
    versions.find((v) => v.id === data.versionId).snapshot = data;
  });

  return {
    versions,
    /** Records the state after a write; the first one is a baseline. `row` sets other columns, such as a pin. */
    async record(after: HistoryState, before: HistoryState | null, meta: Partial<ChangeMeta> = {}, row: object = {}) {
      const version = versions.length + 1;
      await insertVersion(db, subject, { version, before, after, fullCopyEvery: 25, meta: { action: before ? 'element_edited' : 'baseline', actorUserId: null, ...meta } });
      Object.assign(versions[version - 1], row);
      return version;
    },
  };
}
