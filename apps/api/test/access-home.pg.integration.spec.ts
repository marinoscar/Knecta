/**
 * ACC.7 (#1381): the home summary shows only what the person has access to, and
 * says `nothing_shared` to someone who has no ontology and may not create one.
 * Real application, roles of the seed, real PostgreSQL.
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootOntologyAccess, type OntologyAccessApp, type Person } from './helpers/access-ontologies.helper';

const DB = 'knecta_access_home';

describeAccessPg('Home: only what the person has access to (#1381)', () => {
  jest.setTimeout(120_000);
  let app: OntologyAccessApp;
  let owner: Person;
  /** Everything of `theirs` is private to the owner; everything of `shared` is granted. */
  let theirs: Items;
  let shared: Items;

  interface Items {
    connectionId: string;
    modelId: string;
    ontologyId: string;
    failedOntologyId: string;
    runId: string;
  }

  const summary = async (who: Person) => {
    const res = await app.api.send('get', '/api/home/summary', { token: who.token });
    expect([res.status, res.body.data.sectionErrors]).toEqual([200, []]);
    return res.body.data;
  };

  const connection = async (name: string, createdAt?: Date): Promise<string> =>
    (await app.prisma.dataConnection.create({ data: { name, dbType: 'postgresql', host: 'h', port: 5432, ownerUserId: owner.id, ...(createdAt ? { createdAt } : {}) } })).id;

  /** One of everything home can show: a connection, a model with a failed run, a ready and a failed ontology, a draft concept and a run in progress. */
  async function items(label: string, createdAt: Date): Promise<Items> {
    const connectionId = await connection(`${label} connection`, createdAt);
    const modelId = (await app.prisma.semanticModel.create({ data: { name: `${label} model`, status: 'ready', ownerUserId: owner.id } })).id;
    const ontology = async (status: 'ready' | 'failed') =>
      (await app.prisma.ontology.create({ data: { name: `${label} ${status}`, status, ownerUserId: owner.id } })).id;
    const ontologyId = await ontology('ready');
    const failedOntologyId = await ontology('failed');
    await app.prisma.ontologyConcept.create({ data: { ontologyId, name: 'Supplier', type: 'entity' } });
    await app.prisma.semanticModelRun.create({ data: { semanticModelId: modelId, status: 'failed', createdAt: new Date(Date.now() - 60_000) } });
    // A second model, so that the failed run of the first stays its latest one
    const other = (await app.prisma.semanticModel.create({ data: { name: `${label} building`, status: 'draft', ownerUserId: owner.id } })).id;
    const runId = (await app.prisma.semanticModelRun.create({ data: { semanticModelId: other, status: 'executing', createdAt } })).id;
    return { connectionId, modelId, ontologyId, failedOntologyId, runId };
  }

  const grantModels = async (items: Items, who: Person) => {
    const run = await app.prisma.semanticModelRun.findUniqueOrThrow({ where: { id: items.runId } });
    for (const semanticModelId of [items.modelId, run.semanticModelId!]) {
      await app.prisma.accessGrant.create({ data: { semanticModelId, subject: 'user', userId: who.id, level: 'edit' } });
    }
  };
  const grantAll = async (items: Items, who: Person) => {
    await app.prisma.accessGrant.create({ data: { connectionId: items.connectionId, subject: 'user', userId: who.id, level: 'use' } });
    await grantModels(items, who);
    for (const ontologyId of [items.ontologyId, items.failedOntologyId]) {
      await app.prisma.accessGrant.create({ data: { ontologyId, subject: 'user', userId: who.id, level: 'edit' } });
    }
  };

  const named = (attention: any[]) =>
    attention.filter((a) => a.entityId).map((a) => `${a.kind} ${a.entityName}`).sort();

  beforeAll(async () => {
    app = await bootOntologyAccess(DB);
    owner = await app.person('Olga Owner');
    shared = await items('Shared', new Date(Date.now() - 3_600_000));
    // Newer than the shared one, so "newest" would pick it if access were not asked
    theirs = await items('Secret', new Date(Date.now() - 1_000));
  }, 240_000);

  afterAll(async () => {
    await app?.real.close();
    await dropDatabase(DB);
  });

  it('a Viewer with nothing shared: nothing_shared, zero counts, no setup', async () => {
    const vera = await app.person('Vera Vacía', 'viewer');
    const home = await summary(vera);
    expect(home).toMatchObject({
      state: 'nothing_shared',
      ontologies: [],
      defaultOntologyId: null,
      recentChats: [],
      setup: null,
      counts: { connections: 0, semanticModels: 0, ontologies: 0, dataImports: 0 },
    });
    expect(named(home.attention)).toEqual([]);
    expect(JSON.stringify(home)).not.toContain('Secret');
  });

  it('a person who may create ontologies and has nothing is in the first step, not nothing_shared', async () => {
    const cora = await app.person('Cora Contribuye', 'contributor');
    const home = await summary(cora);
    expect(home).toMatchObject({
      state: 'new',
      counts: { connections: 0, semanticModels: 0, ontologies: 0, dataImports: 0 },
      setup: { step: 'connect', connection: null, run: null },
    });
    expect(JSON.stringify(home)).not.toContain('Secret');
  });

  it('someone who sees part gets only that: ontologies, default, counts and attention', async () => {
    const pablo = await app.person('Pablo Parte', 'contributor');
    await grantAll(shared, pablo);
    // His newest chat is on an ontology he no longer reaches: it must not be the default
    await app.prisma.dataChat.create({ data: { name: 'old', ownerId: pablo.id, ontologyId: theirs.ontologyId } });

    const home = await summary(pablo);
    expect(home.state).toBe('ready');
    expect(home.ontologies.map((o: any) => o.id)).toEqual([shared.ontologyId]);
    expect(home.defaultOntologyId).toBe(shared.ontologyId);
    expect(home.counts).toEqual({ connections: 1, semanticModels: 2, ontologies: 2, dataImports: 0 });
    expect(named(home.attention)).toEqual([
      'draft_concepts Shared ready',
      'ontology_failed Shared failed',
      'semantic_model_run_failed Shared model',
    ]);
    expect(home.recentChats).toMatchObject([{ name: 'old', ontologyAccess: 'none' }]);
    expect(home.setup).toBeNull();
    expect(JSON.stringify([home.ontologies, home.attention])).not.toContain('Secret');

    // Removed between two calls
    await app.prisma.accessGrant.deleteMany({ where: { userId: pablo.id } });
    const after = await summary(pablo);
    expect(after).toMatchObject({ state: 'new', ontologies: [], defaultOntologyId: null, counts: { connections: 0, semanticModels: 0, ontologies: 0, dataImports: 0 } });
    expect(named(after.attention)).toEqual([]);
  });

  it('asks someone to fix only what they may edit', async () => {
    const ursula = await app.person('Úrsula Usa', 'contributor');
    await grantAll(shared, ursula);
    await app.prisma.accessGrant.updateMany({ where: { userId: ursula.id }, data: { level: 'use' } });
    const home = await summary(ursula);
    expect(home.ontologies.map((o: any) => o.id)).toEqual([shared.ontologyId]);
    expect(named(home.attention)).toEqual([]);
    await app.prisma.accessGrant.deleteMany({ where: { userId: ursula.id } });
  });

  it('counts the own data imports, and says who may create a connection', async () => {
    const [iris, luis, ana] = [await app.person('Iris Importa', 'contributor'), await app.person('Luis Otro', 'contributor'), await app.person('Ana Admin', 'admin')];
    await app.prisma.dataImport.create({
      data: { name: 'Costs', sourceFileName: 'costs.csv', sourceFileType: 'csv', sourceFileSizeBytes: 1, sourceStoragePath: 'x', status: 'draft', createdByUserId: iris.id },
    });
    const seen = async (who: Person) => {
      const { counts, canCreateConnections } = await summary(who);
      return [counts.dataImports, canCreateConnections];
    };
    expect([await seen(iris), await seen(luis), await seen(ana)]).toEqual([[1, false], [0, false], [1, true]]);
  });

  it('setup names only the connection and the run the person reaches', async () => {
    const sara = await app.person('Sara Setup', 'contributor');
    await app.prisma.accessGrant.create({ data: { connectionId: shared.connectionId, subject: 'user', userId: sara.id, level: 'use' } });
    await grantModels(shared, sara);
    const home = await summary(sara);
    expect(home.state).toBe('setup');
    expect(home.setup).toEqual({
      step: 'ontology',
      connection: { id: shared.connectionId, name: 'Shared connection' },
      run: expect.objectContaining({ id: shared.runId, semanticModelName: 'Shared building' }),
    });
    expect(JSON.stringify(home)).not.toContain('Secret');

    // The run of a new model, which has no model yet, is that of who started it
    const name = `Mine ${randomUUID()}`;
    await app.prisma.semanticModelRun.create({ data: { name, status: 'planning', createdByUserId: sara.id } });
    await app.prisma.semanticModelRun.create({ data: { name: 'Secret new model', status: 'planning', createdByUserId: owner.id, createdAt: new Date(Date.now() + 1000) } });
    expect((await summary(sara)).setup.run).toMatchObject({ semanticModelName: name });
  });
});
