import neo4j from 'neo4j-driver';
import request from 'supertest';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { TestContext, closeTestApp, createTestApp } from './helpers/test-app.helper';
import { authHeader, createMockContributorUser, createMockViewerUser } from './helpers/auth-mock.helper';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

const ID = '44444444-4444-4444-4444-444444444444';
const MODEL = { id: '11111111-1111-1111-1111-111111111111', name: 'Upstream operations' };
const URL = `/api/ontologies/${ID}/deletion/preview`;

const graphRow = (part: string, nodes: number, relationships = 0) =>
  new Map<string, unknown>([['part', part], ['nodes', neo4j.int(nodes)], ['relationships', neo4j.int(relationships)]]);

/** GET /api/ontologies/:id/deletion/preview (#749). The counts themselves: ontology-deletion-preview.pg.integration.spec.ts */
describe('Ontology deletion preview (Integration)', () => {
  let context: TestContext;
  let session: { executeRead: jest.Mock; close: jest.Mock };

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    session = context.module.get<any>(NeoGraphService).getSession();
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    session.close.mockReset().mockResolvedValue(undefined);
    session.executeRead.mockReset().mockResolvedValue({
      records: [graphRow('datasets', 412, 318), graphRow('fields', 13640), graphRow('metrics', 10), graphRow('meta', 1)],
    });
    mockOntology();
    const { prismaMock } = context;
    prismaMock.dataChat.groupBy.mockResolvedValue([]);
    prismaMock.dataChatShare.count.mockResolvedValue(6);
    prismaMock.ontologyConcept.count.mockResolvedValueOnce(386).mockResolvedValueOnce(124);
    prismaMock.dataAgentVerifiedQuery.count.mockResolvedValue(23);
    prismaMock.ontologyDoctorRun.count.mockResolvedValue(58);
  });

  function mockOntology(status = 'ready', build: { kind: string; status: string } | null = null) {
    context.prismaMock.ontology.findUnique.mockResolvedValue({ status, build, semanticModel: MODEL });
  }

  async function preview() {
    const contributor = await createMockContributorUser(context);
    return { contributor, response: await request(context.app.getHttpServer()).get(URL).set(authHeader(contributor.accessToken)) };
  }

  it('is refused without a session (401) and without ontologies:delete (403)', async () => {
    await request(context.app.getHttpServer()).get(URL).expect(401);
    const viewer = await createMockViewerUser(context);
    await request(context.app.getHttpServer()).get(URL).set(authHeader(viewer.accessToken)).expect(403);
  });

  it('answers 404 for an unknown ontology', async () => {
    context.prismaMock.ontology.findUnique.mockResolvedValue(null);
    expect((await preview()).response.status).toBe(404);
  });

  it('answers the counts, and is not audited', async () => {
    const contributor = await createMockContributorUser(context);
    context.prismaMock.dataChat.groupBy.mockResolvedValue([
      { ownerId: contributor.id, _count: { _all: 12 } },
      { ownerId: 'someone-else', _count: { _all: 35 } },
    ]);

    const response = await request(context.app.getHttpServer()).get(URL).set(authHeader(contributor.accessToken)).expect(200);

    expect(response.body.data).toEqual({
      chats: { count: 47, people: 2, yours: 12, activeShares: 6 },
      concepts: { count: 386, byPeople: 124 },
      verifiedQueries: 23,
      graph: { datasets: 412, fields: 13640, metrics: 10, relationships: 318 },
      checkups: 58,
      semanticModel: MODEL,
      blockedBy: null,
    });
    expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([
    ['creating', null, 'ONTOLOGY_BUILDING'],
    ['ready', { kind: 'retry', status: 'running' }, 'ONTOLOGY_BUILDING'],
    ['deleting', null, 'ONTOLOGY_DELETING'],
    ['failed', { kind: 'create', status: 'failed' }, null],
  ])('%s with build %j is blocked by %s', async (status, build, blockedBy) => {
    mockOntology(status, build);
    expect((await preview()).response.body.data.blockedBy).toBe(blockedBy);
  });

  describe('graph is null, never 0', () => {
    it('when Neo4j is down', async () => {
      session.executeRead.mockRejectedValue(Object.assign(new Error('no route'), { code: 'ServiceUnavailable' }));
      const { response } = await preview();
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({ graph: null, verifiedQueries: 23 });
      expect(session.close).toHaveBeenCalled();
    });

    it('when Neo4j does not answer within 3 seconds', async () => {
      session.executeRead.mockReturnValue(new Promise(() => undefined));
      session.close.mockReturnValue(new Promise(() => undefined));
      const started = Date.now();
      const { response } = await preview();
      expect(response.status).toBe(200);
      expect(response.body.data.graph).toBeNull();
      expect(Date.now() - started).toBeLessThan(5_000);
    });

    it('when there is no graph', async () => {
      session.executeRead.mockResolvedValue({ records: [] });
      expect((await preview()).response.body.data.graph).toBeNull();
    });
  });

  it('a graph that was built without datasets is counted as it is', async () => {
    session.executeRead.mockResolvedValue({ records: [graphRow('meta', 1)] });
    expect((await preview()).response.body.data.graph).toEqual({ datasets: 0, fields: 0, metrics: 0, relationships: 0 });
  });
});
