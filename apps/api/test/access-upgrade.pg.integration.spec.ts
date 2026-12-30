/**
 * ACC.12 (#1386): the upgrade over the whole epic. A database as the release
 * before access control left it (its migrations, roles and permissions, people
 * and items written as that release writes them) is migrated, the real
 * application is started on it, and each person is asked for what they reached
 * before: docs/specs/ACCESS-CONTROL.md, section 17.
 *
 * The single migrations have specs of their own (access-*-migration); this one
 * goes through all of them at once and through the API. The model is scripted,
 * the graph stores nothing, the warehouse is a second database.
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import { AIMessageChunk } from '@langchain/core/messages';
import { JwtService } from '@nestjs/jwt';
import type { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase, openClient } from './helpers/access-pg.helper';
import { ApiClient, bootRealApp, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';

const DB = 'knecta_access_upgrade';
const WAREHOUSE = `${DB}_wh`;
/** The first migration of the epic: it and everything after it is what the upgrade applies. */
const FIRST = '20261229220000_access_control';
const EPIC_AND_LATER = readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name >= FIRST)
  .map((entry) => entry.name);

const QUESTION = 'What is a Supplier?';
const ANSWER = 'A supplier sells goods to us.';
const SHARE_TOKEN = 'upgrade-public-link-' + 'a'.repeat(30);

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Name = 'admin' | 'clara' | 'diego' | 'vera' | 'dora';
type Kind = 'connections' | 'semantic-models' | 'ontologies';

const PEOPLE: Record<Name, { email: string; role: string; active: boolean }> = {
  admin: { email: 'sofia.morales@example.com', role: 'admin', active: true },
  clara: { email: 'clara.ruiz@example.com', role: 'contributor', active: true },
  diego: { email: 'diego.lopez@example.com', role: 'contributor', active: true },
  vera: { email: 'vera.castillo@example.com', role: 'viewer', active: true },
  dora: { email: 'dora.vega@example.com', role: 'contributor', active: false },
};
const READ: Record<Kind, string> = { connections: 'connections:read', 'semantic-models': 'semantic_models:read', ontologies: 'ontologies:read' };
const TABLE: Record<Kind, string> = { connections: 'data_connections', 'semantic-models': 'semantic_models', ontologies: 'ontologies' };

describeAccessPg('Upgrade from the release before access control (#1386)', () => {
  jest.setTimeout(120_000);
  let db: Client;
  let real: RealApp;
  let api: ApiClient;
  const people = {} as Record<Name, { id: string; token: string }>;
  /** Permissions of each role in the old release: what decided who reached what. */
  const before: Record<string, Set<string>> = {};
  const items: Record<Kind, Record<string, string>> = { connections: {}, 'semantic-models': {}, ontologies: {} };
  const ids = {
    claraImport: randomUUID(),
    goneImport: randomUUID(),
    claraChat: randomUUID(),
    veraOldChat: randomUUID(),
    share: randomUUID(),
    draft: randomUUID(),
  };

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const insert = async (table: string, row: Record<string, unknown>) => {
    const names = Object.keys(row);
    await db.query(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  };
  const now = () => new Date();

  // The rows as the release before writes them: no owner column, no grants.
  const connectionRow = async (name: string, createdBy: string | null) => {
    const id = randomUUID();
    await insert('data_connections', {
      id,
      name,
      db_type: 'postgresql',
      host: pgSettings.host,
      port: pgSettings.port,
      database_name: WAREHOUSE,
      username: pgSettings.user,
      encrypted_credential: encrypt(pgSettings.password, getEncryptionKey()),
      use_ssl: false,
      last_test_result: true,
      last_test_message: 'Connected',
      created_by_user_id: createdBy,
      updated_at: now(),
    });
    return id;
  };
  const modelRow = async (name: string, connectionId: string, createdBy: string | null) => {
    const id = randomUUID();
    const raw = shopModel();
    validateAndFixModel(raw);
    await insert('semantic_models', {
      id,
      name,
      status: 'ready',
      connection_id: connectionId,
      database_name: WAREHOUSE,
      model: JSON.stringify(checkOssieDocument(raw).document),
      created_by_user_id: createdBy,
      updated_at: now(),
    });
    await insert('semantic_model_sources', {
      id: randomUUID(),
      semantic_model_id: id,
      connection_id: connectionId,
      database_name: WAREHOUSE,
      key: 'main',
      position: 0,
      updated_at: now(),
    });
    return id;
  };
  const ontologyRow = async (name: string, semanticModelId: string | null, createdBy: string | null) => {
    const id = randomUUID();
    await insert('ontologies', { id, name, status: 'ready', semantic_model_id: semanticModelId, created_by_user_id: createdBy, updated_at: now() });
    return id;
  };
  const importRow = (id: string, name: string, connectionId: string | null, createdBy: string | null) =>
    insert('data_imports', {
      id,
      name,
      source_file_name: 'ventas.csv',
      source_file_type: 'csv',
      source_file_size_bytes: 10,
      source_storage_path: `data-imports/${id}/ventas.csv`,
      status: 'ready',
      connection_id: connectionId,
      created_by_user_id: createdBy,
      updated_at: now(),
    });
  const chatRows = async (chatId: string, ownerId: string, ontologyId: string) => {
    await insert('data_chats', { id: chatId, name: 'Compras', ontology_id: ontologyId, owner_id: ownerId, updated_at: now() });
    await insert('data_chat_messages', { id: randomUUID(), chat_id: chatId, role: 'user', content: QUESTION });
    await insert('data_chat_messages', { id: randomUUID(), chat_id: chatId, role: 'assistant', content: ANSWER });
  };

  const call = (who: Name | null, method: Method, path: string, body?: object) =>
    api.send(method, `/api${path}`, { token: who ? people[who].token : undefined, body });
  const ok = async (who: Name | null, method: Method, path: string, body?: object) => {
    const res = await call(who, method, path, body);
    expect([who, path, res.status < 300 ? 'ok' : res.text]).toEqual([who, path, 'ok']);
    return res;
  };
  const refusal = (res: { status: number; body: any }) => [res.status, res.body?.code];
  const listed = async (who: Name, kind: Kind) => (await ok(who, 'get', `/${kind}?pageSize=100`)).body.data.items as any[];
  const all = (kind: Kind) => Object.values(items[kind]).sort();

  /** Everything the upgrade and its repetition may write. */
  const state = async () => ({
    migrations: await rows('SELECT migration_name FROM _prisma_migrations ORDER BY migration_name'),
    grants: await rows('SELECT * FROM access_grants ORDER BY id'),
    owners: await rows(
      `SELECT id, owner_user_id, created_by_user_id, updated_at FROM data_connections
       UNION ALL SELECT id, owner_user_id, created_by_user_id, updated_at FROM semantic_models
       UNION ALL SELECT id, owner_user_id, created_by_user_id, updated_at FROM ontologies ORDER BY id`,
    ),
    permissions: await rows('SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id'),
    roles: await rows('SELECT name, description FROM roles ORDER BY name'),
    settings: await rows('SELECT * FROM system_settings ORDER BY key'),
  });

  beforeAll(async () => {
    await createFreshDatabase(WAREHOUSE);
    const warehouse = await openClient(WAREHOUSE);
    await warehouse.query('CREATE TABLE public.orders (id int PRIMARY KEY, total numeric)');
    await warehouse.end();

    // ── The release before the epic ──
    await createFreshDatabase(DB);
    migrateDatabase(DB, { exclude: EPIC_AND_LATER });
    useEnvironment(DB, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    seedDatabase(DB);
    db = await openClient(DB);
    // The seed of today, taken back to what the seed of that release made (the diff of prisma/seed.ts)
    await db.query(
      `DELETE FROM role_permissions rp USING roles r, permissions p WHERE rp.role_id = r.id AND rp.permission_id = p.id
       AND (p.name = 'data_agent:share' OR (r.name = 'viewer' AND p.name IN ('data_agent:write', 'data_agent:delete')))`,
    );
    await db.query(`DELETE FROM permissions WHERE name = 'data_agent:share'`);
    await db.query(`UPDATE roles SET description = 'Read-only access - can view content and manage own settings' WHERE name = 'viewer'`);
    expect((await rows(`SELECT to_regclass('public.access_grants') AS t`))[0].t).toBeNull();
    for (const { role, name } of await rows(
      `SELECT r.name AS role, p.name FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id`,
    )) {
      (before[role] ??= new Set()).add(name);
    }

    const addUser = async (email: string, role: string, active: boolean) => {
      const id = randomUUID();
      await insert('users', { id, email, is_active: active, updated_at: now() });
      await db.query('INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE name = $2', [id, role]);
      return id;
    };
    for (const [name, { email, role, active }] of Object.entries(PEOPLE)) {
      people[name as Name] = { id: await addUser(email, role, active), token: '' };
    }
    const gone = await addUser('julio.mora@example.com', 'contributor', true);
    const creators: Record<string, string> = { clara: people.clara.id, diego: people.diego.id, dora: people.dora.id, gone };
    for (const [who, id] of Object.entries(creators)) {
      items.connections[who] = await connectionRow(`Almacen de ${who}`, id);
      items['semantic-models'][who] = await modelRow(`Ventas de ${who}`, items.connections[who], id);
      items.ontologies[who] = await ontologyRow(`Ontologia de ${who}`, items['semantic-models'][who], id);
    }
    // Business concepts only: answered with no warehouse
    items.ontologies.business = await ontologyRow('Compras', null, people.clara.id);
    await insert('ontology_business_models', { id: randomUUID(), ontology_id: items.ontologies.business, name: 'Compras', updated_at: now() });
    await insert('ontology_concepts', {
      id: randomUUID(),
      ontology_id: items.ontologies.business,
      name: 'Supplier',
      type: 'entity',
      description: 'A company we buy from.',
      updated_at: now(),
    });

    await importRow(ids.claraImport, 'Importacion de Clara', items.connections.clara, people.clara.id);
    await importRow(ids.goneImport, 'Importacion sin autor', null, gone);
    await chatRows(ids.claraChat, people.clara.id, items.ontologies.business);
    await chatRows(ids.veraOldChat, people.vera.id, items.ontologies.diego);
    await insert('data_chat_shares', { id: ids.share, chat_id: ids.claraChat, share_token: SHARE_TOKEN, created_by_id: people.clara.id, updated_at: now() });
    await db.query(
      `INSERT INTO semantic_model_drafts (id, owner_id, name, connection_ids) VALUES ($1, $2, 'Borrador', $3::uuid[])`,
      [ids.draft, people.clara.id, [items.connections.diego]],
    );
    // One creator leaves: their items stay, with nobody as creator
    await db.query('DELETE FROM users WHERE id = $1', [gone]);
    expect((await rows('SELECT created_by_user_id FROM ontologies WHERE id = $1', [items.ontologies.gone]))[0].created_by_user_id).toBeNull();

    // ── The upgrade: migrations only, as infra/deploy/update.sh runs them ──
    await db.end();
    migrateDatabase(DB);
    db = await openClient(DB);

    real = await bootRealApp({ multipart: true });
    api = new ApiClient(real.app);
    const jwt = real.module.get(JwtService, { strict: false });
    for (const [name, { email, role }] of Object.entries(PEOPLE)) {
      people[name as Name].token = jwt.sign({ sub: people[name as Name].id, email, roles: [role] });
    }

    const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    const model = {
      withStructuredOutput: () => ({ invoke: async () => ({ parsed: { kind: 'definition', needs: [{ phrase: 'Supplier', term: 'Supplier' }] }, raw: usage }) }),
      stream: async () =>
        (async function* () {
          yield new AIMessageChunk({ content: ANSWER, ...usage });
        })(),
    };
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const llm = real.module.get(require('../src/llm/llm.service').LlmService, { strict: false });
    jest.spyOn(llm, 'getDefaultProvider').mockResolvedValue('openai');
    jest.spyOn(llm, 'resolveModelName').mockResolvedValue('scripted');
    const phases = ['default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart'];
    jest.spyOn(llm, 'getPhaseModels').mockImplementation(async () => ({
      models: Object.fromEntries(phases.map((p) => [p, model])),
      info: Object.fromEntries(phases.map((p) => [p, { model: 'scripted', reasoningEffort: null }])),
    }) as never);
  }, 300_000);

  afterAll(async () => {
    await real?.close();
    await db?.end();
    await dropDatabase(DB);
    await dropDatabase(WAREHOUSE);
  });

  it('owners are the creators, everyone keeps what was there, and applying the migrations again changes nothing', async () => {
    for (const [kind, column, level] of [
      ['connections', 'connection_id', 'use'],
      ['semantic-models', 'semantic_model_id', 'edit'],
      ['ontologies', 'ontology_id', 'edit'],
    ] as const) {
      const found = await rows(
        `SELECT i.id, i.owner_user_id, i.created_by_user_id, g.subject, g.level FROM ${TABLE[kind]} i LEFT JOIN access_grants g ON g.${column} = i.id`,
      );
      expect(found.map((row) => row.id).sort()).toEqual(all(kind));
      for (const row of found) {
        expect([row.id, row.owner_user_id, row.subject, row.level]).toEqual([row.id, row.created_by_user_id, 'everyone', level]);
      }
    }
    const first = await state();
    migrateDatabase(DB);
    expect(await state()).toEqual(first);
  });

  it('each person reaches the same connections, models and ontologies as before', async () => {
    for (const name of ['admin', 'clara', 'diego', 'vera'] as const) {
      for (const kind of Object.keys(TABLE) as Kind[]) {
        const could = before[PEOPLE[name].role].has(READ[kind]);
        const res = await call(name, 'get', `/${kind}?pageSize=100`);
        expect([name, kind, res.status]).toEqual([name, kind, could ? 200 : 403]);
        if (!could) continue;
        const found = res.body.data.items as any[];
        expect([name, kind, found.map((item) => item.id).sort()]).toEqual([name, kind, all(kind)]);
        const creators = new Map((await rows(`SELECT id, created_by_user_id AS by FROM ${TABLE[kind]}`)).map((row) => [row.id, row.by]));
        for (const item of found) {
          const expected = name === 'admin' || creators.get(item.id) === people[name].id ? 'owner' : kind === 'connections' ? 'use' : 'edit';
          expect([name, kind, item.name, item.access.level]).toEqual([name, kind, item.name, expected]);
          await ok(name, 'get', `/${kind}/${item.id}`);
        }
      }
      await ok(name, 'get', '/home/summary');
    }
  });

  it('a disabled person is refused, as before; their items stay reachable for the others', async () => {
    for (const kind of Object.keys(TABLE) as Kind[]) {
      const res = await call('dora', 'get', `/${kind}`);
      expect([kind, res.status === 401 || res.status === 403]).toEqual([kind, true]);
      await ok('diego', 'get', `/${kind}/${items[kind].dora}`);
    }
  });

  it('an item without a creator has no owner: administrators manage it, others use it', async () => {
    for (const kind of Object.keys(TABLE) as Kind[]) {
      const id = items[kind].gone;
      expect((await ok('admin', 'get', `/${kind}/${id}`)).body.data.access).toMatchObject({ level: 'owner', owner: null });
      expect((await ok('clara', 'get', `/${kind}/${id}`)).body.data.access.owner).toBeNull();
      expect([kind, ...refusal(await call('clara', 'delete', `/${kind}/${id}`))]).toEqual([kind, 403, 'ACCESS_LEVEL_REQUIRED']);
    }
  });

  it('the connection of another person is usable, not editable', async () => {
    const id = items.connections.clara;
    const view = (await ok('diego', 'get', `/connections/${id}`)).body.data;
    for (const hidden of ['host', 'port', 'username', 'options', 'lastTestMessage']) expect(view).not.toHaveProperty(hidden);
    const schemas = await ok('diego', 'get', `/connections/${id}/databases/${WAREHOUSE}/schemas/public/tables`);
    expect(schemas.text).toContain('orders');
    for (const [method, path, body] of [
      ['patch', `/connections/${id}`, { description: 'x' }],
      ['post', `/connections/${id}/test`, undefined],
      ['delete', `/connections/${id}`, undefined],
    ] as const) {
      expect([method, ...refusal(await call('diego', method, path, body))]).toEqual([method, 403, 'ACCESS_LEVEL_REQUIRED']);
    }
    await ok('clara', 'patch', `/connections/${id}`, { description: 'Mi almacen' });
    await ok('clara', 'post', `/connections/${id}/test`);
  });

  it('a model and an ontology of another person can still be changed, and only the owner or an administrator deletes them', async () => {
    for (const kind of ['semantic-models', 'ontologies'] as const) {
      const id = items[kind].clara;
      const body = kind === 'ontologies' ? { dataAgentEnabled: true } : { description: 'Changed by a colleague' };
      await ok('diego', 'patch', `/${kind}/${id}`, body);
      expect([kind, ...refusal(await call('diego', 'delete', `/${kind}/${id}`))]).toEqual([kind, 403, 'ACCESS_LEVEL_REQUIRED']);
      expect([kind, (await call('vera', 'patch', `/${kind}/${id}`, body)).status]).toEqual([kind, 403]);
    }
    expect((await ok('diego', 'get', `/semantic-models/${items['semantic-models'].clara}`)).body.data.access.canReadWarehouse).toBe(true);
  });

  it('a public link made before still opens, and old chats stay with their owner', async () => {
    const shared = await ok(null, 'get', `/data-agent/share/${SHARE_TOKEN}`);
    expect(shared.text).toContain(ANSWER);
    expect((await ok('clara', 'get', `/data-agent/chats/${ids.claraChat}`)).body.data.ontologyAccess).toBe('ok');
    expect((await ok('clara', 'get', `/data-agent/chats/${ids.claraChat}/share`)).text).toContain(SHARE_TOKEN);
    expect((await ok('vera', 'get', `/data-agent/chats/${ids.veraOldChat}`)).body.data.ontologyAccess).toBe('ok');
    expect((await ok('admin', 'get', '/system-settings')).body.data.access.publicChatLinks.enabled).toBe(true);
  });

  it('a Viewer asks on an ontology that was there, and makes no public link; a Contributor does', async () => {
    const chat = (await ok('vera', 'post', '/data-agent/chats', { name: 'Proveedores', ontologyId: items.ontologies.business })).body.data.id;
    const message = (await ok('vera', 'post', `/data-agent/chats/${chat}/messages`, { content: QUESTION })).body.data.assistantMessage.id;
    const stream = await ok('vera', 'post', `/data-agent/chats/${chat}/messages/${message}/stream`);
    expect(stream.text).toContain('message_complete');
    expect((await rows('SELECT status, content FROM data_chat_messages WHERE id = $1', [message]))[0]).toEqual({ status: 'complete', content: expect.stringContaining(ANSWER) });
    expect((await call('vera', 'post', `/data-agent/chats/${chat}/share`, {})).status).toBe(403);
    const own = (await ok('diego', 'post', '/data-agent/chats', { name: 'Mio', ontologyId: items.ontologies.business })).body.data.id;
    await ok('diego', 'post', `/data-agent/chats/${own}/share`, {});
  });

  it('a data import is its creator’s and the administrators’; its connection stays usable', async () => {
    const imports = async (who: Name) => ((await ok(who, 'get', '/data-imports?pageSize=100')).body.data.items as any[]).map((i) => i.id).sort();
    expect(await imports('clara')).toEqual([ids.claraImport]);
    expect(await imports('diego')).toEqual([]);
    expect(await imports('admin')).toEqual([ids.claraImport, ids.goneImport].sort());
    expect((await call('diego', 'get', `/data-imports/${ids.claraImport}`)).status).toBe(404);
    expect((await call('clara', 'get', `/data-imports/${ids.goneImport}`)).status).toBe(404);
    expect((await ok('diego', 'get', `/connections/${items.connections.clara}`)).body.data.access.level).toBe('use');
  });

  it('a draft of the wizard stays with its person, with the connection of another still usable', async () => {
    const draft = (await ok('clara', 'get', `/semantic-models/drafts/${ids.draft}`)).body.data;
    expect(draft).toMatchObject({ name: 'Borrador', connectionIds: [items.connections.diego] });
    expect(draft.unavailableConnections ?? 0).toBe(0);
    expect((await call('diego', 'get', `/semantic-models/drafts/${ids.draft}`)).status).toBe(404);
  });

  describe('writes of a server of the earlier release, on the new schema', () => {
    // docs/specs/ACCESS-CONTROL.md, section 17: an earlier release writes no owner and no grant
    const late = {} as Record<Kind, string>;

    beforeAll(async () => {
      late.connections = await connectionRow('Almacen tardio', people.clara.id);
      late['semantic-models'] = await modelRow('Ventas tardias', late.connections, people.clara.id);
      late.ontologies = await ontologyRow('Ontologia tardia', late['semantic-models'], people.clara.id);
    });
    afterAll(async () => {
      await db.query('DELETE FROM ontologies WHERE id = $1', [late.ontologies]);
      await db.query('DELETE FROM semantic_models WHERE id = $1', [late['semantic-models']]);
      await db.query('DELETE FROM data_connections WHERE id = $1', [late.connections]);
    });

    it('are accepted, and the row is an item without an owner that only administrators reach', async () => {
      for (const kind of Object.keys(TABLE) as Kind[]) {
        const id = late[kind];
        expect((await rows(`SELECT owner_user_id, created_by_user_id FROM ${TABLE[kind]} WHERE id = $1`, [id]))[0]).toEqual({
          owner_user_id: null,
          created_by_user_id: people.clara.id,
        });
        expect((await ok('admin', 'get', `/${kind}/${id}`)).body.data.access).toMatchObject({ level: 'owner', owner: null });
        // Its creator too: the creator column grants nothing
        for (const who of ['clara', 'diego'] as const) {
          expect([kind, who, (await call(who, 'get', `/${kind}/${id}`)).status]).toEqual([kind, who, 404]);
          expect((await listed(who, kind)).map((item) => item.id)).not.toContain(id);
        }
      }
    });
  });

  it('a Contributor creates no connection until an administrator switches it on; a new one is private', async () => {
    const connection = {
      name: 'Nueva de Diego',
      dbType: 'postgresql',
      host: pgSettings.host,
      port: pgSettings.port,
      databaseName: WAREHOUSE,
      username: pgSettings.user,
      password: pgSettings.password,
    };
    expect((await ok('diego', 'get', '/connections')).body.data.canCreate).toBe(false);
    expect(refusal(await call('diego', 'post', '/connections', connection))).toEqual([403, 'CONNECTION_CREATION_RESTRICTED']);
    await ok('admin', 'patch', '/system-settings', { access: { contributorsCreateConnections: true } });
    const made = (await ok('diego', 'post', '/connections', connection)).body.data;
    expect(made.access.level).toBe('owner');
    expect((await call('clara', 'get', `/connections/${made.id}`)).status).toBe(404);
    expect(await rows('SELECT 1 FROM access_grants WHERE connection_id = $1', [made.id])).toEqual([]);
  });
});
