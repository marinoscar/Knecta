/**
 * OSL.10 (#1513): the export of an ontology package, through the real API and a
 * real PostgreSQL: the job, the entries against the manifest, what is never in
 * the file, and who gets none.
 *
 * Opt-in, with EXCEL_EXPORT_IT_DATABASE as `ontology-excel.pg...` has it: this
 * spec drops, creates, migrates and drops `<that name>_package`, on the server
 * of the AUTH_E2E_PG_* variables. No Neo4j: the graph is stubbed.
 *   EXCEL_EXPORT_IT_DATABASE=excel_export npx jest --config ./test/jest.config.js -w 1 'ontology-package\.pg'
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { load } from 'js-yaml';
import JSZip = require('jszip');
import { join } from 'path';
import request from 'supertest';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { packageManifestSchema } from '../src/ontologies/package/package-format';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type BootOptions, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const database = process.env.EXCEL_EXPORT_IT_DATABASE ? `${process.env.EXCEL_EXPORT_IT_DATABASE}_package` : undefined;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

const SECRET = 'zzSECRETzz';
const binary = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

/** The example model, with a secret among the sample values of a field, in both places they are kept. */
function markedModel(): any {
  const model = load(readFileSync(join(__dirname, '../../../examples/adventure-works/semantic-model.yaml'), 'utf8')) as any;
  const [first, second] = model.semantic_model[0].datasets[0].fields;
  first.custom_extensions = [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: 'text', sample_data: [`${SECRET}-ext`] } }) }];
  second.ai_context = { data_type: 'text', sample_data: [`${SECRET}-context`] };
  return model;
}

/** A graph in which nothing is stored. */
function emptyGraph(): BootOptions['providers'] {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { NeoGraphService } = require('../src/neo-graph/neo-graph.service');
  const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const tx = { run: async () => ({ records: [], summary: { counters: { updates: () => ({}) } } }) };
  const work = async (fn: (t: typeof tx) => unknown) => fn(tx);
  const graph = {
    onModuleInit: async () => undefined,
    onModuleDestroy: async () => undefined,
    verifyConnectivity: async () => undefined,
    readTransaction: work,
    writeTransaction: work,
    getSession: () => ({ executeRead: work, executeWrite: work, run: tx.run, close: async () => undefined }),
  };
  return [
    { provide: NeoGraphService, useValue: graph },
    { provide: NeoOntologyService, useValue: new NeoOntologyService(graph, {}, {}) },
  ];
}

describeIfDb('Ontology package export (PostgreSQL, #1513)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;
  let sign: (id: string, email: string, role: string) => string;

  const send = (method: 'get' | 'post', path: string, body?: object, as = token) => {
    const sent = request(real.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${as}`);
    return body ? sent.send(body) : sent;
  };

  async function makeUser(email: string, roleName: string): Promise<string> {
    const role = await db.role.findUniqueOrThrow({ where: { name: roleName } });
    return (await db.user.create({ data: { email, userRoles: { create: { roleId: role.id } } } })).id;
  }

  async function makeOntology(name: string, semanticModel?: unknown) {
    let semanticModelId: string | null = null;
    let connectionId: string | null = null;
    if (semanticModel) {
      connectionId = randomUUID();
      await db.dataConnection.create({
        data: {
          id: connectionId,
          name: `Ventas ${connectionId.slice(0, 8)}`,
          dbType: 'postgresql',
          host: `${SECRET}-host`,
          port: 54329,
          username: `${SECRET}-user`,
          encryptedCredential: `${SECRET}-password`,
          options: { note: `${SECRET}-option` },
          ownerUserId: userId,
        },
      });
      const model = await db.semanticModel.create({
        data: {
          name: `model-${connectionId}`,
          status: 'ready',
          connectionId,
          databaseName: 'adventureworks',
          model: semanticModel as Prisma.InputJsonValue,
          ownerUserId: userId,
          generationContext: `${SECRET}-context-text`,
          sources: { create: { key: 'main', position: 0, connectionId, databaseName: 'adventureworks' } },
        },
      });
      semanticModelId = model.id;
    }
    const ontology = await db.ontology.create({
      data: { name, status: 'ready', semanticModelId, createdByUserId: userId, ownerUserId: userId },
    });
    return { id: ontology.id, semanticModelId, connectionId };
  }

  async function ended(ontologyId: string, jobId: string, as = token) {
    let job: any;
    for (let i = 0; i < 600; i++) {
      job = (await send('get', `/ontologies/${ontologyId}/package/jobs/${jobId}`, undefined, as).expect(200)).body.data;
      if (job.progress.status !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The job did not end');
  }

  async function exported(ontologyId: string) {
    const started = (await send('post', `/ontologies/${ontologyId}/package/export`).expect(202)).body.data;
    const job = await ended(ontologyId, started.jobId);
    expect(job.progress).toMatchObject({ kind: 'package_export', status: 'completed', percent: 100 });
    const download = await send('get', `/ontologies/${ontologyId}/package/jobs/${started.jobId}/file`).buffer(true).parse(binary).expect(200);
    const zip = await JSZip.loadAsync(download.body as Buffer);
    const entries: Record<string, Buffer> = {};
    for (const name of Object.keys(zip.files)) entries[name] = await zip.files[name].async('nodebuffer');
    const json = (name: string) => JSON.parse(entries[name].toString('utf8'));
    const manifest = packageManifestSchema.parse(json('manifest.json'));
    // Every entry but the manifest, with its size and hash
    expect(Object.keys(manifest.files).sort()).toEqual(Object.keys(entries).filter((n) => n !== 'manifest.json').sort());
    for (const [name, facts] of Object.entries(manifest.files)) {
      expect(facts).toEqual({ bytes: entries[name].length, sha256: createHash('sha256').update(entries[name]).digest('hex') });
    }
    return { job, download, entries, manifest, json, jobId: started.jobId as string };
  }

  beforeAll(async () => {
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ providers: emptyGraph() });
    db = prismaFor(database!);
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    const jwt = real.module.get(JwtService, { strict: false });
    sign = (id, email, role) => jwt.sign({ sub: id, email, roles: [role] });
    userId = await makeUser('ana.morales@example.test', 'admin');
    token = sign(userId, 'ana.morales@example.test', 'admin');
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (database) await dropDatabase(database);
  });

  it('holds the ontology, its data links and its model, and none of what it says it lacks', async () => {
    const { id, semanticModelId } = await makeOntology('Adventure Works', markedModel());
    await send('post', `/ontologies/${id}/business/seed`, {}).expect((res) => expect([200, 201]).toContain(res.status));

    // A secret in every other place the contract names
    const semantic = semanticModelId!;
    await db.semanticModelContextPart.create({ data: { semanticModelId: semantic, position: 0, title: `${SECRET}.md`, text: `${SECRET}-part` } });
    await db.dataAgentVerifiedQuery.create({ data: { ontologyId: id, question: `${SECRET}-question`, sql: `select '${SECRET}'` } });
    await db.semanticModelElement.create({
      data: { semanticModelId: semantic, kind: 'metric', key: `${SECRET}-rejected`, reviewStatus: 'rejected', inModel: false, proposal: { name: SECRET } },
    });
    const run = await db.ontologyDoctorRun.create({ data: { ontologyId: id, tier: 'quick', trigger: 'manual', status: 'completed' } });
    await db.ontologyDoctorFinding.create({
      data: {
        runId: run.id, ontologyId: id, fingerprint: 'f'.repeat(64), code: 'x', severity: 'info', layer: 'model',
        subject: { name: SECRET }, affects: {}, evidence: { note: SECRET }, treatment: {}, firstSeenAt: new Date(),
      },
    });
    await db.dataChat.create({
      data: { name: `${SECRET}-chat`, ontologyId: id, ownerId: userId, messages: { create: { role: 'user', content: `${SECRET}-answer` } } },
    });
    const other = await makeUser(`${SECRET}@example.test`, 'viewer');
    await db.accessGrant.create({ data: { subject: 'user', userId: other, ontologyId: id, level: 'use' } });
    await db.changeVersion.updateMany({ where: { ontologyId: id }, data: { pinName: `${SECRET}-pin`, reason: `${SECRET}-reason` } });
    await db.ontologyFieldValue.create({ data: { ontologyId: id, datasetName: 'product', fieldName: 'name', value: SECRET, valueNormalized: SECRET } });

    const { job, download, entries, manifest, json } = await exported(id);

    expect(download.headers['content-type']).toBe('application/zip');
    expect(download.headers['content-disposition']).toBe('attachment; filename="Adventure_Works.knecta.zip"');
    expect(job.file).toMatchObject({ name: 'Adventure_Works.knecta.zip' });
    expect(job.progress.steps.map((s: any) => [s.key, s.state])).toEqual([
      ['read_content', 'done'], ['read_model', 'done'], ['write_package', 'done'], ['store_file', 'done'],
    ]);
    expect(Object.keys(entries).sort()).toEqual(['README.txt', 'manifest.json', 'mapping.json', 'ontology.json', 'semantic-model.json']);
    for (const [name, bytes] of Object.entries(entries)) {
      const text = bytes.toString('utf8');
      expect([name, text.includes(SECRET)]).toEqual([name, false]);
      expect([name, text.includes('54329')]).toEqual([name, false]);
    }
    expect(manifest.ontology).toMatchObject({ id, name: 'Adventure Works', concepts: 14 });
    expect(manifest.semanticModel).toMatchObject({ id: semantic, sources: [{ key: 'main', dbType: 'postgresql', databaseName: 'adventureworks' }] });
    expect(manifest.semanticModel!.tables).toBe(json('semantic-model.json').semantic_model[0].datasets.length);
    expect(manifest.notIncluded).toEqual(expect.arrayContaining(['verified_questions', 'generation_context', 'review_decisions', 'check_up_results']));

    // Each document on its own passes the existing checks
    expect(checkOssieDocument(json('semantic-model.json')).schema.valid).toBe(true);
    const document = entries['semantic-model.json'].toString('utf8');
    const validated = (await send('post', `/semantic-models/${semantic}/validate`, { document }).expect(200)).body.data;
    expect(validated.knecta.problems).toEqual([]);
    expect(validated.ossie).toMatchObject({ valid: true });
    const copy = await makeOntology('Adventure Works copy', markedModel());
    await send('post', `/ontologies/${copy.id}/business/import`, { mode: 'replace', ontology: json('ontology.json'), mapping: json('mapping.json'), dataLinks: 'use_fitting' })
      .expect((r) => expect([200, 201]).toContain(r.status));
    expect(await db.ontologyConcept.count({ where: { ontologyId: copy.id, type: 'entity' } })).toBe(14);
    expect(await db.ontologyConceptMapping.count({ where: { ontologyId: copy.id } })).toBe(await db.ontologyConceptMapping.count({ where: { ontologyId: id } }));

    const audit = await db.auditEvent.findMany({ where: { action: 'ontology.package_exported', targetId: id } });
    expect(audit).toHaveLength(1);
    expect(audit[0].meta).toMatchObject({ ontologyId: id, semanticModelId: semantic, concepts: 14 });
    expect(JSON.stringify(audit[0].meta)).not.toContain('Adventure');
    expect(real.output.text).not.toContain(SECRET);

    const mine = (await send('get', '/jobs/mine').expect(200)).body.data.items;
    expect(mine).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'package_export', href: `/ontologies/${id}?package=${job.jobId}` })]));
  });

  it('gives an ontology without a semantic model a package with the ontology alone', async () => {
    const { id } = await makeOntology('Ventas');
    await send('post', `/ontologies/${id}/business/concepts`, { name: 'Cliente', type: 'EntityType' }).expect(201);

    const { job, entries, manifest } = await exported(id);

    expect(Object.keys(entries).sort()).toEqual(['README.txt', 'manifest.json', 'ontology.json']);
    expect(manifest.semanticModel).toBeNull();
    expect(job.progress.steps[1]).toMatchObject({ key: 'read_model', state: 'skipped', errorCode: 'not_needed' });
  });

  it('gives no job and no file to a person who may not use the model, and never names it', async () => {
    const { id, semanticModelId } = await makeOntology('Compras', markedModel());
    const email = 'luis.herrera@example.test';
    const person = await makeUser(email, 'contributor');
    const as = sign(person, email, 'contributor');
    await db.accessGrant.create({ data: { subject: 'user', userId: person, ontologyId: id, level: 'use' } });

    const refused = await send('post', `/ontologies/${id}/package/export`, undefined, as).expect(403);
    expect(refused.body.code).toBe('PACKAGE_MODEL_NO_ACCESS');
    expect(JSON.stringify(refused.body)).not.toContain('model-');
    expect(await db.excelJob.count({ where: { userId: person } })).toBe(0);

    const grant = await db.accessGrant.create({ data: { subject: 'user', userId: person, semanticModelId: semanticModelId!, level: 'use' } });
    const started = (await send('post', `/ontologies/${id}/package/export`, undefined, as).expect(202)).body.data;
    expect((await ended(id, started.jobId, as)).progress.status).toBe('completed');
    const file = `/ontologies/${id}/package/jobs/${started.jobId}/file`;
    await send('get', file, undefined, as).expect(200);
    // Another person's job is not there, administrators included
    await send('get', file).expect(404);
    // Nor is it an Excel job
    await send('get', `/ontologies/${id}/business/excel/jobs/${started.jobId}`, undefined, as).expect(404);

    await db.accessGrant.delete({ where: { id: grant.id } });
    expect((await send('get', file, undefined, as).expect(403)).body.code).toBe('PACKAGE_MODEL_NO_ACCESS');
  });

  it('refuses an ontology that is being deleted, and ends a package that is too large', async () => {
    const gone = await makeOntology('Retirada');
    await db.ontology.update({ where: { id: gone.id }, data: { status: 'deleting' } });
    expect((await send('post', `/ontologies/${gone.id}/package/export`).expect(409)).body.code).toBe('ONTOLOGY_DELETING');

    // Text that does not compress: more than 20 MB as a file
    const large = markedModel();
    large.semantic_model[0].datasets[0].description = require('crypto').randomBytes(22 * 1024 * 1024).toString('base64');
    const { id } = await makeOntology('Grande', large);
    const started = (await send('post', `/ontologies/${id}/package/export`).expect(202)).body.data;
    const job = await ended(id, started.jobId);
    expect(job.progress).toMatchObject({ status: 'failed', errorCode: 'package_too_large' });
    await send('get', `/ontologies/${id}/package/jobs/${started.jobId}/file`).expect(409);
    expect((await send('get', `/ontologies/${id}/package/jobs/latest`).expect(200)).body.data.jobId).toBe(started.jobId);
  });
});
