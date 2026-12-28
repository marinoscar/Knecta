import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { installConceptReads } from './business-concept-reads.fake';
import { insertedChangeItems } from './change-history-tables';
import { prismaRow } from './prisma-row.helper';

/**
 * In-memory stand-in for the four business layer tables on the shared Prisma
 * mock (BO.4). Supports only the query shapes BusinessOntologyService and
 * BusinessOntologyReadService use. `$transaction` runs the callback against
 * the mock itself (no rollback: the services validate before they write).
 */
export interface BusinessStore {
  ontologies: Map<string, any>;
  models: any[];
  concepts: any[];
  relationships: any[];
  mappings: any[];
  /** Change history (#1165): the versions of every layer, each with its `items` and its `snapshot` (null without a full copy). */
  versions: any[];
}

function normalize(data: Record<string, any>, current?: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v === Prisma.DbNull || v === Prisma.JsonNull) out[k] = null;
    else if (v && typeof v === 'object' && !Array.isArray(v) && 'increment' in v && Object.keys(v).length === 1) {
      out[k] = (current?.[k] ?? 0) + v.increment;
    } else out[k] = JSON.parse(JSON.stringify(v));
  }
  return out;
}

function matches(row: Record<string, any>, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && Array.isArray(cond.in)) return cond.in.includes(row[k]);
    return row[k] === cond;
  });
}

function table(rows: any[], defaults: () => Record<string, any>) {
  return {
    create: async ({ data }: any) => {
      const row = { id: randomUUID(), ...defaults(), createdAt: new Date(), updatedAt: new Date(), ...normalize(data) };
      rows.push(row);
      return { ...row };
    },
    createMany: async ({ data }: any) => {
      for (const d of data) rows.push({ id: randomUUID(), ...defaults(), createdAt: new Date(), updatedAt: new Date(), ...normalize(d) });
      return { count: data.length };
    },
    update: async ({ where, data }: any) => {
      const row = rows.find((r) => matches(r, where));
      if (!row) throw new Error('Record to update not found');
      Object.assign(row, normalize(data, row), { updatedAt: new Date() });
      return { ...row };
    },
    updateMany: async ({ where, data }: any) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const row of hit) Object.assign(row, normalize(data, row), { updatedAt: new Date() });
      return { count: hit.length };
    },
    deleteMany: async ({ where }: any) => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], where)) {
          rows.splice(i, 1);
          count++;
        }
      }
      return { count };
    },
    count: async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length,
    findMany: async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r })),
    findUnique: async ({ where }: any) => {
      const row = rows.find((r) => matches(r, where));
      return row ? { ...row } : null;
    },
  };
}

/** The history tables, for the queries of `change-store.ts` that a write of a layer makes; the SQL is covered by `business-history.pg`. */
function installHistory(prismaMock: any, store: BusinessStore): void {
  const fits = (value: any, cond: any) =>
    cond && typeof cond === 'object' && !Array.isArray(cond)
      ? (cond.in ? cond.in.includes(value) : true) && (!cond.notIn || !cond.notIn.includes(value)) && (cond.lte === undefined || value <= cond.lte) && (cond.gt === undefined || value > cond.gt) && (cond.gte === undefined || value >= cond.gte) && (!('not' in cond) || value !== cond.not) && (!('isNot' in cond) || value !== cond.isNot)
      : value === cond;
  const find = ({ ontologyId, ...where }: any) => store.versions.filter((v) => v.ontologyId === ontologyId && Object.entries(where).every(([k, cond]) => fits(v[k] ?? null, cond)));
  const versionOf = (id: string) => store.versions.find((v) => v.id === id);

  prismaMock.changeVersion.findFirst.mockImplementation(async ({ where, orderBy }: any) => {
    const sorted = find(where).sort((a, b) => a.version - b.version);
    return (orderBy?.version === 'desc' ? sorted.pop() : sorted[0]) ?? null;
  });
  prismaMock.changeVersion.findMany.mockImplementation(async ({ where, orderBy, take }: any) =>
    find(where).sort((a, b) => (orderBy?.version === 'desc' ? b.version - a.version : a.version - b.version)).slice(0, take),
  );
  prismaMock.changeVersion.count.mockImplementation(async ({ where }: any) => find(where).length);
  prismaMock.changeVersion.create.mockImplementation(async ({ data }: any) => {
    const row = {
      ...prismaRow('ChangeVersion', { id: randomUUID(), beforeImport: false, beforeRestore: false, builtOntology: false, actorUser: null, pinnedByUser: null, createdAt: new Date(), ...data }),
      listOrder: data.listOrder === Prisma.DbNull ? null : data.listOrder,
      items: [],
      snapshot: null,
    };
    store.versions.push(row);
    return row;
  });
  prismaMock.changeVersion.updateMany.mockImplementation(async ({ where, data }: any) => ({ count: find(where).map((v) => Object.assign(v, data)).length }));
  const findItems = ({ where: { version, ...where } }: any) =>
    find(version).flatMap((v) => v.items.filter((i: any) => Object.entries(where).every(([k, cond]) => fits(i[k], cond))).map((i: any) => ({ ...i, version: { version: v.version, action: v.action } })));
  prismaMock.changeItem.findMany.mockImplementation(async (args: any) => findItems(args));
  prismaMock.changeItem.findFirst.mockImplementation(async (args: any) => findItems(args)[0] ?? null);
  prismaMock.changeSnapshot.create.mockImplementation(async ({ data }: any) => (versionOf(data.versionId).snapshot = data));
}

export function installBusinessStore(prismaMock: any): BusinessStore {
  const store: BusinessStore = { ontologies: new Map(), models: [], concepts: [], relationships: [], mappings: [], versions: [] };

  const install = (delegate: any, impl: Record<string, (...args: any[]) => any>) => {
    for (const [name, fn] of Object.entries(impl)) delegate[name].mockImplementation(fn);
  };

  prismaMock.ontology.findUnique.mockImplementation(async ({ where }: any) => {
    const o = store.ontologies.get(where.id);
    return o ? JSON.parse(JSON.stringify(o)) : null;
  });

  const models = table(store.models, () => ({ version: 1, specVersion: '0.3.0.dev0', requires: [] }));
  install(prismaMock.ontologyBusinessModel, { ...models, findUniqueOrThrow: models.findUnique } as any);

  const concepts = table(store.concepts, () => ({ version: 1, position: 0, origin: 'user', reviewStatus: 'draft' }));
  install(prismaMock.ontologyConcept, {
    ...concepts,
    deleteMany: async ({ where }: any) => {
      const ids = store.concepts.filter((c) => matches(c, where)).map((c) => c.id);
      // ON DELETE CASCADE
      for (const list of [store.relationships, store.mappings]) {
        for (let i = list.length - 1; i >= 0; i--) if (ids.includes(list[i].conceptId)) list.splice(i, 1);
      }
      return concepts.deleteMany({ where });
    },
    /** `groupBy({ by, where, _count, _min: { position } })`, the shapes getDomains (SMQ.20) and getConceptOverview (#732) use. */
    groupBy: async ({ by, where }: any) => {
      const groups = new Map<string, any>();
      for (const c of store.concepts.filter((x) => matches(x, where))) {
        const key = JSON.stringify(by.map((k: string) => c[k] ?? null));
        const g = groups.get(key) ?? { ...Object.fromEntries(by.map((k: string) => [k, c[k] ?? null])), _count: { _all: 0 }, _min: { position: c.position } };
        g._count._all += 1;
        g._min.position = Math.min(g._min.position, c.position);
        groups.set(key, g);
      }
      return [...groups.values()];
    },
    findMany: async ({ where, include }: any) => {
      return store.concepts
        .filter((c) => matches(c, where))
        .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
        .map((c) => {
          const row: any = JSON.parse(JSON.stringify(c));
          row.updatedAt = c.updatedAt;
          if (include?.relationships) row.relationships = store.relationships.filter((r) => r.conceptId === c.id).map((r) => ({ ...r }));
          if (include?.mapping) {
            const m = store.mappings.find((x) => x.conceptId === c.id);
            row.mapping = m ? { ...m } : null;
          }
          return row;
        });
    },
  });
  install(prismaMock.ontologyConceptRelationship, table(store.relationships, () => ({ roles: [], derivedBy: [], requires: [], position: 0 })));
  install(prismaMock.ontologyConceptMapping, table(store.mappings, () => ({ objectMappings: [], linkMappings: [] })));

  // The bulk inserts of BusinessOntologyService (#712): the table, the JSON batch and the
  // values given once per batch. The SQL itself is covered by the *.pg.integration specs.
  prismaMock.$executeRaw.mockImplementation(async (query: Prisma.Sql) => {
    const items = insertedChangeItems(query);
    if (items) {
      for (const item of items) store.versions.find((v) => v.id === item.versionId).items.push(item);
      return items.length;
    }
    const insert = /INSERT INTO (ontology_concepts|ontology_concept_relationships|ontology_concept_mappings) \(/.exec(query.sql ?? '');
    if (!insert) return 0;
    const isBatch = (v: unknown) => typeof v === 'string' && v.startsWith('[');
    const rows = JSON.parse(query.values.find(isBatch) as string);
    const [ontologyId, ...rest] = query.values.filter((v) => !isBatch(v));
    const userId = rest[rest.length - 1] ?? null;
    const [delegate, extra] =
      insert[1] === 'ontology_concepts'
        ? [prismaMock.ontologyConcept, { origin: rest[0], reviewStatus: rest[1], version: 1 }]
        : [insert[1] === 'ontology_concept_relationships' ? prismaMock.ontologyConceptRelationship : prismaMock.ontologyConceptMapping, {}];
    const data = rows.map((r: any) => ({ ...extra, ...r, ontologyId, createdByUserId: userId, updatedByUserId: userId }));
    return (await delegate.createMany({ data })).count;
  });
  installConceptReads(prismaMock, store);
  installHistory(prismaMock, store);
  prismaMock.$transaction.mockImplementation(async (arg: any) => (typeof arg === 'function' ? arg(prismaMock) : Promise.all(arg)));
  prismaMock.auditEvent.create.mockResolvedValue({});
  return store;
}
