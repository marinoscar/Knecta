import request from 'supertest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import {
  createMockAdminUser,
  createMockContributorUser,
  createMockViewerUser,
  authHeader,
  TestUser,
} from './helpers/auth-mock.helper';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';

/**
 * Business layer API (BO.4): /api/ontologies/:id/business. Reads need
 * ontologies:read, writes ontologies:write. The four tables are an in-memory
 * store (test/helpers/business-store.fake.ts) so whole write flows run.
 */
const FIXTURES = join(__dirname, 'fixtures/ossie');
const fixtureText = (file: string) => readFileSync(join(FIXTURES, file), 'utf8');
const fixture = <T = any>(file: string): T => load(fixtureText(file)) as T;

describe('Business ontology API (Integration)', () => {
  let context: TestContext;
  let store: BusinessStore;
  let refreshSpy: jest.SpyInstance;
  const ontologyId = '44444444-4444-4444-8444-444444444444';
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
    store = installBusinessStore(context.prismaMock);
    store.ontologies.set(ontologyId, {
      id: ontologyId,
      name: 'Upstream',
      description: 'Upstream operations',
      semanticModel: {
        name: 'upstream_warehouse',
        model: { semantic_model: [{ datasets: [{ name: 'well_master', fields: [{ name: 'uwi' }, { name: 'field_id' }] }, { name: 'fields', fields: [{ name: 'id' }] }] }] },
      },
    });
    refreshSpy = jest.spyOn(context.module.get(BusinessProjectionService), 'refresh');
  });

  afterEach(() => refreshSpy.mockRestore());

  const field = {
    name: 'Field',
    type: 'EntityType',
    description: 'An oil field.',
    annotations: { 'knecta:domain': 'Wells' },
  };
  const well = {
    name: 'Well',
    type: 'EntityType',
    description: 'A drilled hole.',
    annotations: { 'knecta:domain': 'Wells', 'knecta:display_name': 'Well', 'vendor:x': { keep: true } },
    relationships: [
      { name: 'belongs_to', roles: [{ concept: 'Field' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} belongs to {Field}', '{Field} contains {Well}'] },
    ],
  };

  async function create(user: TestUser, body: unknown, expected = 201) {
    return request(server()).post(`${base}/concepts`).set(authHeader(user.accessToken)).send(body).expect(expected);
  }

  const audits = () => context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data);

  it('requires authentication', async () => {
    await request(server()).get(base).expect(401);
    await request(server()).post(`${base}/concepts`).send(field).expect(401);
  });

  it('GET /business answers an empty model before the first write', async () => {
    const viewer = await createMockViewerUser(context);
    const res = await request(server()).get(base).set(authHeader(viewer.accessToken)).expect(200);
    expect(res.body.data).toMatchObject({
      ontologyId,
      exists: false,
      name: 'Upstream',
      version: 0,
      specVersion: '0.3.0.dev0',
      counts: { concepts: 0, entityTypes: 0, valueTypes: 0, relationships: 0, mappings: 0, domains: 0 },
    });
  });

  it('404 for an unknown ontology', async () => {
    const viewer = await createMockViewerUser(context);
    await request(server()).get(`/api/ontologies/55555555-5555-4555-8555-555555555555/business`).set(authHeader(viewer.accessToken)).expect(404);
  });

  describe('viewer (ontologies:read only)', () => {
    it('reads every endpoint and gets 403 on every write, changing nothing', async () => {
      const contributor = await createMockContributorUser(context);
      await create(contributor, field);
      const viewer = await createMockViewerUser(context);
      const auth = authHeader(viewer.accessToken);

      await request(server()).get(base).set(auth).expect(200);
      await request(server()).get(`${base}/concepts/Field`).set(auth).expect(200);
      await request(server()).get(`${base}/concepts/Field/mapping`).set(auth).expect(200);
      await request(server()).get(`${base}/concepts/Field/export`).set(auth).expect(200);
      await request(server()).get(`${base}/export`).set(auth).expect(200);
      await request(server()).get(`${base}/export?part=mapping&format=json`).set(auth).expect(200);

      const before = JSON.stringify(store);
      await request(server()).post(`${base}/concepts`).set(auth).send(well).expect(403);
      await request(server()).put(`${base}/concepts/Field`).set(auth).set('If-Match', '"1"').send(field).expect(403);
      await request(server()).delete(`${base}/concepts/Field`).set(auth).expect(403);
      await request(server()).put(`${base}/concepts/Field/mapping`).set(auth).send({}).expect(403);
      await request(server()).post(`${base}/validate`).set(auth).send({ concept: field }).expect(403);
      await request(server()).post(`${base}/import`).set(auth).send({ mode: 'replace', ontology: { version: '0.3.0.dev0', name: 'X', concepts: [] } }).expect(403);
      expect(JSON.stringify(store)).toBe(before);
    });
  });

  describe.each([
    ['admin', createMockAdminUser],
    ['contributor', createMockContributorUser],
  ])('%s (ontologies:write)', (_role, makeUser) => {
    let user: TestUser;
    beforeEach(async () => {
      user = await makeUser(context);
    });

    it('creates concepts, lazily creating the business model, and reads them back', async () => {
      const first = await create(user, field);
      expect(first.headers.etag).toBe('"1"');
      expect(first.body.data.concept).toMatchObject({ name: 'Field', version: 1, origin: 'user', domain: 'Wells' });
      expect(first.body.data.layerVersion).toBe(1);
      expect(store.models).toHaveLength(1);
      expect(store.models[0]).toMatchObject({ ontologyId, name: 'Upstream', version: 1 });

      const second = await create(user, well);
      expect(second.body.data.layerVersion).toBe(2);
      expect(second.body.data.concept.links).toEqual([
        expect.objectContaining({ key: 'Well.belongs_to', kind: 'link', concepts: ['Field'], multiplicity: 'ManyToOne' }),
      ]);

      const got = await request(server()).get(`${base}/concepts/Field`).set(authHeader(user.accessToken)).expect(200);
      expect(got.headers.etag).toBe('"1"');
      expect(got.body.data.referencedBy).toEqual(['Well']);

      const model = await request(server()).get(base).set(authHeader(user.accessToken)).expect(200);
      expect(model.body.data).toMatchObject({ exists: true, version: 2, counts: { concepts: 2, entityTypes: 2, relationships: 1, mappings: 0 } });
      expect(refreshSpy).toHaveBeenCalledWith(ontologyId, ['Well']);
    });

    it('409 when the concept name exists', async () => {
      await create(user, field);
      const res = await create(user, field, 409);
      expect(res.body.details).toMatchObject({ reason: 'exists', concept: 'Field' });
    });

    it('PUT with an unknown reference returns 422 with unknown_reference, a path and a suggestion', async () => {
      await create(user, field);
      await create(user, well);
      const bad = { ...well, relationships: [{ ...well.relationships[0], roles: [{ concept: 'Feild' }], verbalizes: ['{Well} belongs to {Feild}'] }] };
      const res = await request(server())
        .put(`${base}/concepts/Well`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send(bad)
        .expect(422);
      const problem = res.body.details.problems.find((p: any) => p.code === 'unknown_reference');
      expect(problem).toMatchObject({
        severity: 'error',
        document: 'ontology',
        path: '/concepts/1/relationships/0/roles/0/concept',
        suggestion: 'Field',
        concept: 'Well',
        conceptPath: '/relationships/0/roles/0/concept',
      });
      expect(store.concepts.find((c) => c.name === 'Well').version).toBe(1);
    });

    it('PUT needs If-Match (428) and refuses a stale version (409)', async () => {
      await create(user, field);
      await request(server()).put(`${base}/concepts/Field`).set(authHeader(user.accessToken)).send(field).expect(428);
      const ok = await request(server())
        .put(`${base}/concepts/Field`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ ...field, description: 'A producing field.' })
        .expect(200);
      expect(ok.headers.etag).toBe('"2"');
      const stale = await request(server())
        .put(`${base}/concepts/Field`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send(field)
        .expect(409);
      expect(stale.body.details).toMatchObject({ reason: 'stale', currentVersion: 2 });
    });

    it('returns warnings with the 200', async () => {
      await create(user, field);
      const res = await request(server())
        .put(`${base}/concepts/Field/mapping`)
        .set(authHeader(user.accessToken))
        .send({ object_mappings: [{ expression: 'fieldz.id' }] })
        .expect(200);
      expect(res.body.data.warnings).toEqual([expect.objectContaining({ severity: 'warning', code: 'unknown_mapping_target', suggestion: 'fields' })]);
      expect(res.body.data.mapping).toEqual({ concept: 'Field', object_mappings: [{ expression: 'fieldz.id' }] });
      expect(res.body.data.version).toBe(2);
    });

    it('renames a concept and rewrites every reference in one write', async () => {
      await create(user, field);
      await create(user, well);
      await create(user, { name: 'OffshoreWell', type: 'EntityType', extends: ['Well'], requires: ['Well.belongs_to IS NOT NULL'] });
      await request(server())
        .put(`${base}/concepts/Well/mapping`)
        .set(authHeader(user.accessToken))
        .send({
          object_mappings: [{ expression: 'well_master.uwi' }],
          link_mappings: [{ object_mapping: { expression: 'well_master.uwi' }, children: [{ relationship: 'Well.belongs_to', object_mapping: { concept: 'Field', expression: 'well_master.field_id' } }] }],
        })
        .expect(200);
      await request(server())
        .put(`${base}/concepts/Field/mapping`)
        .set(authHeader(user.accessToken))
        .send({ object_mappings: [{ expression: 'fields.id' }] })
        .expect(200);

      const res = await request(server())
        .put(`${base}/concepts/Field`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"2"')
        .send({ ...field, name: 'OilField' })
        .expect(200);
      expect(res.body.data).toMatchObject({ renamedFrom: 'Field', rewritten: ['Well'] });
      expect(res.body.data.concept).toMatchObject({ name: 'OilField', version: 3, referencedBy: ['Well'], hasMapping: true });

      const ontology = load((await request(server()).get(`${base}/export`).set(authHeader(user.accessToken)).expect(200)).text) as any;
      const wellDoc = ontology.concepts.find((c: any) => c.name === 'Well');
      expect(wellDoc.relationships[0].roles).toEqual([{ concept: 'OilField' }]);
      expect(wellDoc.relationships[0].verbalizes).toEqual(['{Well} belongs to {OilField}', '{OilField} contains {Well}']);
      expect(ontology.concepts.map((c: any) => c.name)).toEqual(['OilField', 'Well', 'OffshoreWell']);

      const mapping = load((await request(server()).get(`${base}/export?part=mapping`).set(authHeader(user.accessToken)).expect(200)).text) as any;
      expect(mapping.concept_mappings.map((m: any) => m.concept)).toEqual(['OilField', 'Well']);
      expect(mapping.concept_mappings[1].link_mappings[0].children[0].object_mapping.concept).toBe('OilField');

      // Renaming Well rewrites extends, the role owner placeholder, rules and the qualified relationship name
      const wellNow = await request(server()).get(`${base}/concepts/Well`).set(authHeader(user.accessToken)).expect(200);
      await request(server())
        .put(`${base}/concepts/Well`)
        .set(authHeader(user.accessToken))
        .set('If-Match', `"${wellNow.body.data.version}"`)
        .send({ ...wellNow.body.data.document, name: 'Borehole' })
        .expect(200);
      const after = load((await request(server()).get(`${base}/export`).set(authHeader(user.accessToken))).text) as any;
      const offshore = after.concepts.find((c: any) => c.name === 'OffshoreWell');
      expect(offshore.extends).toEqual(['Borehole']);
      expect(offshore.requires).toEqual(['Borehole.belongs_to IS NOT NULL']);
      expect(after.concepts.find((c: any) => c.name === 'Borehole').relationships[0].verbalizes[0]).toBe('{Borehole} belongs to {OilField}');
      const mapAfter = load((await request(server()).get(`${base}/export?part=mapping`).set(authHeader(user.accessToken))).text) as any;
      expect(mapAfter.concept_mappings[1]).toMatchObject({ concept: 'Borehole' });
      expect(mapAfter.concept_mappings[1].link_mappings[0].children[0].relationship).toBe('Borehole.belongs_to');
    });

    it('refuses to delete a referenced concept and deletes an unreferenced one', async () => {
      await create(user, field);
      await create(user, well);
      const res = await request(server()).delete(`${base}/concepts/Field`).set(authHeader(user.accessToken)).expect(409);
      expect(res.body.details).toMatchObject({ reason: 'referenced', concepts: ['Well'] });
      expect(store.concepts).toHaveLength(2);

      await request(server()).delete(`${base}/concepts/Well`).set(authHeader(user.accessToken)).expect(204);
      await request(server()).delete(`${base}/concepts/Field`).set(authHeader(user.accessToken)).expect(204);
      expect(store.concepts).toHaveLength(0);
      expect(store.relationships).toHaveLength(0);
      await request(server()).get(`${base}/concepts/Field`).set(authHeader(user.accessToken)).expect(404);
    });

    it('validates without saving', async () => {
      await create(user, field);
      const res = await request(server())
        .post(`${base}/validate`)
        .set(authHeader(user.accessToken))
        .send({ concept: { ...well, extends: ['Asett'] } })
        .expect(200);
      expect(res.body.data.valid).toBe(false);
      expect(res.body.data.problems).toEqual([expect.objectContaining({ code: 'unknown_reference', concept: 'Well', conceptPath: '/extends/0' })]);
      const ok = await request(server()).post(`${base}/validate`).set(authHeader(user.accessToken)).send({ concept: well }).expect(200);
      expect(ok.body.data).toEqual({ valid: true, problems: [] });
      expect(store.concepts).toHaveLength(1);
    });
  });

  describe('import and export', () => {
    /** An export says where it comes from (OSL.8): the rest of it is what was imported. */
    const bare = (doc: any) => {
      const { 'knecta:export': facts, ...annotations } = doc.annotations ?? {};
      expect(facts).toMatchObject({ ontology_id: ontologyId });
      const { annotations: _annotations, ...rest } = doc;
      return Object.keys(annotations).length > 0 ? { ...rest, annotations } : rest;
    };

    it.each(['flights', 'people', 'sap_business_partner'])(
      'export then import (replace) of the %s example is lossless',
      async (name) => {
        const user = await createMockContributorUser(context);
        const auth = authHeader(user.accessToken);
        // Stored as Knecta stores a model: wrapped, and named other than its row.
        const stored = fixture(`${name}.semantic_model.yaml`);
        store.ontologies.get(ontologyId).semanticModel = { name: 'sm', model: { semantic_model: [{ ...stored, name: 'inner_name' }] } };

        const imported = await request(server())
          .post(`${base}/import`)
          .set(auth)
          .send({ mode: 'replace', ontology: fixtureText(`${name}.ontology.yaml`), mapping: fixtureText(`${name}.mapping.yaml`) })
          .expect(200);
        const original = fixture(`${name}.ontology.yaml`);
        const originalMapping = fixture(`${name}.mapping.yaml`);
        expect(imported.body.data).toMatchObject({ dryRun: false, valid: true, removed: [], changed: [] });
        expect(imported.body.data.added).toHaveLength(original.concepts.length);

        const yaml = await request(server()).get(`${base}/export?part=ontology&format=yaml`).set(auth).expect(200);
        expect(yaml.headers['content-type']).toContain('application/yaml');
        expect(yaml.headers['content-disposition']).toBe(`attachment; filename="${original.name}.ontology.yaml"`);
        expect(bare(load(yaml.text))).toEqual({ ...original, version: '0.3.0.dev0' });

        const mapping = await request(server()).get(`${base}/export?part=mapping&format=json`).set(auth).expect(200);
        expect(mapping.headers['content-disposition']).toBe(`attachment; filename="${original.name}.mapping.json"`);
        const exported = JSON.parse(mapping.text);
        const byConcept = (list: any[]) => [...list].sort((a, b) => a.concept.localeCompare(b.concept));
        expect(byConcept(exported.concept_mappings)).toEqual(byConcept(originalMapping.concept_mappings));
        expect(exported).toMatchObject({
          version: '0.3.0.dev0',
          ontology_ref: { name: original.name, iri: `./${original.name}.ontology.json` },
          semantic_model_ref: { name: 'inner_name', iri: './sm.ossie-0.3.json' },
        });

        // Importing the export again changes nothing
        const again = await request(server())
          .post(`${base}/import`)
          .set(auth)
          .send({ mode: 'replace', ontology: yaml.text, mapping: exported })
          .expect(200);
        expect(again.body.data).toMatchObject({ added: [], changed: [], removed: [] });
        expect(bare(load((await request(server()).get(`${base}/export`).set(auth)).text))).toEqual({ ...original, version: '0.3.0.dev0' });

        // The YAML download, iri references included, merges back without a change (#766)
        const mappingYaml = await request(server()).get(`${base}/export?part=mapping`).set(auth).expect(200);
        const merged = await request(server())
          .post(`${base}/import`)
          .set(auth)
          .send({ mode: 'merge', ontology: yaml.text, mapping: mappingYaml.text })
          .expect(200);
        expect(merged.body.data).toMatchObject({ valid: true, added: [], changed: [], removed: [] });

        const concept = original.concepts[0];
        const one = await request(server()).get(`${base}/concepts/${encodeURIComponent(concept.name)}/export?format=json`).set(auth).expect(200);
        expect(one.headers['content-disposition']).toBe(`attachment; filename="${concept.name}.json"`);
        expect(JSON.parse(one.text)).toEqual(concept);
      },
    );

    it('a dry run returns the diff and the problems and writes nothing', async () => {
      const user = await createMockContributorUser(context);
      await create(user, field);
      await create(user, { name: 'Lease', type: 'EntityType' });
      const before = JSON.stringify(store);
      const res = await request(server())
        .post(`${base}/import`)
        .set(authHeader(user.accessToken))
        .send({ mode: 'replace', dryRun: true, ontology: { version: '0.3.0.dev0', name: 'Upstream', concepts: [{ ...field, description: 'changed' }, well] } })
        .expect(200);
      expect(res.body.data).toMatchObject({ dryRun: true, valid: true, added: ['Well'], changed: ['Field'], removed: ['Lease'], problems: [] });
      expect(JSON.stringify(store)).toBe(before);

      const bad = await request(server())
        .post(`${base}/import`)
        .set(authHeader(user.accessToken))
        .send({ mode: 'merge', dryRun: true, ontology: { version: '0.3.0.dev0', name: 'Upstream', concepts: [{ name: 'Rig', type: 'EntityType', extends: ['Nope'] }] } })
        .expect(200);
      expect(bad.body.data).toMatchObject({ dryRun: true, valid: false, added: ['Rig'], changed: [], removed: [] });
      expect(bad.body.data.problems[0]).toMatchObject({ code: 'unknown_reference', concept: 'Rig' });
      expect(JSON.stringify(store)).toBe(before);
    });

    it('merge adds and replaces by name and keeps the rest; a bad import is 422', async () => {
      const user = await createMockContributorUser(context);
      await create(user, field);
      await create(user, { name: 'Lease', type: 'EntityType' });
      const res = await request(server())
        .post(`${base}/import`)
        .set(authHeader(user.accessToken))
        .send({ mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'Other', concepts: [{ ...field, description: 'merged' }, well] } })
        .expect(200);
      expect(res.body.data).toMatchObject({ added: ['Well'], changed: ['Field'], removed: [] });
      const doc = load((await request(server()).get(`${base}/export`).set(authHeader(user.accessToken))).text) as any;
      expect(doc.name).toBe('Upstream');
      expect(doc.concepts.map((c: any) => c.name)).toEqual(['Field', 'Lease', 'Well']);
      expect(store.concepts.find((c) => c.name === 'Well').origin).toBe('import');

      await request(server())
        .post(`${base}/import`)
        .set(authHeader(user.accessToken))
        .send({ mode: 'merge', ontology: 'name: [unclosed' })
        .expect(422);
      await request(server())
        .post(`${base}/import`)
        .set(authHeader(user.accessToken))
        .set('If-Match', '"1"')
        .send({ mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'X', concepts: [] } })
        .expect(409);
    });
  });

  describe('the ontology document version (#767)', () => {
    const concepts = [{ name: 'Rig', type: 'EntityType' }];

    it.each([
      ['no', {}, ''],
      ['a wrong', { version: '0.2.0' }, '/version'],
    ])('import and validate refuse a document with %s version, writing nothing', async (_what, version, path) => {
      const user = await createMockContributorUser(context);
      const auth = authHeader(user.accessToken);
      await create(user, field);
      const before = JSON.stringify(store);
      const ontology = { ...version, name: 'Upstream', concepts };
      const refused = [expect.objectContaining({ code: 'shape', path, severity: 'error' })];

      for (const mode of ['replace', 'merge']) {
        const dry = await request(server()).post(`${base}/import`).set(auth).send({ mode, dryRun: true, ontology }).expect(200);
        expect(dry.body.data).toMatchObject({ valid: false, problems: refused });
        const applied = await request(server()).post(`${base}/import`).set(auth).send({ mode, ontology }).expect(422);
        expect(applied.body.details.problems).toEqual(refused);
      }
      const validated = await request(server()).post(`${base}/validate`).set(auth).send({ ontology }).expect(200);
      expect(validated.body.data).toMatchObject({ valid: false, problems: refused });
      expect(JSON.stringify(store)).toBe(before);
    });

    it('a concept write and the seed, which take no document, still work', async () => {
      const user = await createMockContributorUser(context);
      await create(user, field);
      await request(server()).post(`${base}/seed`).set(authHeader(user.accessToken)).send({ mode: 'add_missing' }).expect(201);
      expect(store.concepts.map((c) => c.name)).toContain('WellMaster');
    });
  });

  it('audit rows hold ids, names and counts, never descriptions, expressions or documents', async () => {
    const user = await createMockContributorUser(context);
    await create(user, field);
    await create(user, well);
    await request(server())
      .put(`${base}/concepts/Well/mapping`)
      .set(authHeader(user.accessToken))
      .send({ object_mappings: [{ expression: 'well_master.uwi' }] })
      .expect(200);
    await request(server())
      .put(`${base}/concepts/Well`)
      .set(authHeader(user.accessToken))
      .set('If-Match', '"2"')
      .send({ ...well, description: 'Secret description text', requires: ['Well.belongs_to IS NOT NULL'] })
      .expect(200);
    await request(server())
      .post(`${base}/import`)
      .set(authHeader(user.accessToken))
      .send({ mode: 'merge', ontology: { version: '0.3.0.dev0', name: 'Upstream', concepts: [{ name: 'Rig', type: 'EntityType', description: 'Import secret' }] } })
      .expect(200);
    await request(server()).delete(`${base}/concepts/Rig`).set(authHeader(user.accessToken)).expect(204);

    const rows = audits();
    expect(rows.map((r: any) => r.action)).toEqual([
      'ontology.concept_created',
      'ontology.concept_created',
      'ontology.mapping_updated',
      'ontology.concept_updated',
      'ontology.business_imported',
      'ontology.concept_deleted',
    ]);
    const text = JSON.stringify(rows);
    for (const secret of ['Secret description', 'Import secret', 'well_master.uwi', 'IS NOT NULL', 'A drilled hole', 'belongs to']) {
      expect(text).not.toContain(secret);
    }
    for (const r of rows) {
      expect(r).toMatchObject({ targetType: 'ontology', targetId: ontologyId, actorUserId: user.id });
      for (const v of Object.values(r.meta)) expect(['string', 'number', 'boolean']).toContain(typeof v);
    }
  });

  describe('a concept as a form (#1230)', () => {
    const at = `${base}/concepts`;
    const contract = {
      displayName: 'Service contract',
      domain: 'Sales',
      description: 'secret-description',
      synonyms: ['Agreement'],
      attributes: [{ displayName: 'Contract number', valueKind: 'text', identifier: true }],
      relationships: [{ verb: 'is signed by', concept: 'Client', createIfMissing: true }],
    };
    const send = (user: TestUser, method: 'post' | 'put', path: string, body: unknown, layer?: number) => {
      const req = request(server())[method](path).set(authHeader(user.accessToken));
      return (layer === undefined ? req : req.set('If-Match', `"${layer}"`)).send(body as object);
    };
    const formOf = (data: any) => ({
      displayName: data.displayName,
      domain: data.domain,
      description: data.description,
      synonyms: data.synonyms,
      attributes: data.attributes.map(({ mapped: _m, ...a }: any) => a),
      relationships: data.relationships.map(({ conceptDisplayName: _c, ...r }: any) => r),
    });

    it('creates a concept with its parts and the other concept in one version, and reads it back the same', async () => {
      const user = await createMockContributorUser(context);
      const res = await send(user, 'post', `${at}/compose`, contract, 0).expect(201);
      expect(res.body.data).toEqual({
        name: 'ServiceContract',
        displayName: 'Service contract',
        domain: 'Sales',
        description: 'secret-description',
        synonyms: ['Agreement'],
        attributes: [{ name: 'contract_number', displayName: 'Contract number', valueKind: 'text', description: null, identifier: true, mapped: false }],
        relationships: [{ name: 'is_signed_by_client', verb: 'is signed by', concept: 'Client', conceptDisplayName: 'Client', description: null }],
        notShown: [],
        layerVersion: 1,
        createdConcepts: ['Client'],
      });
      expect(res.headers.etag).toBe('"1"');
      const viewer = await createMockViewerUser(context);
      const { createdConcepts: _c, ...shown } = res.body.data;
      const got = await request(server()).get(`${at}/ServiceContract/compose`).set(authHeader(viewer.accessToken)).expect(200);
      expect(got.body.data).toEqual(shown);
      const written = audits();
      expect(written.filter((a) => a.action === 'ontology.concept_created').map((a) => a.meta)).toEqual([
        { ontologyId, concept: 'ServiceContract', attributeCount: 1, relationshipCount: 1, createdConcepts: ['Client'] },
      ]);
      expect(JSON.stringify(written)).not.toContain('secret-description');
      expect(refreshSpy).toHaveBeenCalledTimes(1);
    });

    it('a rename answers with the new name and keeps what a form does not show', async () => {
      const user = await createMockContributorUser(context);
      await create(user, field);
      await create(user, well);
      const shown = (await request(server()).get(`${at}/Well/compose`).set(authHeader(user.accessToken)).expect(200)).body.data;
      expect(shown.notShown).toEqual(['wording', 'annotations']);
      const res = await send(user, 'put', `${at}/Well/compose`, { ...formOf(shown), displayName: 'Oil well' }, shown.layerVersion).expect(200);
      expect(res.body.data).toMatchObject({ name: 'OilWell', displayName: 'Oil well', layerVersion: shown.layerVersion + 1, createdConcepts: [] });
      const doc = (await request(server()).get(`${at}/OilWell`).set(authHeader(user.accessToken)).expect(200)).body.data.document;
      expect(doc.annotations['vendor:x']).toEqual({ keep: true });
      expect(doc.relationships[0].verbalizes).toEqual(['{OilWell} belongs to {Field}', '{Field} contains {OilWell}']);
      expect(audits().at(-1)).toMatchObject({ action: 'ontology.concept_updated', meta: { concept: 'OilWell', renamedFrom: 'Well' } });
    });

    it('a body that changes nothing writes nothing', async () => {
      const user = await createMockContributorUser(context);
      const made = (await send(user, 'post', `${at}/compose`, contract, 0).expect(201)).body.data;
      const before = JSON.stringify(store);
      const count = audits().length;
      const res = await send(user, 'put', `${at}/ServiceContract/compose`, formOf(made), 1).expect(200);
      expect(res.body.data).toEqual({ ...made, createdConcepts: [] });
      expect(JSON.stringify(store)).toBe(before);
      expect(audits()).toHaveLength(count);
    });

    it('refuses without writing: role, header, version, name and body', async () => {
      const user = await createMockContributorUser(context);
      await send(user, 'post', `${at}/compose`, contract, 0).expect(201);
      const viewer = await createMockViewerUser(context);
      const before = JSON.stringify(store);
      const other = { ...contract, displayName: 'Order' };
      await request(server()).post(`${at}/compose`).send(other).expect(401);
      await send(viewer, 'post', `${at}/compose`, other, 1).expect(403);
      await send(viewer, 'put', `${at}/ServiceContract/compose`, contract, 1).expect(403);
      await send(user, 'post', `${at}/compose`, other).expect(428);
      await send(user, 'put', `${at}/ServiceContract/compose`, contract).expect(428);
      const stale = await send(user, 'post', `${at}/compose`, other, 0).expect(409);
      expect(stale.body.details).toMatchObject({ reason: 'stale', currentVersion: 1 });
      await send(user, 'put', `${at}/ServiceContract/compose`, contract, 9).expect(409);
      await send(user, 'put', `${at}/Unknown/compose`, contract, 1).expect(404);
      await request(server()).get(`${at}/Unknown/compose`).set(authHeader(viewer.accessToken)).expect(404);
      await request(server()).get(`${at}/ServiceContractContractNumber/compose`).set(authHeader(viewer.accessToken)).expect(422);
      await send(user, 'post', `${at}/compose`, { ...other, attributes: [{ displayName: 'X', valueKind: 'float' }] }, 1).expect(400);
      await send(user, 'post', `${at}/compose`, { ...other, dryRun: true }, 1).expect(400);
      const bad = await send(user, 'post', `${at}/compose`, { ...contract, relationships: [{ verb: 'is for', concept: 'Clint' }] }, 1).expect(422);
      expect(bad.body.details.problems.map((p: any) => [p.path, p.code, p.suggestion])).toEqual([
        ['displayName', 'duplicate_name', undefined],
        ['relationships[0].concept', 'unknown_reference', 'Client'],
      ]);
      expect(JSON.stringify(store)).toBe(before);
    });
  });
});
