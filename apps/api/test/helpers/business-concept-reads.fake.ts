import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { mockDeep } from 'jest-mock-extended';
import { BusinessOntologyReadService, type BusinessLayer } from '../../src/ontologies/business/business-ontology-read.service';
import { conceptMappingToRow, conceptToRow } from '../../src/ontologies/business/business-rows';
import type { ConceptDocument, ConceptMapping } from '../../src/ontologies/business/business.types';
import { installBusinessStore, type BusinessStore } from './business-store.fake';

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if (Array.isArray(cond.in)) return cond.in.includes(row[k]);
      if ('has' in cond) return (row[k] ?? []).includes(cond.has);
      if (Array.isArray(cond.hasSome)) return cond.hasSome.some((v: unknown) => (row[k] ?? []).includes(v));
      if ('gt' in cond) return row[k] > cond.gt;
      throw new Error(`condition not supported by the fake: ${k} ${JSON.stringify(cond)}`);
    }
    return row[k] === cond;
  });
}

const compare = (a: any, b: any) => (a < b ? -1 : a > b ? 1 : 0);

/** `findMany` with where, select, include, orderBy, skip and take, as the single-concept reads and the search use it. */
export function fakeFindMany(rows: () => Row[], include: (row: Row, wanted: Row) => Row = () => ({})) {
  return async (args: any = {}) => {
    const order: Row[] = Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [{ position: 'asc' }, { name: 'asc' }];
    const keys = order.map((o) => Object.keys(o)[0]);
    const hit = rows()
      .filter((r) => matches(r, args.where))
      .sort((a, b) => keys.reduce((c, k) => c || compare(a[k], b[k]), 0));
    const skip = args.skip ?? 0;
    return hit.slice(skip, args.take === undefined ? undefined : skip + args.take).map((r) => {
      if (args.select) return structuredClone(Object.fromEntries(Object.keys(args.select).map((k) => [k, r[k] ?? null])));
      return structuredClone({ ...r, ...include(r, args.include ?? {}) });
    });
  };
}

/**
 * The reads of `business-concept-reads.ts` (#713) over the in-memory store.
 * The raw queries only narrow down candidates, so the fake returns every row
 * and leaves the decision to the code; the SQL itself is covered by
 * `test/business-reads.pg.integration.spec.ts`.
 */
export function installConceptReads(prismaMock: any, store: BusinessStore): void {
  const byPosition = <T extends Row>(rows: T[]) => [...rows].sort((a, b) => compare(a.position ?? 0, b.position ?? 0));
  prismaMock.ontologyConcept.findMany.mockImplementation(
    fakeFindMany(
      () => store.concepts,
      (c, wanted) => ({
        ...(wanted.relationships ? { relationships: byPosition(store.relationships.filter((r) => r.conceptId === c.id)) } : {}),
        ...(wanted.mapping ? { mapping: store.mappings.find((m) => m.conceptId === c.id) ?? null } : {}),
      }),
    ),
  );
  prismaMock.ontologyConceptRelationship.findMany.mockImplementation(fakeFindMany(() => store.relationships));

  prismaMock.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ontologyId: string) => {
    const sql = strings.join('?');
    const names = new Map(store.concepts.map((c) => [c.id, c.name]));
    const of = (rows: Row[]) => rows.filter((r) => r.ontologyId === ontologyId);
    // The lock of a model that is not being deleted (#826)
    if (sql.includes('FROM semantic_models') && sql.includes('FOR KEY SHARE')) return [{ status: 'ready' }];
    if (sql.includes('semantic_models')) {
      const model = store.ontologies.get(ontologyId)?.semanticModel?.model;
      const lists = [...(model?.semantic_model ?? []).map((d: any) => d.datasets), model?.datasets].filter(Array.isArray);
      if (lists.length === 0 && !Array.isArray(model?.semantic_model)) return [];
      const datasets = lists.flat().map((d: any) => ({ name: d.name, fields: (d.fields ?? []).map((f: any) => f.name) }));
      return structuredClone([...datasets, { name: null, fields: null }]);
    }
    const arrays = (r: Row) => ({ derivedBy: r.derivedBy ?? [], requires: r.requires ?? [] });
    if (sql.includes('FROM ontology_concept_relationships')) {
      return structuredClone(of(store.relationships).map((r) => ({ owner: names.get(r.conceptId), name: r.name, roles: r.roles, verbalizes: r.verbalizes, ...arrays(r) })));
    }
    if (sql.includes('FROM ontology_concept_mappings')) {
      return structuredClone(of(store.mappings).map((m) => ({ owner: names.get(m.conceptId), objectMappings: m.objectMappings, linkMappings: m.linkMappings })));
    }
    if (sql.includes('FROM ontology_concepts')) return structuredClone(of(store.concepts).map((c) => ({ owner: c.name, ...arrays(c) })));
    // The lock of a write: no ontology of the fake is being deleted unless its row says so
    if (sql.includes('FROM ontologies') && sql.includes('FOR SHARE')) return [{ status: store.ontologies.get(ontologyId)?.status ?? 'ready' }];
    throw new Error(`raw query not supported by the fake: ${sql}`);
  });
}

/** The rows of a business layer, as the write service stores them. Ids are random, so id order is not layer order. */
export function layerRows(ontologyId: string, documents: ConceptDocument[], mappings: ConceptMapping[]) {
  const concepts: Row[] = [];
  const relationships: Row[] = [];
  documents.forEach((document, position) => {
    const id = randomUUID();
    const row = conceptToRow(document);
    concepts.push({ id, ontologyId, ...row.concept, position, version: position + 1, origin: 'seeded', reviewStatus: 'draft', updatedAt: new Date('2026-12-01T00:00:00Z') });
    for (const r of row.relationships) relationships.push({ id: randomUUID(), conceptId: id, ontologyId, ...r });
  });
  const idOf = new Map(concepts.map((c) => [c.name, c.id]));
  const mappingRows = mappings.map((m) => ({ id: randomUUID(), conceptId: idOf.get(m.concept), ontologyId, ...conceptMappingToRow(m) }));
  return { concepts, relationships, mappings: mappingRows };
}

/** Fill the store with a layer given as documents, mappings and a semantic model. */
export function fillStore(store: BusinessStore, layer: Pick<BusinessLayer, 'ontology' | 'document' | 'mappings'>): void {
  const { id, name, description, semanticModel, semanticModelName } = layer.ontology;
  store.ontologies.set(id, { id, name, description, status: 'ready', semanticModel: { name: semanticModelName, model: semanticModel } });
  const rows = layerRows(id, layer.document.concepts, layer.mappings);
  store.concepts.push(...rows.concepts);
  store.relationships.push(...rows.relationships);
  store.mappings.push(...rows.mappings);
}

/** The real read service over the rows of a layer built in a spec (#732). */
export function readerOverLayer(layer: Pick<BusinessLayer, 'ontology' | 'document' | 'concepts'>): BusinessOntologyReadService {
  const prisma = mockDeep<PrismaClient>() as any;
  const store = installBusinessStore(prisma);
  fillStore(store, {
    ontology: layer.ontology,
    document: { ...layer.document, concepts: layer.concepts.map((c) => c.document) },
    mappings: layer.concepts.flatMap((c) => (c.mapping ? [c.mapping] : [])),
  });
  const origins = new Map(layer.concepts.map((c) => [c.name, c.origin]));
  for (const c of store.concepts) c.origin = origins.get(c.name) ?? c.origin;
  return new BusinessOntologyReadService(prisma);
}
