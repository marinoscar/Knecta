/**
 * BF.6 (#1233) against a real PostgreSQL: the attributes a question may name
 * are read with their mapping status, and `metadata.dataGaps` is added in one
 * statement that undoes no other write of the message.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It deletes what it creates.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { DataGapsService } from '../src/data-agent/agent/partial-answer/data-gaps.service';
import type { NeededConcepts } from '../src/data-agent/agent/partial-answer/partial-answer';
import type { ConceptDocument, ConceptMappingDocument } from '../src/ontologies/business/business.types';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { layerRows } from './helpers/business-concept-reads.fake';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const knecta = (display_name: string, ...synonyms: string[]) => ({ 'knecta:display_name': display_name, ...(synonyms.length ? { 'knecta:synonyms': synonyms } : {}) });
const has = (name: string, role: string, over: object = {}) => ({ name, roles: [{ concept: role }], verbalizes: [`{Concept} ${name} {${role}}`], ...over });
const value = (name: string, over: object = {}) => ({ name, type: 'ValueType', extends: ['String'], ...over });

const CONCEPTS = [
  {
    name: 'Supplier',
    type: 'EntityType',
    annotations: knecta('Supplier', 'vendor'),
    relationships: [
      has('has_name', 'SupplierName'),
      has('risk_level', 'RiskLevel', { description: 'How likely a supplier is to fail.' }),
      has('has_status', 'Status'),
      has('managed_by', 'Employee', { verbalizes: ['{Supplier} is managed by {Employee}'], annotations: knecta('Managed by', 'account manager') }),
    ],
  },
  { name: 'Contract', type: 'EntityType', relationships: [has('has_status', 'Status'), has('category', 'ContractCategory')] },
  { name: 'Employee', type: 'EntityType', relationships: [] },
  value('SupplierName'),
  value('RiskLevel', { annotations: knecta('Risk level', 'risk rating') }),
  value('Status'),
  value('ContractCategory', { annotations: knecta('Category') }),
] as unknown as ConceptDocument[];

const MAPPINGS = [
  {
    concept: 'Supplier',
    object_mappings: [{ expression: 'suppliers.id' }],
    link_mappings: [{ relationship: 'has_name', expressions: ['suppliers.id', 'suppliers.name'] }],
  },
] as unknown as ConceptMappingDocument[];

describeIfDb('data gaps on PostgreSQL (integration, #1233)', () => {
  jest.setTimeout(60_000);
  let prisma: PrismaClient;
  let reader: BusinessOntologyReadService;
  let gaps: DataGapsService;
  let ontologyId: string;
  let emptyId: string;
  let ownerId: string;
  let chatId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    prisma = new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}` });
    reader = new BusinessOntologyReadService(prisma as unknown as PrismaService);
    gaps = new DataGapsService(prisma as unknown as PrismaService, reader);
    ownerId = (await prisma.user.create({ data: { email: `bf6-${randomUUID()}@example.test`, displayName: 'Lucía Herrera' } })).id;
    [ontologyId, emptyId] = [randomUUID(), randomUUID()];
    for (const id of [ontologyId, emptyId]) await prisma.ontology.create({ data: { id, name: `gaps ${id}`, status: 'ready' } });
    const rows = layerRows(ontologyId, CONCEPTS, MAPPINGS);
    const json = (list: Record<string, any>[]) =>
      list.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'annotations' && v === null ? Prisma.DbNull : v]))) as any[];
    await prisma.ontologyConcept.createMany({ data: json(rows.concepts) });
    await prisma.ontologyConceptRelationship.createMany({ data: json(rows.relationships) });
    await prisma.ontologyConceptMapping.createMany({ data: json(rows.mappings) });
    chatId = (await prisma.dataChat.create({ data: { name: 'Suppliers', ownerId, ontologyId } })).id;
  });

  afterAll(async () => {
    await prisma.ontology.deleteMany({ where: { id: { in: [ontologyId, emptyId] } } });
    await prisma.user.delete({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  afterEach(() => jest.restoreAllMocks());

  const named = async (phrase: string, question = phrase) => {
    const found = await reader.attributesNamed(ontologyId, [phrase], question);
    return Object.fromEntries(found.map((c) => [c.key, c]));
  };

  it('reads the owner of an attribute with every attribute, its names, definition and status', async () => {
    const { Supplier, ...others } = await named('risk level', 'List the suppliers with their risk level');
    expect(others).toEqual({});
    expect(Supplier).toMatchObject({ title: 'Supplier', names: ['Supplier', 'vendor'] });
    expect(Object.fromEntries(Supplier.attributes.map((a) => [a.key, a]))).toMatchObject({
      'Supplier.has_name': { kind: 'attribute', status: 'mapped' },
      'Supplier.risk_level': { kind: 'attribute', title: 'Risk level', displayName: 'Supplier · Risk level', status: 'none', definition: 'How likely a supplier is to fail.' },
      'Supplier.managed_by': { kind: 'relationship', title: 'Managed by', displayName: 'Supplier is managed by Employee', status: 'none' },
    });
  });

  it.each([
    ['the display name', 'Risk Level', ['Supplier']],
    ['another name of its kind of value', 'risk rating', ['Supplier']],
    ['another name of a link', 'account manager', ['Supplier']],
    ['its plural in -ies', 'categories', ['Contract']],
    ['a filter that says its value', 'high risk level', ['Supplier']],
    ['a name two concepts share', 'status', ['Contract', 'Supplier']],
    ['nothing', 'favourite colour', []],
    ['nothing, with characters that mean something to SQL', "%' OR 1=1 -- _", []],
  ])('finds the owner by %s', async (_what, phrase, owners) => {
    expect(Object.keys(await named(phrase)).sort()).toEqual(owners);
  });

  it('gives nothing for an ontology without business concepts', async () => {
    await expect(reader.attributesNamed(emptyId, ['risk level'], 'risk level')).resolves.toEqual([]);
  });

  describe('the write', () => {
    const needed: NeededConcepts = {
      requiredConcepts: [{ phrase: 'risk level', kind: 'attribute', mappedTo: null, derivedFrom: [] }],
      pack: { datasets: [], metrics: [], relationships: [], warnings: [] } as any,
      question: 'List the suppliers with their risk level',
    };
    const GAP = { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely a supplier is to fail.' };
    const message = (status: string, metadata: Prisma.InputJsonValue | typeof Prisma.DbNull = { llmCallCount: 2 }) =>
      prisma.dataChatMessage.create({ data: { chatId, role: 'assistant', content: 'the answer', status, metadata } });
    const stored = (id: string) => prisma.dataChatMessage.findUnique({ where: { id }, select: { status: true, content: true, metadata: true } });

    it('adds one key to a stored answer', async () => {
      const { id } = await message('complete');
      await expect(gaps.record(ontologyId, id, needed)).resolves.toEqual([GAP]);
      expect(await stored(id)).toEqual({ status: 'complete', content: 'the answer', metadata: { llmCallCount: 2, dataGaps: [GAP] } });
    });

    it('keeps what another writer adds at the same time', async () => {
      const { id } = await message('complete');
      const other = prisma.$executeRaw`UPDATE data_chat_messages SET metadata = metadata || '{"other": 1}'::jsonb WHERE id = ${id}::uuid`;
      await Promise.all([gaps.record(ontologyId, id, needed), other]);
      expect((await stored(id))!.metadata).toEqual({ llmCallCount: 2, other: 1, dataGaps: [GAP] });
    });

    it.each(['cancelled', 'failed', 'generating', 'clarification_needed'])('leaves a message that is %s as it is', async (status) => {
      const { id } = await message(status);
      await expect(gaps.record(ontologyId, id, needed)).resolves.toEqual([]);
      expect(await stored(id)).toEqual({ status, content: 'the answer', metadata: { llmCallCount: 2 } });
    });

    it('does nothing, without a warning, for a message that is gone or has no metadata', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { id } = await message('complete', Prisma.DbNull);
      await expect(gaps.record(ontologyId, id, needed)).resolves.toEqual([]);
      expect((await stored(id))!.metadata).toBeNull();
      await expect(gaps.record(ontologyId, randomUUID(), needed)).resolves.toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('records nothing for an ontology without business concepts', async () => {
      const { id } = await message('complete');
      await expect(gaps.record(emptyId, id, needed)).resolves.toEqual([]);
      expect((await stored(id))!.metadata).toEqual({ llmCallCount: 2 });
    });
  });
});
