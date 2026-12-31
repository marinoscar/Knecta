/**
 * #1392 (MDL.6): who may use a model of an LLM provider, on a real PostgreSQL
 * with two instances of the API. Every read is made on both: what one changes
 * counts on the other at the next call. Opt-in: ACCESS_CONTROL_IT=1
 * (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { PersonActor } from '../src/access/access-actor';
import type { AccessService } from '../src/access/access.service';
import type { ModelAccessService as ModelAccess } from '../src/llm/model-access.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase } from './helpers/access-pg.helper';
import { ApiClient, RealApp, bootRealApp, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';

const DB = 'knecta_access_models_1392';
type Who = 'admin' | 'ana' | 'bob' | 'viewer';

describeAccessPg('Who can use an LLM model, on PostgreSQL (#1392)', () => {
  const apps: RealApp[] = [];
  const apis: ApiClient[] = [];
  const services: ModelAccess[] = [];
  let prisma: PrismaService;
  const person = {} as Record<Who, PersonActor>;
  const token = {} as Record<Who, string>;
  /** Of the provider that is on: the default model, two others that are on, one that is off; and one of a provider that is off. */
  let model: Record<'standard' | 'large' | 'small' | 'off' | 'ofOff', string>;
  let provider: Record<'on' | 'off', string>;

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    for (let i = 0; i < 2; i++) {
      const real = await bootRealApp();
      apps.push(real);
      apis.push(new ApiClient(real.app));
      // Of the module registry the application was loaded with
      const { ModelAccessService } = require('../src/llm/model-access.service');
      services.push(real.module.get(ModelAccessService, { strict: false }));
    }
    prisma = apps[0].module.get(PrismaService);
    for (const [who, role] of [['admin', 'admin'], ['ana', 'contributor'], ['bob', 'contributor'], ['viewer', 'viewer']] as [Who, string][]) {
      const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      const email = `${who}@example.com`;
      const { id } = await prisma.user.create({ data: { email, displayName: who, userRoles: { create: { roleId } } } });
      person[who] = { id, roles: [role] };
      token[who] = apps[0].module.get(JwtService).sign({ sub: id, email, roles: [role] });
    }
  }, 240_000);

  afterAll(async () => {
    for (const app of apps) await app.close();
    await dropDatabase(DB);
  });

  beforeEach(async () => {
    await prisma.llmProvider.deleteMany();
    await prisma.userGroup.deleteMany();
    await prisma.auditEvent.deleteMany();
    provider = { on: randomUUID(), off: randomUUID() };
    model = { standard: randomUUID(), large: randomUUID(), small: randomUUID(), off: randomUUID(), ofOff: randomUUID() };
    const row = { type: 'openai', encryptedConfig: 'x' };
    await prisma.llmProvider.create({ data: { ...row, id: provider.on, name: 'On', enabled: true, isDefault: true, createdAt: new Date(1000) } });
    await prisma.llmProvider.create({ data: { ...row, id: provider.off, name: 'Off', enabled: false, createdAt: new Date(2000) } });
    const names = Object.keys(model) as (keyof typeof model)[];
    await prisma.llmModel.createMany({
      data: names.map((name, position) => ({
        id: model[name], name, model: `provider-name-${name}`, position,
        providerId: name === 'ofOff' ? provider.off : provider.on,
        enabled: name !== 'off',
        isDefault: name === 'standard',
      })),
    });
  });

  const call = (who: Who | null, method: 'get' | 'put' | 'delete', path: string, body?: unknown, credential?: string, on = 0) =>
    apis[on].send(method, `/api${path}`, { token: credential ?? (who ? token[who] : undefined), body });
  const at = (name: keyof typeof model) => `/llm/models/${model[name]}/access`;
  const everyone = { kind: 'everyone' };
  const toUser = (who: Who) => ({ kind: 'user', id: person[who].id });
  const group = async (...members: Who[]) =>
    (await prisma.userGroup.create({ data: { name: randomUUID(), members: { create: members.map((m) => ({ userId: person[m].id })) } } })).id;
  const share = async (name: keyof typeof model, subject: object) => {
    const res = await call('admin', 'put', at(name), { subject, level: 'use' });
    expect(res.status).toBe(200);
    return res.body.data;
  };

  /** What a person may use: the list of each instance over HTTP, and the two service methods. They must agree. */
  async function usable(who: Who): Promise<string[]> {
    const answers: string[][] = [];
    for (const on of [0, 1]) {
      const list = await call(who, 'get', '/llm/models', undefined, undefined, on);
      expect(list.status).toBe(200);
      answers.push(list.body.data.models.map((m: any) => m.name));
      answers.push((await services[on].usableModels(person[who])).map((m) => m.name));
      const single = [];
      for (const [name, id] of Object.entries(model)) if (await services[on].mayUseModel(person[who], id)) single.push(name);
      answers.push(single);
    }
    for (const answer of answers) expect([...answer].sort()).toEqual([...answers[0]].sort());
    return answers[0];
  }

  it('a person with no grant gets the default only; with a grant to a group of theirs, two models', async () => {
    expect(await usable('ana')).toEqual(['standard']);
    expect(await usable('viewer')).toEqual(['standard']);
    const groupId = await group('ana');
    await share('large', { kind: 'group', id: groupId });
    expect(await usable('ana')).toEqual(['standard', 'large']);
    expect(await usable('bob')).toEqual(['standard']);

    // Membership is read at each call
    await prisma.userGroupMember.deleteMany({ where: { groupId } });
    expect(await usable('ana')).toEqual(['standard']);
  });

  it('a grant to a person and to everyone, and one taken away on the other instance', async () => {
    await share('small', toUser('bob'));
    const { everyoneGrantId } = await share('large', everyone);
    expect([await usable('bob'), await usable('ana'), await usable('viewer')]).toEqual([['standard', 'large', 'small'], ['standard', 'large'], ['standard', 'large']]);
    expect((await call('admin', 'delete', `${at('large')}/${everyoneGrantId}`, undefined, undefined, 1)).status).toBe(204);
    expect([await usable('bob'), await usable('ana')]).toEqual([['standard', 'small'], ['standard']]);
  });

  it('an administrator may use every model that is on, and needs no grant; the role counts, not a permission', async () => {
    expect(await usable('admin')).toEqual(['standard', 'large', 'small']);
    // Work that knows a user id and roles only
    expect((await services[1].usableModels({ id: person.ana.id, roles: ['admin'] })).map((m) => m.name)).toEqual(['standard', 'large', 'small']);
    expect((await services[1].usableModels({ id: person.ana.id, roles: [] })).map((m) => m.name)).toEqual(['standard']);
  });

  it('a model that is off, or of a provider that is off, is in nobody’s list, whatever is shared', async () => {
    for (const name of ['off', 'ofOff', 'large'] as const) await share(name, everyone);
    expect([await usable('ana'), await usable('admin')]).toEqual([['standard', 'large'], ['standard', 'large', 'small']]);
    await prisma.llmModel.update({ where: { id: model.large }, data: { enabled: false } });
    expect([await usable('ana'), await usable('admin')]).toEqual([['standard'], ['standard', 'small']]);
    await prisma.llmProvider.update({ where: { id: provider.on }, data: { enabled: false } });
    expect([await usable('ana'), await usable('admin')]).toEqual([[], []]);
    // The grants wait until they are on again
    await prisma.llmProvider.updateMany({ data: { enabled: true } });
    expect(await usable('ana')).toEqual(['standard', 'ofOff']);
  });

  it('answers false for an unknown or malformed id, and refuses a person without an id', async () => {
    for (const id of [randomUUID(), 'openai', '', undefined as any]) {
      expect(await services[0].mayUseModel(person.ana, id)).toBe(false);
      expect(await services[0].mayUseModel(person.admin, id)).toBe(false);
    }
    const nobody = { id: undefined, roles: ['contributor'] } as unknown as PersonActor;
    await expect(services[0].usableModels(nobody)).rejects.toThrow('without an id');
    await expect(services[0].mayUseModel(nobody, model.large)).rejects.toThrow('without an id');
  });

  it('shows a person nothing but name, description, provider name and default', async () => {
    const { body } = await call('ana', 'get', '/llm/models');
    expect(body.data.models).toEqual([{ id: model.standard, name: 'standard', description: null, provider: { id: provider.on, name: 'On' }, isDefault: true, webSearch: expect.any(Boolean) }]);
  });

  it('a grant on the default model is stored, and the answer says that it is the default', async () => {
    const shared = await share('standard', toUser('ana'));
    expect(shared).toMatchObject({ owner: null, myLevel: 'owner', canShare: true, isDefault: true, everyone: null, everyoneGrantId: null });
    expect(shared.grants.map((g: any) => [g.subject.kind, g.subject.id, g.level])).toEqual([['user', person.ana.id, 'use']]);
    expect(await usable('bob')).toEqual(['standard']);
    expect((await call('admin', 'get', at('large'), undefined, undefined, 1)).body.data).toMatchObject({ isDefault: false, grants: [], everyone: null });
  });

  it('every answer for administrators says whom the grants reach, with one query for a whole list', async () => {
    const of = `/llm/providers/${provider.on}/models`;
    await share('large', { kind: 'group', id: await group('ana') });
    await share('small', everyone);
    await share('small', toUser('bob'));
    const expected = { standard: 'administrators', large: 'some', small: 'everyone', off: 'administrators' };
    const sharedWith = (models: any[]) => Object.fromEntries(models.map((m) => [m.name, m.sharedWith]));
    const { AccessService: Token } = require('../src/access/access.service');
    const asked = jest.spyOn(apps[1].module.get(Token, { strict: false }) as AccessService, 'sharedOf');
    expect(sharedWith((await call('admin', 'get', of, undefined, undefined, 1)).body.data.models)).toEqual(expected);
    const all = (await call('admin', 'get', '/llm/providers?scope=all', undefined, undefined, 1)).body.data.providers;
    expect(sharedWith(all.flatMap((p: any) => p.models))).toEqual({ ...expected, ofOff: 'administrators' });
    expect(asked).toHaveBeenCalledTimes(2);

    const send = (method: 'post' | 'patch' | 'put', path: string, body: object) => apis[0].send(method, `/api${path}`, { token: token.admin, body });
    expect((await send('patch', `${of}/${model.large}`, { description: 'x' })).body.data).toMatchObject({ sharedWith: 'some', isDefault: false });
    expect((await send('post', of, { model: 'new', name: 'New' })).body.data).toMatchObject({ sharedWith: 'administrators' });
    // The default is open to everyone; this says the grants only
    expect((await send('put', '/llm/default-model', { modelId: model.standard })).body.data).toMatchObject({ isDefault: true, sharedWith: 'administrators' });
    await prisma.accessGrant.deleteMany({ where: { llmModelId: model.small, subject: 'everyone' } });
    expect(sharedWith((await call('admin', 'get', of)).body.data.models)).toEqual({ ...expected, small: 'some', New: 'administrators' });
  });

  it('another default changes no grant: who had the old one by a grant keeps it, anyone else loses it', async () => {
    await share('standard', toUser('ana'));
    const before = await prisma.accessGrant.findMany();
    // The API wants a passed test; an older model that is the default is set again without one, so the switch is made as `makeDefault` does
    const { makeDefault } = require('../src/llm/provider-models');
    await prisma.$transaction((tx) => makeDefault(tx, { id: model.large, providerId: provider.on }, person.admin.id));
    expect(await prisma.accessGrant.findMany()).toEqual(before);
    expect([await usable('ana'), await usable('bob'), await usable('admin')]).toEqual([['standard', 'large'], ['large'], ['standard', 'large', 'small']]);
    expect((await call('admin', 'get', at('standard'))).body.data).toMatchObject({ isDefault: false });
  });

  it('`edit` is refused by the API and by the database, and so is a grant on two items', async () => {
    for (const subject of [everyone, toUser('ana')]) {
      const res = await call('admin', 'put', at('large'), { subject, level: 'edit' });
      expect([res.status, res.body.code]).toEqual([422, 'LEVEL_NOT_ALLOWED']);
    }
    expect(await prisma.accessGrant.count()).toBe(0);
    const refused = async (data: any) => prisma.accessGrant.create({ data }).then(() => 'stored', (error) => /(access_grants_\w+_check)|(Unique constraint)/.exec(error.message)?.slice(1).find(Boolean));
    const grant = { llmModelId: model.large, subject: 'everyone', level: 'use' };
    expect(await refused({ ...grant, level: 'edit' })).toBe('access_grants_llm_model_level_check');
    const { id: ontologyId } = await prisma.ontology.create({ data: { name: 'x', status: 'ready' } });
    expect(await refused({ ...grant, ontologyId })).toBe('access_grants_one_item_check');
    expect(await refused({ ...grant, llmModelId: null })).toBe('access_grants_one_item_check');
    expect(await refused(grant)).toBe('stored');
    expect(await refused(grant)).toBe('Unique constraint');
  });

  it('only an administrator reads or changes who can use a model, in a web session; there is no owner route', async () => {
    await share('large', toUser('ana'));
    const [{ id: grantId }] = await prisma.accessGrant.findMany();
    const routes: ['get' | 'put' | 'delete', string, unknown?][] = [
      ['get', at('large')], ['put', at('large'), { subject: everyone, level: 'use' }], ['delete', `${at('large')}/${grantId}`],
    ];
    const made = await apis[0].send('post', '/api/pat', { token: token.admin, body: { name: 'x', durationValue: 1, durationUnit: 'days' } });
    const pat: string = made.body.data.token;
    for (const [method, path, body] of routes) {
      expect([method, (await call(null, method, path, body)).status]).toEqual([method, 401]);
      for (const who of ['ana', 'viewer'] as Who[]) expect([method, (await call(who, method, path, body)).status]).toEqual([method, 403]);
      const byToken = await call(null, method, path, body, pat);
      expect([method, byToken.status, byToken.body.code]).toEqual(method === 'get' ? [method, 200, undefined] : [method, 403, 'WEB_SESSION_REQUIRED']);
      const missing = await call('admin', method, path.replace(model.large, randomUUID()), body);
      expect([method, missing.status]).toEqual([method, 404]);
      expect((await call('admin', method, path.replace(model.large, 'nope'), body)).status).toBe(400);
    }
    expect((await call('admin', 'put', `${at('large')}/owner`, { userId: person.ana.id })).status).toBe(404);
    expect(await prisma.accessGrant.count()).toBe(1);
  });

  it('audits ids and levels only, and nothing for the same grant again', async () => {
    const groupId = await group('ana');
    const { grants } = await share('large', { kind: 'group', id: groupId });
    await share('large', { kind: 'group', id: groupId });
    expect((await call('admin', 'delete', `${at('large')}/${grants[0].id}`)).status).toBe(204);
    const again = await call('admin', 'delete', `${at('large')}/${grants[0].id}`);
    expect([again.status, again.body.code]).toEqual([404, 'GRANT_NOT_FOUND']);
    const rows = await prisma.auditEvent.findMany({ where: { action: { startsWith: 'access.' } }, orderBy: { createdAt: 'asc' } });
    const base = { actorUserId: person.admin.id, targetType: 'llm_model', targetId: model.large };
    expect(rows).toEqual([
      expect.objectContaining({ ...base, action: 'access.granted', meta: { subjectKind: 'group', subjectId: groupId, from: null, to: 'use' } }),
      expect.objectContaining({ ...base, action: 'access.revoked', meta: { subjectKind: 'group', subjectId: groupId, from: 'use', to: null } }),
    ]);
  });

  it('two instances that share at once store one grant', async () => {
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => call('admin', 'put', at('large'), { subject: everyone, level: 'use' }, undefined, i % 2)));
    expect(all.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await prisma.accessGrant.count()).toBe(1);
    expect(await prisma.auditEvent.count({ where: { action: 'access.granted' } })).toBe(1);
  });

  it('deleting a model, or its provider, takes its grants along', async () => {
    await share('large', everyone);
    await share('small', toUser('ana'));
    await share('ofOff', everyone);
    expect((await call('admin', 'delete', `/llm/providers/${provider.on}/models/${model.large}`)).status).toBe(204);
    expect((await prisma.accessGrant.findMany()).map((g) => g.llmModelId).sort()).toEqual([model.small, model.ofOff].sort());
    expect((await call('admin', 'delete', `/llm/providers/${provider.off}`)).status).toBe(204);
    expect((await prisma.accessGrant.findMany()).map((g) => g.llmModelId)).toEqual([model.small]);
    expect(await usable('ana')).toEqual(['standard', 'small']);
  });
});
