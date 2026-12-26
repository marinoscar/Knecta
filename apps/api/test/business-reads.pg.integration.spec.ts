/**
 * #713 against a real PostgreSQL: the reads that no longer load the whole
 * business layer (one concept, a page of concepts, search) answer what the
 * whole layer gives, on the three Ossie examples and on a layer with a
 * reference in every place one can stand.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It deletes what it creates.
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js test/business-reads.pg
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { readSemanticModelIndex, readValueTypeOwners } from '../src/ontologies/business/business-concept-reads';
import { indexSemanticModel } from '../src/ontologies/business/business-expressions';
import { BusinessOntologyReadService, type BusinessLayer } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessSearchService, SEARCH_PAGE_SIZE } from '../src/ontologies/business/business-search.service';
import type { BusinessSearchType } from '../src/ontologies/business/dto/business-search.dto';
import type { PrismaService } from '../src/prisma/prisma.service';
import { layerRows } from './helpers/business-concept-reads.fake';
import { expectReadsMatchLayer, ORDER_REFERRERS } from './helpers/business-reads.expectations';
import { buildCandidates, rankBusinessSearch, type NestedConceptRow } from './helpers/whole-layer-search';
import { makeReferenceLayer } from './fixtures/business-references.fixture';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;
const yaml = (f: string) => load(readFileSync(join(__dirname, 'fixtures/ossie', f), 'utf8')) as any;

describeIfDb('business reads without the whole layer on PostgreSQL (integration, #713)', () => {
  let prisma: PrismaClient;
  let db: PrismaService;
  let reader: BusinessOntologyReadService;
  const connectionId = randomUUID();

  async function store(layer: Pick<BusinessLayer, 'ontology' | 'document' | 'mappings'>): Promise<string> {
    const { id, semanticModel } = layer.ontology;
    const semanticModelId = randomUUID();
    await prisma.semanticModel.create({ data: { id: semanticModelId, name: `reads ${id}`, connectionId, databaseName: 'db', model: semanticModel as Prisma.InputJsonValue } });
    await prisma.ontology.create({ data: { id, name: `reads ${id}`, semanticModelId } });
    const rows = layerRows(id, layer.document.concepts, layer.mappings);
    const json = (list: Record<string, any>[]) => list.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'annotations' && v === null ? Prisma.DbNull : v]))) as any[];
    await prisma.ontologyConcept.createMany({ data: json(rows.concepts) });
    await prisma.ontologyConceptRelationship.createMany({ data: json(rows.relationships) });
    await prisma.ontologyConceptMapping.createMany({ data: json(rows.mappings) });
    return id;
  }

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
    db = prisma as unknown as PrismaService;
    reader = new BusinessOntologyReadService(db);
    await prisma.dataConnection.create({ data: { id: connectionId, name: 'reads-it', dbType: 'postgresql', host: 'localhost', port: 5432 } });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    // The foreign keys are ON DELETE RESTRICT: ontologies, then the model, then the connection
    await prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
    await prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
    await prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it('every concept of the layer with references in every place', async () => {
    const id = await store(makeReferenceLayer(randomUUID()));
    await expectReadsMatchLayer(reader, id);
    const order = await reader.getConcept(id, 'Order');
    expect(order.referencedBy).toEqual(ORDER_REFERRERS);
    expect(order.subtypes).toEqual(['WebOrder']);
  });

  it.each(['flights', 'people', 'sap_business_partner'])('every concept of the %s example', async (name) => {
    const id = await store({
      ontology: { id: randomUUID(), name, description: null, semanticModelName: name, semanticModel: yaml(`${name}.semantic_model.yaml`) },
      document: yaml(`${name}.ontology.yaml`),
      mappings: yaml(`${name}.mapping.yaml`).concept_mappings,
    });
    expect((await expectReadsMatchLayer(reader, id)).length).toBeGreaterThan(0);
  });

  it('reads the users of a value type shared by more entities than one page, in layer order (#732)', async () => {
    // Names run against layer order, so neither names nor ids can stand in for it
    const users = Array.from({ length: 450 }, (_, i) => ({
      name: `User${String(449 - i).padStart(3, '0')}`,
      type: 'EntityType' as const,
      relationships: [{ name: 'costs', roles: [{ concept: 'Money' }], verbalizes: ['{Money}'] }],
    }));
    const layer = makeReferenceLayer(randomUUID());
    const concepts = [{ name: 'Money', type: 'ValueType' as const }, ...users];
    const id = await store({ ...layer, document: { ...layer.document, concepts }, mappings: [] });
    const read = await reader.getConceptStatuses(id, ['Money'], await reader.getSemanticModelIndex(id));
    expect(read.get('Money')!.users.map((u) => u.name)).toEqual(users.map((u) => u.name));
    expect(await reader.getConceptOverview(id)).toEqual({ conceptCount: 451, domains: [] });
  });

  it('indexes the names of any stored semantic model as indexSemanticModel does', async () => {
    const layer = makeReferenceLayer(randomUUID());
    const id = await store({ ...layer, document: { ...layer.document, concepts: [] }, mappings: [] });
    const { semanticModelId } = await prisma.ontology.findUniqueOrThrow({ where: { id } });
    const models: Prisma.InputJsonValue[] = [
      layer.ontology.semanticModel as Prisma.InputJsonValue,
      {},
      [],
      'text',
      { semantic_model: [] },
      { semantic_model: { datasets: [{ name: 'not_a_list' }] } },
      { semantic_model: [null, 'x', { datasets: 'x' }, { datasets: [null, 3, { name: 4 }, { name: 'a', fields: 'x' }, { name: 'b', fields: [null, 'x', { name: 1 }, { name: 'F' }] }] }] },
      { datasets: [{ name: 'bare', fields: [{ name: 'id' }] }] },
      { datasets: [{ name: 'A', fields: [{ name: 'root' }] }], semantic_model: [{ datasets: [{ name: 'a', fields: [{ name: 'nested' }] }] }] },
    ];
    for (const model of models) {
      await prisma.semanticModel.update({ where: { id: semanticModelId! }, data: { model } });
      expect(await readSemanticModelIndex(db, id)).toEqual(indexSemanticModel(model));
    }
  });

  it('names the first entity in layer order whose attribute a value type is (#851)', async () => {
    const rel = (name: string, ...roles: string[]) => ({ name, roles: roles.map((concept) => ({ concept })), verbalizes: [name] });
    const layer = makeReferenceLayer(randomUUID());
    const concepts = [
      { name: 'Money', type: 'ValueType' as const, extends: ['Decimal'], relationships: [rel('in', 'Currency')] },
      { name: 'Invoice', type: 'EntityType' as const, relationships: [rel('billed_to', 'Customer'), rel('charges', 'Customer', 'Money')] },
      { name: 'Customer', type: 'EntityType' as const, relationships: [rel('owes', 'Money'), rel('named', 'Name')] },
      { name: 'Currency', type: 'ValueType' as const, extends: ['String'] },
      { name: 'Name', type: 'ValueType' as const, extends: ['String'] },
    ];
    const id = await store({ ...layer, document: { ...layer.document, concepts }, mappings: [] });
    const owners = await readValueTypeOwners(db, id, ['Money', 'Name', 'Currency', 'Unknown', "O'Hara"]);
    expect(Object.fromEntries(owners)).toEqual({ Money: 'Invoice', Name: 'Customer' });
    expect((await readValueTypeOwners(db, id, [])).size).toBe(0);
  });

  it('reads the display names of the attributes that fields are mapped to (#856)', async () => {
    const value = (name: string, display: string) => ({ name, type: 'ValueType' as const, extends: ['String'], annotations: { 'knecta:display_name': display } });
    const attribute = (name: string, concept: string, display?: string) => ({
      name, roles: [{ concept }], verbalizes: [`{Supplier} has {${concept}}`], ...(display ? { annotations: { 'knecta:display_name': display } } : {}),
    });
    const link = (relationship: string, concept: string, expression: string) => ({ relationship, object_mapping: { concept, expression } });
    const id = await store({
      ontology: { id: randomUUID(), name: 'names', description: null, semanticModelName: 'names', semanticModel: {} },
      document: {
        name: 'names',
        concepts: [
          {
            name: 'Supplier',
            type: 'EntityType',
            relationships: [
              attribute('legal_name', 'SupplierLegalName'),
              attribute('trade_name', 'SupplierTradeName', 'Trading as'),
              attribute('net_amount', 'Amount'),
              attribute('gross_amount', 'Amount'),
              attribute('rounded', 'SupplierRounded'),
              attribute('plain', 'String'),
            ],
          },
          { name: 'Buyer', type: 'EntityType', relationships: [attribute('buyer_name', 'BuyerName')] },
          value('SupplierLegalName', 'Registered name'),
          value('SupplierTradeName', 'Trade name'),
          value('Amount', 'Amount'),
          value('SupplierRounded', 'Rounded cost'),
          value('BuyerName', 'Buyer name'),
        ],
      } as any,
      mappings: [
        {
          concept: 'Supplier',
          link_mappings: [
            {
              object_mapping: { expression: 'suppliers.id' },
              children: [
                link('legal_name', 'SupplierLegalName', '"suppliers"."Legal_Name"'),
                link('Supplier.trade_name', 'SupplierTradeName', 'suppliers . trade_name'),
                link('net_amount', 'Amount', 'suppliers.net'),
                link('gross_amount', 'Amount', 'suppliers.gross'),
                link('rounded', 'SupplierRounded', 'ROUND(suppliers.cost)'),
                link('plain', 'String', 'suppliers.plain'),
              ],
            },
          ],
        },
        { concept: 'Buyer', link_mappings: [link('buyer_name', 'BuyerName', 'buyers.name')] },
      ],
    });
    // The attribute's own name wins; a shared value type, a computed field and a built-in type name nothing
    expect(Object.fromEntries(await reader.attributeDisplayNames(id, ['Suppliers']))).toEqual({
      'suppliers.legal_name': 'Registered name',
      'suppliers.trade_name': 'Trading as',
    });
    expect((await reader.attributeDisplayNames(id, ['suppliers', 'buyers'])).get('buyers.name')).toBe('Buyer name');
    expect((await reader.attributeDisplayNames(id, [])).size).toBe(0);
    expect((await reader.attributeDisplayNames(id, ['orders'])).size).toBe(0);
  });

  it('search over more than one page gives the ranking of the whole layer', async () => {
    const layer = makeReferenceLayer(randomUUID());
    const filler = Array.from({ length: SEARCH_PAGE_SIZE + 50 }, (_, i) => ({
      name: `Filler${i}`,
      type: 'EntityType' as const,
      description: `Text ${i}`,
      annotations: { 'knecta:display_name': `Order item ${i}`, 'knecta:synonyms': [`line ${i % 7}`] },
      relationships: [{ name: `part_of_${i}`, roles: [{ concept: 'Order' }], verbalizes: [`{Filler${i}} is part of {Order}`], requires: i % 50 === 0 ? ['Order.total > 0'] : [] }],
    }));
    const id = await store({ ...layer, document: { ...layer.document, concepts: [...layer.document.concepts, ...filler] } });
    const nested = (await prisma.ontologyConcept.findMany({ where: { ontologyId: id }, include: { relationships: true }, orderBy: [{ position: 'asc' }, { name: 'asc' }] })) as unknown as NestedConceptRow[];
    const service = new BusinessSearchService(db, { readTransaction: async () => [] } as any, { getEnabledProviders: () => [] } as any, {} as any);
    const all: BusinessSearchType[] = ['concept', 'relationship', 'rule'];
    for (const types of [all, ...all.map((t) => [t])]) {
      for (const q of ['order', 'sales order placed by customer', 'line 3', 'order item 2048', 'nothing here']) {
        for (const limit of [1, 20, 50]) {
          const { results } = await service.search(id, { q, types, limit });
          // The owner of a value type is read after the ranking (#851)
          expect(results.map(({ ownerConcept: _owner, ...r }) => r)).toEqual(rankBusinessSearch(q, buildCandidates(new Set(types), nested, [], []), [], limit));
        }
      }
    }
  });
});
