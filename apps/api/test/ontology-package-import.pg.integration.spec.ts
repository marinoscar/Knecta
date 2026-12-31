/**
 * OSL.11 (#1514): the import of an ontology package through the real API, a
 * real PostgreSQL and Neo4j: the round trip from another ontology's export,
 * going on after a stop in each step, two API processes, hostile files and who
 * may do what. No provider key: nothing calls a model.
 *
 * Opt-in: this spec drops, creates, migrates and drops
 * PACKAGE_IMPORT_IT_DATABASE and `<that name>_data` (the tables of Adventure
 * Works, empty), on the server of the AUTH_E2E_PG_* variables.
 *
 *   PACKAGE_IMPORT_IT_DATABASE=knecta_package NEO4J_PASSWORD=... \
 *     npx jest --config ./test/jest.config.js -w 1 'ontology-package-import\.pg'
 */
import { PrismaClient } from '@prisma/client';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import JSZip = require('jszip');
import { join } from 'path';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const database = process.env.PACKAGE_IMPORT_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;
const dataDatabase = `${database}_data`;

jest.setTimeout(240_000);

const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The example model, without its dataset from a query: its query names the database of the example. */
function exampleModel(): any {
  const document = load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;
  const model = document.semantic_model[0];
  model.datasets = model.datasets.filter((d: any) => d.name !== 'salesperson_quota_performance');
  model.relationships = model.relationships.filter((r: any) => r.from !== 'salesperson_quota_performance' && r.to !== 'salesperson_quota_performance');
  return document;
}

/** Empty tables with the columns the example model names. */
async function makeDataTables(): Promise<void> {
  await createFreshDatabase(dataDatabase);
  const client = await openClient(dataDatabase);
  try {
    await client.query('CREATE SCHEMA main');
    for (const dataset of exampleModel().semantic_model[0].datasets) {
      const table = String(dataset.source).split('.').pop()!;
      const columns = new Set<string>(
        (dataset.fields ?? []).map((f: any) => String(f.expression.dialects[0].expression)).filter((c: string) => /^[a-z_0-9]+$/i.test(c)),
      );
      await client.query(`CREATE TABLE main."${table}" (${[...columns].map((c) => `"${c}" text`).join(', ')})`);
    }
  } finally {
    await client.end();
  }
}

/** A zip of these entries, with a manifest whose hashes fit unless one is given. */
async function zipOf(entries: Record<string, string | Buffer>, options: { manifest?: object } = {}): Promise<Buffer> {
  const files = Object.fromEntries(
    Object.entries(entries).map(([name, value]) => {
      const bytes = Buffer.from(value);
      return [name, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
    }),
  );
  const zip = new JSZip();
  for (const [name, value] of Object.entries(entries)) zip.file(name, value);
  zip.file(
    'manifest.json',
    JSON.stringify(
      options.manifest ?? {
        format: 'knecta.package/v1',
        exportedAt: '2026-12-01T00:00:00.000Z',
        ontology: { id: '00000000-0000-4000-8000-000000000000', name: 'Ventas', layerVersion: 1, concepts: 1 },
        semanticModel: null,
        files,
        notIncluded: [],
      },
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

describeIfDb('Ontology package import (PostgreSQL and Neo4j, #1514)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let admin: { id: string; token: string };
  let connectionA: string;
  let connectionB: string;
  let sourceNames: string[];
  let source: Record<string, any>;
  let packageFile: Buffer;

  const send = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, as = admin.token, app = real) => {
    const sent = request(app.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${as}`);
    return body ? sent.send(body) : sent;
  };
  const upload = (file: Buffer, as = admin.token, name = 'ventas.knecta.zip') =>
    request(real.app.getHttpServer()).post('/api/ontologies/packages').set('Authorization', `Bearer ${as}`).attach('file', file, name);

  async function makeUser(email: string, roleName: string): Promise<{ id: string; token: string }> {
    const role = await db.role.findUniqueOrThrow({ where: { name: roleName } });
    const { id } = await db.user.create({ data: { email, userRoles: { create: { roleId: role.id } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    return { id, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [roleName] }) };
  }

  async function connection(name: string): Promise<string> {
    const made = await send('post', '/connections', {
      name,
      dbType: 'postgresql',
      host: pgSettings.host,
      port: pgSettings.port,
      databaseName: dataDatabase,
      username: pgSettings.user,
      password: pgSettings.password,
    }).expect(201);
    const tested = await send('post', `/connections/${made.body.data.id}/test`).expect((r) => expect([200, 201]).toContain(r.status));
    expect(tested.body.data.success).toBe(true);
    return made.body.data.id;
  }

  /** The view once its job ended. */
  async function ended(packageId: string, as = admin.token): Promise<any> {
    for (let i = 0; i < 900; i++) {
      const view = (await send('get', `/ontologies/packages/${packageId}`, undefined, as).expect(200)).body.data;
      if (view.status !== 'running') return view;
      await wait(100);
    }
    throw new Error('The job did not end');
  }

  async function uploaded(file = packageFile, as = admin.token): Promise<any> {
    const started = (await upload(file, as).expect(202)).body.data;
    return ended(started.packageId, as);
  }

  const forgetUploads = () => db.$executeRaw`DELETE FROM rate_limit_windows`;

  const mapTo = (connectionId: string) => Object.fromEntries(sourceNames.map((name) => [name, { connectionId, database: dataDatabase }]));

  const choices = (name: string) => ({
    ontologyName: name,
    modelName: `${name} model`,
    sourceMap: mapTo(connectionB),
  });

  async function checked(name: string): Promise<string> {
    const { packageId } = await uploaded();
    await send('post', `/ontologies/packages/${packageId}/check`, choices(name)).expect(202);
    const view = await ended(packageId);
    expect([view.status, view.errorCode, view.check?.passed]).toEqual(['completed', null, true]);
    return packageId;
  }

  async function packageOf(ontologyId: string): Promise<{ bytes: Buffer; json: (name: string) => any }> {
    const started = (await send('post', `/ontologies/${ontologyId}/package/export`).expect(202)).body.data;
    for (let i = 0; ; i++) {
      const job = (await send('get', `/ontologies/${ontologyId}/package/jobs/${started.jobId}`).expect(200)).body.data;
      if (job.progress.status === 'completed') break;
      if (i > 300 || job.progress.status !== 'running') throw new Error(`Export ${job.progress.status}`);
      await wait(100);
    }
    const download = await send('get', `/ontologies/${ontologyId}/package/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    const zip = await JSZip.loadAsync(download.body as Buffer);
    const entries: Record<string, string> = {};
    for (const name of Object.keys(zip.files)) entries[name] = await zip.files[name].async('string');
    return { bytes: download.body as Buffer, json: (name) => JSON.parse(entries[name]) };
  }

  /** The documents without what says which item they were exported from. */
  async function documents(ontologyId: string) {
    const made = await packageOf(ontologyId);
    const strip = (value: any): any => {
      if (Array.isArray(value)) return value.map(strip);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strip(item)]));
    };
    const ontology = made.json('ontology.json');
    const mapping = made.json('mapping.json');
    const model = made.json('semantic-model.json');
    for (const doc of [ontology, mapping]) {
      delete doc.name;
      delete doc.custom_extensions;
      delete doc.annotations;
      delete doc.ontology_mappings;
    }
    delete model.semantic_model[0].name;
    return strip({ ontology, concept_mappings: mapping.concept_mappings, model: model.semantic_model });
  }

  async function ready(ontologyId: string): Promise<void> {
    for (let i = 0; i < 900; i++) {
      const ontology = (await send('get', `/ontologies/${ontologyId}`).expect(200)).body.data;
      if (ontology.status === 'ready' && ontology.build?.status !== 'running') return;
      if (ontology.status === 'failed') break;
      await wait(100);
    }
    throw new Error('The ontology was not built');
  }

  const made = async (name: string) => ({
    models: await db.semanticModel.count({ where: { name: `${name} model` } }),
    ontologies: await db.ontology.count({ where: { name } }),
  });

  beforeAll(async () => {
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    await makeDataTables();
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    real = await bootRealApp({ graph: 'neo4j', multipart: true });
    db = prismaFor(database!);
    admin = await makeUser('ana.morales@example.test', 'admin');
    connectionA = await connection('Ventas A');
    connectionB = await connection('Ventas B');

    // The source: a model from the example file and its ontology, then its own export
    const listed = (
      await send('post', '/semantic-models/import', { name: 'Origen model', document: JSON.stringify(exampleModel()), dryRun: true }).expect(422)
    ).body;
    sourceNames = listed.details.names.map((n: any) => n.name);
    const model = (
      await send('post', '/semantic-models/import', {
        name: 'Origen model',
        document: JSON.stringify(exampleModel()),
        sourceMap: mapTo(connectionA),
      }).expect((r) => {
        if (r.status !== 201) throw new Error(JSON.stringify(r.body).slice(0, 2000));
      })
    ).body.data.semanticModel;
    const ontology = (await send('post', '/ontologies', { name: 'Origen', semanticModelId: model.id }).expect(201)).body.data;
    await ready(ontology.id);
    await send('post', `/ontologies/${ontology.id}/business/domains`, { name: 'Ventas', description: 'Lo que se vende' })
      .set('If-Match', String((await send('get', `/ontologies/${ontology.id}/business`)).body.data.version))
      .expect(201);
    source = await documents(ontology.id);
    packageFile = (await packageOf(ontology.id)).bytes;
    // The export of the chosen connection names its database
    sourceNames = (await uploaded()).sourceNames.map((s: any) => s.name);
    await db.ontologyPackageImport.deleteMany({});
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) {
      await dropDatabase(database);
      await dropDatabase(dataDatabase);
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await forgetUploads();
    // Five packages a person: none is left for the next case
    await db?.ontologyPackageImport.deleteMany({ where: { status: { not: 'running' } } });
  });

  it('reads, checks and imports a package into items that export the same content', async () => {
    const read = await uploaded();
    expect(read).toMatchObject({ phase: 'read', status: 'completed', hasFile: true, problems: [], choices: null, check: null });
    expect(read.manifest.semanticModel.tables).toBe(exampleModel().semantic_model[0].datasets.length);
    expect(read.links.total).toBeGreaterThan(0);
    const { packageId } = read;

    // Nothing to import before a check
    expect((await send('post', `/ontologies/packages/${packageId}/import`).expect(409)).body.code).toBe('PACKAGE_NOT_CHECKED');
    await send('post', `/ontologies/packages/${packageId}/check`, choices('Copia')).expect(202);
    const check = await ended(packageId);
    expect(check.check).toMatchObject({ passed: true, sources: [{ status: 'checked', missing: [] }] });
    expect(check.check.sources[0].found).toBe(read.manifest.semanticModel.tables);
    expect(await made('Copia')).toEqual({ models: 0, ontologies: 0 });

    await send('post', `/ontologies/packages/${packageId}/import`).expect(202);
    const done = await ended(packageId);
    expect([done.status, done.errorCode]).toEqual(['completed', null]);
    expect(done).toMatchObject({ hasFile: false, canContinue: false, linksLeftOut: [] });
    expect(done.progress).toMatchObject({ kind: 'ontology_package_import', percent: 100 });
    await ready(done.ontologyId);
    expect(await made('Copia')).toEqual({ models: 1, ontologies: 1 });
    expect(await documents(done.ontologyId)).toEqual(source);

    const audit = await db.auditEvent.findMany({ where: { action: 'ontology.package_imported' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].meta)).not.toContain('Copia');
    const mine = (await send('get', '/jobs/mine').expect(200)).body.data.items;
    expect(mine).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'ontology_package', href: `/ontologies/import/${packageId}` })]));
    // A name that is taken is refused at the check
    const again = await uploaded();
    expect((await send('post', `/ontologies/packages/${again.packageId}/check`, choices('Copia')).expect(409)).body.code).toBe('SEMANTIC_MODEL_NAME_TAKEN');
  });

  it('imports a package without a semantic model in two steps', async () => {
    const alone = (await send('post', '/ontologies', { name: 'Solo origen' }).expect(201)).body.data;
    await send('post', `/ontologies/${alone.id}/business/concepts`, { name: 'Cliente', type: 'EntityType' }).expect(201);
    const { packageId } = await uploaded((await packageOf(alone.id)).bytes);
    await send('post', `/ontologies/packages/${packageId}/check`, { ontologyName: 'Solo copia' }).expect(202);
    expect((await ended(packageId)).check.passed).toBe(true);
    await send('post', `/ontologies/packages/${packageId}/import`).expect(202);
    const done = await ended(packageId);
    expect([done.status, done.semanticModelId]).toEqual(['completed', null]);
    expect(done.progress.steps.map((s: any) => s.key)).toEqual(['create_ontology', 'import_concepts']);
    expect(await db.ontologyConcept.count({ where: { ontologyId: done.ontologyId } })).toBe(1);
  });

  it.each([
    ['create_model', 'ModelFromFileService', 'createFromRead'],
    ['create_ontology', 'OntologiesService', 'createInBackground'],
    ['import_concepts', 'BusinessOntologyService', 'importLayer'],
    ['connect_data', 'OntologiesService', 'connectSemanticModel'],
  ])('stops after %s when asked during it, and going on makes nothing twice', async (step, service, method) => {
    const name = `Parada ${step}`;
    const packageId = await checked(name);
    const paths: Record<string, string> = {
      ModelFromFileService: '../src/semantic-models/interchange/model-from-file.service',
      OntologiesService: '../src/ontologies/ontologies.service',
      BusinessOntologyService: '../src/ontologies/business/business-ontology.service',
    };
    const target = real.module.get(require(paths[service])[service], { strict: false }) as any;
    const original = target[method].bind(target);
    jest.spyOn(target, method).mockImplementationOnce(async (...args: unknown[]) => {
      await send('post', `/ontologies/packages/${packageId}/cancel`).expect(202);
      return original(...args);
    });

    await send('post', `/ontologies/packages/${packageId}/import`).expect(202);
    const stopped = await ended(packageId);
    expect([stopped.status, stopped.errorCode, stopped.canContinue]).toEqual(['stopped', null, true]);
    expect(stopped.progress.steps.find((s: any) => s.key === step).state).toBe('done');
    expect(stopped.progress.steps.at(-1).state).not.toBe('done');

    await send('post', `/ontologies/packages/${packageId}/continue`).expect(202);
    const done = await ended(packageId);
    expect([done.status, done.errorCode]).toEqual(['completed', null]);
    await ready(done.ontologyId);
    expect(await made(name)).toEqual({ models: 1, ontologies: 1 });
    expect(await db.ontologyConceptMapping.count({ where: { ontologyId: done.ontologyId } })).toBe(source.concept_mappings.length);
  });

  it('stops with a code when a step fails, and when the person lost a right', async () => {
    const packageId = await checked('Sin derecho');
    const held = await db.userRole.findMany({ where: { userId: admin.id }, select: { userId: true, roleId: true } });
    const viewer = await db.role.findUniqueOrThrow({ where: { name: 'viewer' } });
    const { OntologiesService } = require('../src/ontologies/ontologies.service');
    const target = real.module.get(OntologiesService, { strict: false }) as any;
    const original = target.createInBackground.bind(target);
    jest.spyOn(target, 'createInBackground').mockImplementationOnce(async (...args: unknown[]) => {
      await db.userRole.deleteMany({ where: { userId: admin.id } });
      await db.userRole.create({ data: { userId: admin.id, roleId: viewer.id } });
      return original(...args);
    });
    await send('post', `/ontologies/packages/${packageId}/import`).expect(202);
    // The view needs the rights too, so the row is asked
    let row: any;
    for (let i = 0; i < 300; i++) {
      row = await db.ontologyPackageImport.findUniqueOrThrow({ where: { id: packageId }, select: { status: true, errorCode: true } });
      if (row.status !== 'running') break;
      await wait(100);
    }
    await db.userRole.deleteMany({ where: { userId: admin.id } });
    await db.userRole.createMany({ data: held });
    expect([row.status, row.errorCode]).toEqual(['stopped', 'PACKAGE_PERMISSION_LOST']);
    await send('post', `/ontologies/packages/${packageId}/continue`).expect(202);
    expect((await ended(packageId)).status).toBe('completed');
    expect(await made('Sin derecho')).toEqual({ models: 1, ontologies: 1 });
  });

  it('runs one import when two API processes are asked, and ends the work of a process that died', async () => {
    const packageId = await checked('Dos');
    const second = await bootRealApp({ graph: 'neo4j', multipart: true });
    try {
      const answers = await Promise.all([
        send('post', `/ontologies/packages/${packageId}/import`),
        send('post', `/ontologies/packages/${packageId}/import`, undefined, admin.token, second),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([202, 409]);
      expect((await ended(packageId)).status).toBe('completed');
      expect(await made('Dos')).toEqual({ models: 1, ontologies: 1 });

      // A row that says running and has no sign of life
      const dead = await db.ontologyPackageImport.create({
        data: {
          userId: admin.id,
          phase: 'import',
          status: 'running',
          claimToken: '00000000-0000-4000-8000-000000000001',
          heartbeatAt: new Date(Date.now() - 10 * 60_000),
          steps: [{ key: 'create_model', state: 'running' }],
        },
        select: { id: true },
      });
      const { JobRunner } = require('../src/common/jobs/job-runner');
      await second.module.get(JobRunner, { strict: false }).sweep('ontology_package');
      expect(await db.ontologyPackageImport.findUniqueOrThrow({ where: { id: dead.id }, select: { status: true, errorCode: true } })).toEqual({
        status: 'stopped',
        errorCode: 'interrupted',
      });
    } finally {
      await second.close();
    }
  });

  it('completes a check of a connection that does not answer, says which, and imports nothing', async () => {
    const { packageId } = await uploaded();
    await db.dataConnection.update({ where: { id: connectionB }, data: { port: 1 } });
    try {
      await send('post', `/ontologies/packages/${packageId}/check`, choices('Sin respuesta')).expect(202);
      const view = await ended(packageId);
      expect([view.status, view.check.passed, view.check.checkedAt]).toEqual(['completed', false, null]);
      expect(view.check.sources).toEqual([expect.objectContaining({ connectionName: 'Ventas B', status: 'could_not_be_checked', code: 'listing_failed' })]);
      expect((await send('post', `/ontologies/packages/${packageId}/import`).expect(409)).body.code).toBe('PACKAGE_NOT_CHECKED');
    } finally {
      await db.dataConnection.update({ where: { id: connectionB }, data: { port: pgSettings.port } });
    }
  });

  it('refuses hostile files', async () => {
    const ontology = JSON.stringify({ version: '0.3.0.dev0', name: 'Ventas', concepts: [] });
    const failed = async (file: Buffer) => {
      const view = await uploaded(file);
      expect([view.status, view.hasFile]).toEqual(['failed', false]);
      await db.ontologyPackageImport.deleteMany({});
      await forgetUploads();
      return view.errorCode;
    };

    expect((await upload(Buffer.from('not a zip file at all, only text'), admin.token).expect(400)).body.code).toBe('PACKAGE_UNREADABLE');
    await upload(packageFile, admin.token, 'ventas.txt').expect(400);

    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`${i}.json`, '{}']));
    expect(await failed(await zipOf(many))).toBe('PACKAGE_ENTRY_REFUSED');
    expect(await failed(await zipOf({ 'ontology.json': ontology, 'other.json': '{}' }))).toBe('PACKAGE_ENTRY_REFUSED');
    // A path: the same length as a known name, written into both headers
    const path = await zipOf({ 'ontology.json': ontology });
    const swapped = Buffer.from(path.toString('latin1').replaceAll('ontology.json', '../escape.txt'), 'latin1');
    expect(await failed(swapped)).toBe('PACKAGE_ENTRY_REFUSED');
    // The same name twice
    const two = await zipOf({ 'ontology.json': ontology, 'mapping.json': '{}' });
    const twice = Buffer.from(two.toString('latin1').replaceAll('mapping.json', 'ontology.jso'), 'latin1');
    expect(await failed(twice)).toBe('PACKAGE_ENTRY_REFUSED');
    // 70 MB of zeros in a few kilobytes
    expect(await failed(await zipOf({ 'ontology.json': Buffer.alloc(70 * 1024 * 1024) }))).toBe('PACKAGE_TOO_LARGE');
    expect(await failed(await zipOf({ 'ontology.json': ontology }, { manifest: { format: 'knecta.package/v2' } }))).toBe('PACKAGE_VERSION_UNSUPPORTED');
    const good = JSON.parse(await (await JSZip.loadAsync(await zipOf({ 'ontology.json': ontology }))).files['manifest.json'].async('string'));
    expect(await failed(await zipOf({ 'ontology.json': `${ontology} ` }, { manifest: good }))).toBe('PACKAGE_DAMAGED');
  });

  it('refuses a dataset query that writes', async () => {
    const made_ = await JSZip.loadAsync(packageFile);
    const entries: Record<string, string> = {};
    for (const name of Object.keys(made_.files)) entries[name] = await made_.files[name].async('string');
    const manifest = JSON.parse(entries['manifest.json']);
    const model = JSON.parse(entries['semantic-model.json']);
    model.semantic_model[0].datasets.push({ name: 'mala', source: 'DELETE FROM main.product', primary_key: ['productid'] });
    const changed = JSON.stringify(model);
    delete entries['manifest.json'];
    entries['semantic-model.json'] = changed;
    manifest.files['semantic-model.json'] = { bytes: Buffer.byteLength(changed), sha256: createHash('sha256').update(changed).digest('hex') };

    const { packageId } = await uploaded(await zipOf(entries, { manifest }));
    let view = (await send('get', `/ontologies/packages/${packageId}`)).body.data;
    if (view.status === 'completed') {
      await send('post', `/ontologies/packages/${packageId}/check`, choices('Mala')).expect(202);
      view = await ended(packageId);
      expect(view.check?.passed ?? false).toBe(false);
      await send('post', `/ontologies/packages/${packageId}/import`).expect(409);
    } else {
      expect(view.errorCode).toBe('PACKAGE_INVALID');
    }
    expect(await made('Mala')).toEqual({ models: 0, ontologies: 0 });
  });

  it('shows a package to its uploader alone, and wants every permission and the connection', async () => {
    const { packageId } = await uploaded();
    const other = await makeUser('luis.herrera@example.test', 'admin');
    for (const [method, path] of [
      ['get', ''],
      ['post', '/check'],
      ['post', '/import'],
      ['post', '/continue'],
      ['post', '/cancel'],
      ['delete', ''],
    ] as const) {
      const body = path === '/check' ? choices('Ajena') : undefined;
      const res = await send(method, `/ontologies/packages/${packageId}${path}`, body, other.token);
      expect([path, res.status, res.body.code]).toEqual([path, 404, 'PACKAGE_NOT_FOUND']);
    }

    const contributor = await makeUser('marta.ruiz@example.test', 'contributor');
    const own = await uploaded(packageFile, contributor.token);
    const refused = await send('post', `/ontologies/packages/${own.packageId}/check`, choices('Sin conexion'), contributor.token).expect(404);
    // The answer of an unknown id
    expect(refused.body.message).toBe(`Connection with ID ${connectionB} not found`);

    for (const missing of ['ontologies:write', 'semantic_models:write', 'connections:read']) {
      const permissions = await db.permission.findMany({
        where: { name: { in: ['ontologies:write', 'semantic_models:write', 'connections:read'].filter((p) => p !== missing) } },
      });
      const name = `without_${missing.replace(':', '_')}`;
      await db.role.create({ data: { name, rolePermissions: { create: permissions.map((p) => ({ permissionId: p.id })) } } });
      const person = await makeUser(`${name}@example.test`, name);
      expect([missing, (await upload(packageFile, person.token)).status]).toEqual([missing, 403]);
    }
  });

  it('keeps at most five packages a person, and forgets a file after a day without use', async () => {
    for (let i = 0; i < 5; i++) await uploaded();
    expect((await upload(packageFile).expect(409)).body.code).toBe('PACKAGE_LIMIT');
    const { OntologyPackageImportService } = require('../src/ontologies/package/ontology-package-import.service');
    const service = real.module.get(OntologyPackageImportService, { strict: false }) as { purgeFiles(now?: number): Promise<number> };
    expect(await service.purgeFiles()).toBe(0);
    expect(await service.purgeFiles(Date.now() + 25 * 60 * 60 * 1000)).toBe(5);
    expect(await db.ontologyPackageImport.count({ where: { file: { not: null } } })).toBe(0);
  });
});
