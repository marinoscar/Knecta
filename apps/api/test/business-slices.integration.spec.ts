import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockViewerUser } from './helpers/auth-mock.helper';
import { fakeBusinessGraph } from './helpers/business-graph.fake';
import { SMALL_BUSINESS_MAPPINGS, SMALL_BUSINESS_ONTOLOGY } from './fixtures/small-business-ontology';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { BusinessSlicesService } from '../src/ontologies/business/business-slices.service';
import { buildBusinessProjection } from '../src/ontologies/business/business-projection-plan';
import { groupId } from '../src/ontologies/business/business-slices';

/**
 * Slice endpoints of the business layer (BO.7) over HTTP: ontologies:read
 * (a Viewer can read), 401 without a token, query validation and routing
 * next to GET /business/concepts/:name. Neo4j is the in-memory fake.
 */
describe('Business slice endpoints (Integration)', () => {
  let context: TestContext;
  const ontologyId = '55555555-5555-4555-8555-555555555555';
  const base = `/api/ontologies/${ontologyId}/business`;
  const server = () => context.app.getHttpServer();

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    context.module.get(BusinessSlicesService).invalidate();
    const graph = fakeBusinessGraph({
      [ontologyId]: buildBusinessProjection({ document: SMALL_BUSINESS_ONTOLOGY, mappings: SMALL_BUSINESS_MAPPINGS, semanticModel: null }),
    });
    (context.module.get(NeoGraphService).readTransaction as jest.Mock).mockImplementation(graph.readTransaction);
    context.prismaMock.ontology.findUnique.mockImplementation(async ({ where }: any) => (where.id === ontologyId ? { id: ontologyId } : null));
    context.prismaMock.ontologyBusinessModel.findUnique.mockResolvedValue({ version: 2, projectionStale: false });
    context.prismaMock.ontologyConcept.findMany.mockResolvedValue([{ name: 'Well', identifyBy: ['name'] }] as any);
  });

  const paths = [
    'summary',
    'overview',
    'concepts',
    'concepts/Well/neighbourhood',
    'hierarchy',
    'attributes?concept=Well',
  ];

  it('answers 401 without a token', async () => {
    for (const p of paths) await request(server()).get(`${base}/${p}`).expect(401);
  });

  it('lets a Viewer read every slice', async () => {
    const viewer = await createMockViewerUser(context);
    for (const p of paths) await request(server()).get(`${base}/${p}`).set(authHeader(viewer.accessToken)).expect(200);
  });

  it('serves the shapes of the contract', async () => {
    const viewer = await createMockViewerUser(context);
    const get = (p: string) => request(server()).get(`${base}/${p}`).set(authHeader(viewer.accessToken)).expect(200);

    const summary = (await get('summary')).body.data;
    expect(Object.keys(summary).sort()).toEqual(
      ['attributes', 'calculated', 'concepts', 'domainLinks', 'domains', 'links', 'notConnected', 'status', 'valueTypes'].sort(),
    );
    const overview = (await get('overview')).body.data;
    expect(Object.keys(overview).sort()).toEqual(['degree', 'domain', 'domains', 'links', 'names', 'status']);

    const list = (await get('concepts?pageSize=5&sort=degree&status=none,conflicting')).body.data;
    expect(list).toMatchObject({ page: 1, pageSize: 5 });
    expect(list.items[0]).toMatchObject({ name: 'Site', status: 'none', statusReason: 'no_object_mapping' });
    expect((await get('concepts?connected=false&type=entity')).body.data.total).toBe(4);

    const n = (await get(`concepts/Site/neighbourhood?expand=${encodeURIComponent(groupId('Site', 'located_at', 1))}&limit=3`)).body.data;
    expect(n).toMatchObject({ center: 'Site', truncated: true, groups: [] });
    expect(n.concepts).toHaveLength(3);

    const h = await get('hierarchy?parent=Equipment&limit=2');
    expect(h.body.data).toHaveLength(2);
    expect(h.headers['x-total-count']).toBe('20');
  });

  it('validates the query', async () => {
    const viewer = await createMockViewerUser(context);
    const bad = ['concepts?pageSize=101', 'concepts?sort=size', 'concepts?status=done', 'concepts?connected=yes', 'concepts/Well/neighbourhood?depth=4', 'concepts/Well/neighbourhood?limit=151'];
    for (const p of bad) await request(server()).get(`${base}/${p}`).set(authHeader(viewer.accessToken)).expect(400);
  });

  it('answers 404 for an unknown ontology, concept or parent', async () => {
    const viewer = await createMockViewerUser(context);
    const other = '/api/ontologies/66666666-6666-4666-8666-666666666666/business/summary';
    await request(server()).get(other).set(authHeader(viewer.accessToken)).expect(404);
    await request(server()).get(`${base}/concepts/Nope/neighbourhood`).set(authHeader(viewer.accessToken)).expect(404);
    await request(server()).get(`${base}/hierarchy?parent=Nope`).set(authHeader(viewer.accessToken)).expect(404);
  });

  it('refuses the attributes slice to a user without ontologies:read', async () => {
    const viewer = await createMockViewerUser(context);
    const user: any = await context.prismaMock.user.findUnique({ where: { id: viewer.id } });
    for (const { role } of user.userRoles) {
      role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== 'ontologies:read');
    }
    await request(server()).get(`${base}/attributes?concept=Well`).set(authHeader(viewer.accessToken)).expect(403);
    expect(context.prismaMock.ontologyConcept.findMany).not.toHaveBeenCalled();
  });

  it('serves attributes for one or several repeated concept parameters', async () => {
    const viewer = await createMockViewerUser(context);
    const get = (q: string) => request(server()).get(`${base}/attributes?${q}`).set(authHeader(viewer.accessToken)).expect(200);

    const one = (await get('concept=Well')).body.data;
    expect(one).toEqual({
      layerVersion: 2,
      items: [
        {
          concept: 'Well',
          total: 2,
          attributes: [
            { name: 'name', valueType: 'String', identifier: true },
            { name: 'depth', valueType: 'Depth', identifier: false },
          ],
        },
      ],
    });
    const many = (await get('concept=Lonely&concept=Nope&concept=Well&concept=Lonely')).body.data;
    expect(many.items.map((i: any) => i.concept)).toEqual(['Lonely', 'Well']);
    // A comma is part of the name, not a separator.
    expect((await get('concept=Well,Lonely')).body.data.items).toEqual([]);
  });

  it('validates the attributes query and answers 404 for an unknown ontology', async () => {
    const viewer = await createMockViewerUser(context);
    const get = (p: string) => request(server()).get(p).set(authHeader(viewer.accessToken));
    const names = (n: number) => Array.from({ length: n }, (_, i) => `concept=C${i}`).join('&');

    await get(`${base}/attributes`).expect(400);
    await get(`${base}/attributes?concept=`).expect(400);
    await get(`${base}/attributes?${names(101)}`).expect(400);
    await get(`${base}/attributes?${names(100)}`).expect(200);
    await get('/api/ontologies/66666666-6666-4666-8666-666666666666/business/attributes?concept=Well').expect(404);
    await get('/api/ontologies/not-a-uuid/business/attributes?concept=Well').expect(400);
  });
});
