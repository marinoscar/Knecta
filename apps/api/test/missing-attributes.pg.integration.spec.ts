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
import { readSharedValueTypes } from '../src/ontologies/business/business-concept-reads';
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

const connect = (options = '') => {
  const [user, password] = [process.env.POSTGRES_USER || 'postgres', process.env.POSTGRES_PASSWORD || 'postgres'].map(encodeURIComponent);
  return new PrismaClient({ datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}${options}` });
};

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
    prisma = connect();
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

  it('reads every field of the mapped datasets: one the context pack left out is no gap', async () => {
    const dataset = { name: 'Suppliers', source: 'shop.public.suppliers', fields: [{ name: 'id' }, { name: 'rl', label: 'Risk level', ai_context: { synonyms: ['risk rating'] } }] };
    const model = await prisma.semanticModel.create({ data: { name: `gaps ${randomUUID()}`, status: 'ready', model: { semantic_model: [{ name: 'shop', datasets: [dataset, { name: 'other', fields: [{ name: 'no' }] }] }] } } });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const asked = { unresolved: [{ phrase: 'risk level', kind: 'attribute' as const, mappedTo: null }], pack: null, question: 'risk level of suppliers' };
    try {
      await prisma.ontology.update({ where: { id: ontologyId }, data: { semanticModelId: model.id } });
      expect((await named('risk level')).Supplier.fields).toEqual(['id', 'rl', 'Risk level', 'risk rating']);
      await expect(gaps.gapsFor(ontologyId, 'msg-1', asked)).resolves.toEqual({ gaps: [], uncertain: ['risk level'] });
    } finally {
      await prisma.ontology.update({ where: { id: ontologyId }, data: { semanticModelId: null } });
      await prisma.semanticModel.delete({ where: { id: model.id } });
    }
    await expect(gaps.gapsFor(ontologyId, 'msg-1', asked)).resolves.toMatchObject({ gaps: [{ phrase: 'risk level' }], uncertain: [] });
    expect(warn).not.toHaveBeenCalled();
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

    it('is undone when it is too slow, so the message and the usage record both hold no gap', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { id } = await message('complete');
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM data_chat_messages WHERE id = ${id}::uuid FOR UPDATE`;
          await expect(gaps.record(ontologyId, id, needed)).resolves.toEqual([]);
        },
        { timeout: 10_000 },
      );
      expect(warn.mock.calls).toEqual([[`Data gaps of answer ${id} not recorded (time limit)`]]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await stored(id))!.metadata).toEqual({ llmCallCount: 2 });
    });

    it('records nothing for an ontology without business concepts', async () => {
      const { id } = await message('complete');
      await expect(gaps.record(emptyId, id, needed)).resolves.toEqual([]);
      expect((await stored(id))!.metadata).toEqual({ llmCallCount: 2 });
    });
  });
});

/**
 * A large layer, with one value type per attribute. `BUSINESS_IT_CONCEPTS`,
 * `BUSINESS_IT_VALUE_TYPES` and `BUSINESS_IT_ATTRIBUTES` (per concept) make it
 * larger by hand; the time is printed.
 */
describeIfDb('data gaps in a large business model (integration, #1233)', () => {
  jest.setTimeout(300_000);
  const size = (name: string, fallback: number) => Number(process.env[`BUSINESS_IT_${name}`] ?? fallback);
  const CONCEPT_COUNT = size('CONCEPTS', 1500);
  const PER_CONCEPT = size('ATTRIBUTES', 10);
  const TYPE_COUNT = size('VALUE_TYPES', CONCEPT_COUNT * PER_CONCEPT);
  const PHRASES = ['risk level', 'status', 'region', 'contract end date', 'rating', 'risk level 3', 'region 44', 'supplier status', 'end date', 'risk rating'];
  const QUESTION = `List the entity number 44 with ${PHRASES.join(', ')}`;
  const POOL = 5;
  const ontologyId = randomUUID();
  let ownerId: string;
  let chatId: string;
  let prisma: PrismaClient;
  let reader: BusinessOntologyReadService;

  beforeAll(async () => {
    prisma = connect(`?connection_limit=${POOL}&pool_timeout=2`);
    reader = new BusinessOntologyReadService(prisma as unknown as PrismaService);
    ownerId = (await prisma.user.create({ data: { email: `bf6-${randomUUID()}@example.test`, displayName: 'Lucía Herrera' } })).id;
    await prisma.ontology.create({ data: { id: ontologyId, name: 'large', status: 'ready' } });
    chatId = (await prisma.dataChat.create({ data: { name: 'Large', ownerId, ontologyId } })).id;
    await prisma.$executeRaw`
      INSERT INTO ontology_concepts (id, ontology_id, name, type, display_name, synonyms, description, position, updated_at)
      SELECT gen_random_uuid(), ${ontologyId}::uuid, 'Entity' || g, 'entity', 'Entity number ' || g, ARRAY['Thing ' || g], repeat('text ', 60), g, now() FROM generate_series(1, ${CONCEPT_COUNT}::int) g`;
    await prisma.$executeRaw`
      INSERT INTO ontology_concepts (id, ontology_id, name, type, display_name, synonyms, description, position, updated_at)
      SELECT gen_random_uuid(), ${ontologyId}::uuid, 'Value' || g, 'value', (ARRAY['Risk level ', 'Status ', 'Region ', 'Contract end date '])[1 + g % 4] || g, ARRAY['rating ' || g], 'd', 100000 + g, now()
      FROM generate_series(0, ${TYPE_COUNT}::int - 1) g`;
    await prisma.$executeRaw`
      INSERT INTO ontology_concept_relationships (id, concept_id, ontology_id, name, roles, verbalizes, description, position, updated_at)
      SELECT gen_random_uuid(), c.id, c.ontology_id, 'has_attr_' || r, jsonb_build_array(jsonb_build_object('concept', 'Value' || t.n)), ARRAY['{' || c.name || '} has {Value' || t.n || '}'], repeat('def ', 40), r, now()
      FROM ontology_concepts c, generate_series(1, ${PER_CONCEPT}::int) r, LATERAL (SELECT (c.position * ${PER_CONCEPT}::int + r) % ${TYPE_COUNT}::int AS n) t
      WHERE c.ontology_id = ${ontologyId}::uuid AND c.type = 'entity'`;
  });

  afterAll(async () => {
    await prisma.ontology.deleteMany({ where: { id: ontologyId } });
    await prisma.user.delete({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  afterEach(() => jest.restoreAllMocks());

  it('reads ten phrases well under a second, and does not hold the process', async () => {
    let [longest, last] = [0, performance.now()];
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    const started = performance.now();
    const found = await reader.attributesNamed(ontologyId, PHRASES, QUESTION).finally(() => clearInterval(beat));
    const took = performance.now() - started;
    process.stdout.write(`attributesNamed: ${CONCEPT_COUNT} concepts, ${TYPE_COUNT} value types, ${CONCEPT_COUNT * PER_CONCEPT} attributes, ${PHRASES.length} phrases: ${Math.round(took)} ms, longest pause ${Math.round(longest)} ms\n`);
    expect(found.map((c) => c.key)).toContain('Entity44');
    expect(found.length).toBeLessThanOrEqual(20 * PHRASES.length);
    expect(took).toBeLessThan(1000);
    expect(longest).toBeLessThan(250);
  });

  it('the form of a concept (#1230) reads which value types are shared as before, in one pass over the relationships', async () => {
    const names = new Set(Array.from({ length: PER_CONCEPT }, (_, i) => `Value${i}`));
    const [plain, joined] = [await readSharedValueTypes(prisma, ontologyId, names), await readSharedValueTypes(prisma, ontologyId, names, { joined: true })];
    expect([...plain].sort()).toEqual([...joined].sort());
    const best = async (options?: { joined: boolean }) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i++) {
        const from = performance.now();
        await readSharedValueTypes(prisma, ontologyId, names, options);
        times.push(performance.now() - from);
      }
      return times.sort((a, b) => a - b)[2];
    };
    const [form, set] = [await best(), await best({ joined: true })];
    process.stdout.write(`readSharedValueTypes: ${names.size} value types, ${CONCEPT_COUNT * PER_CONCEPT} relationships: ${Math.round(form)} ms; joined as a set ${Math.round(set)} ms\n`);
    const statements: string[] = [];
    const db = { $queryRaw: async (text: TemplateStringsArray) => (statements.push(text.join('?')), []), ontologyConcept: { findMany: async () => [] } } as any;
    await readSharedValueTypes(db, ontologyId, names);
    expect(statements[0]).not.toMatch(/unnest|JOIN/);
  });

  it('ends a lookup that is too slow in the database: ten answers that end together take one connection, and give it back', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const gaps = new DataGapsService(prisma as unknown as PrismaService, reader);
    const pack = { datasets: [], metrics: [], relationships: [], warnings: [] } as any;
    const needed: NeededConcepts = { requiredConcepts: PHRASES.map((phrase) => ({ phrase, kind: 'attribute', mappedTo: null, derivedFrom: [] })), pack, question: QUESTION };
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => prisma.dataChatMessage.create({ data: { chatId, role: 'assistant', content: 'the answer', status: 'complete', metadata: {} } })),
    );
    // Another connection holds the table: every read of the business model waits
    const other = connect('?connection_limit=2');
    /** Connections of the pool of `prisma` that wait for the table or run a statement; an autovacuum worker names these tables too. */
    const atWork = async () =>
      Number((await other.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' AND state = 'active' AND query LIKE '%ontology_concept%'`)[0].n);
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const lock = other.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE ontology_concepts IN ACCESS EXCLUSIVE MODE`;
        locked();
        await new Promise<void>((resolve) => (release = resolve));
      },
      { timeout: 60_000 },
    );
    try {
      await isLocked;
      const started = performance.now();
      const records = Promise.all(answers.map((a) => gaps.record(ontologyId, a.id, needed)));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(await atWork()).toBe(1);
      // Other answers go on meanwhile
      const beside = performance.now();
      await Promise.all(answers.map((a) => prisma.dataChatMessage.findUnique({ where: { id: a.id } })));
      expect(performance.now() - beside).toBeLessThan(300);

      expect(await records).toEqual(answers.map(() => []));
      const took = performance.now() - started;
      process.stdout.write(`a lookup stopped by the database: ${Math.round(took)} ms\n`);
      expect(took).toBeLessThan(2000);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines.filter((l) => l.endsWith('(busy)'))).toHaveLength(9);
      expect(lines.filter((l) => l.endsWith('(time limit)'))).toHaveLength(1);
      // Nothing goes on, although the table is still held, and every connection of the pool is free
      expect(await atWork()).toBe(0);
      await Promise.all(Array.from({ length: POOL }, () => prisma.$queryRaw`SELECT pg_sleep(0.05)::text`));
    } finally {
      release();
      await lock;
      await other.$disconnect();
    }
    // The next answer is looked up again
    warn.mockClear();
    const read = jest.spyOn(reader, 'attributesNamed');
    await gaps.record(ontologyId, answers[0].id, needed);
    expect(await read.mock.results[0].value).not.toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });
});
