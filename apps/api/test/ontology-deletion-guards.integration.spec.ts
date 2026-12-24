import request from 'supertest';
import { randomUUID } from 'crypto';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';
import { TestContext, closeTestApp, createTestApp } from './helpers/test-app.helper';
import { authHeader, createMockContributorUser } from './helpers/auth-mock.helper';
import { createMockOntology } from './fixtures/test-data.factory';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

const ID = '44444444-4444-4444-4444-444444444444';
const QUERY = '55555555-5555-5555-5555-555555555555';
const CHAT = '66666666-6666-6666-6666-666666666666';
const MESSAGE = '77777777-7777-7777-7777-777777777777';

type Write = [name: string, method: 'post' | 'put' | 'patch' | 'delete', path: string, body: object | undefined];

/** #747: while an ontology is being deleted nothing writes to it, and the Data Agent does not answer on it. */
describe('An ontology that is being deleted (Integration)', () => {
  let context: TestContext;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(async () => closeTestApp(context));

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    const db = context.prismaMock as any;
    db.ontology.findUnique.mockResolvedValue({
      ...createMockOntology({ id: ID, status: 'deleting' as any, dataAgentEnabled: true } as any),
      semanticModel: { name: 'Operaciones', status: 'ready', model: { semantic_model: [] }, sources: [] },
      businessModel: null,
    });
    db.$queryRaw.mockResolvedValue([{ status: 'deleting' }]);
    db.$transaction.mockImplementation(async (work: any) => (typeof work === 'function' ? work(db) : Promise.all(work)));
    db.dataAgentVerifiedQuery.findFirst.mockResolvedValue({ id: QUERY, ontologyId: ID, question: 'q', sql: 'SELECT 1', status: 'active' });
    db.dataAgentVerifiedQuery.findUnique.mockResolvedValue({ id: QUERY, ontologyId: ID, question: 'q', sql: 'SELECT 1', status: 'active' });
    for (const table of ['ontologyConcept', 'ontologyConceptMapping', 'ontologyConceptRelationship']) db[table].findMany.mockResolvedValue([]);
  });

  const concept = { name: 'Pozo', type: 'EntityType' };
  const writes: Write[] = [
    ['the availability switch', 'patch', '', { dataAgentEnabled: false }],
    ['a rebuild', 'post', '/rebuild', undefined],
    ['a build retry', 'post', '/build/retry', undefined],
    ['a value index refresh', 'post', '/values/refresh', undefined],
    ['a new concept', 'post', '/business/concepts', { concept }],
    ['the business seed', 'post', '/business/seed', { mode: 'add_missing' }],
    ['a new verified query', 'post', '/verified-queries', { question: 'Producción por pozo', sql: 'SELECT 1' }],
    ['a changed verified query', 'patch', `/verified-queries/${QUERY}`, { question: 'Producción por campo' }],
    ['a deleted verified query', 'delete', `/verified-queries/${QUERY}`, undefined],
    ['a checked verified query', 'post', `/verified-queries/${QUERY}/validate`, {}],
    ['a Doctor check-up', 'post', '/doctor/runs', { tier: 'quick' }],
  ];

  it.each(writes)('refuses %s with 409 ONTOLOGY_DELETING', async (_name, method, path, body) => {
    const contributor = await createMockContributorUser(context);
    const response = await request(context.app.getHttpServer())
      [method](`/api/ontologies/${ID}${path}`)
      .set(authHeader(contributor.accessToken))
      .send(body);
    expect(response.body).toMatchObject({ code: 'ONTOLOGY_DELETING' });
    expect(response.status).toBe(409);
  });

  it('refuses a new chat, and a question and the stream of an existing one', async () => {
    const contributor = await createMockContributorUser(context);
    const run = jest.spyOn(context.module.get(DataAgentAgentService), 'executeAgent');
    const db = context.prismaMock as any;
    const chat = { id: CHAT, ownerId: contributor.id, ontologyId: ID, messages: [], ontology: { id: ID, name: 'O', status: 'deleting' } };
    db.dataChat.findFirst.mockResolvedValue(chat);
    db.dataChat.findUnique.mockResolvedValue(chat);
    const post = (path: string, body: object) =>
      request(context.app.getHttpServer()).post(`/api/data-agent/chats${path}`).set(authHeader(contributor.accessToken)).send(body);
    for (const response of [
      await post('', { name: 'Ventas', ontologyId: ID }),
      await post(`/${CHAT}/messages`, { content: '¿Cuántos pozos hay?' }),
      await post(`/${CHAT}/messages/${MESSAGE}/stream`, {}),
    ]) {
      expect(response.body).toMatchObject({ code: 'ONTOLOGY_NOT_AVAILABLE' });
      expect(response.status).toBe(409);
    }
    expect(run).not.toHaveBeenCalled();
    expect(db.dataChatMessage.create).not.toHaveBeenCalled();
  });
});
