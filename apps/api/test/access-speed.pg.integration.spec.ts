/**
 * ACC.12 (#1386): how long the lists, home and the start of a Data Agent stream
 * take with 2,000 connections, 2,000 semantic models, 2,000 ontologies, 200
 * groups and 1,000 people: median and slowest of 10, for an administrator, a
 * person in 50 groups and a person with nothing. A measurement, not a check of
 * a limit: it prints the table.
 *
 * Opt-in (it takes minutes):
 *
 *   ACCESS_SPEED_IT=1 AUTH_E2E_PG_HOST=127.0.0.1 npx jest --config ./test/jest.config.js access-speed -w 1
 *
 * ACCESS_SPEED_SHAPE=upgrade gives every item to everyone instead, as the
 * upgrade leaves an existing deployment. The same file runs on the release
 * before access control (rows are written with SQL, and grants only where the
 * tables are there), where every person reaches every item.
 * ACCESS_SPEED_LOG_SQL_MS=5 has the server log the statements that take longer;
 * ACCESS_SPEED_KEEP=1 leaves the database for EXPLAIN (drop it afterwards).
 */
import { randomUUID } from 'crypto';
import { request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
import { AIMessageChunk } from '@langchain/core/messages';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import {
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  seedDatabase,
  useEnvironment,
  type RealApp,
} from './helpers/auth-pg.helper';

const DB = `knecta_access_speed_${process.env.ACCESS_SPEED_LABEL ?? 'after'}`;
const ITEMS = 2_000;
const PEOPLE = 1_000;
const GROUPS = 200;
const RUNS = 10;
const UPGRADE_SHAPE = process.env.ACCESS_SPEED_SHAPE === 'upgrade';
const describeSpeed = process.env.ACCESS_SPEED_IT === '1' ? describe : describe.skip;

/** A repeatable sequence, so that two runs hold the same rows. */
let state = 7;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const below = (n: number) => Math.floor(random() * n);

type Who = 'administrator' | 'in 50 groups' | 'nothing';

describeSpeed('Speed with 2,000 items, 200 groups and 1,000 people (#1386)', () => {
  let real: RealApp;
  let port: number;
  let guarded = false;
  let ontologyOfTheQuestion: string;
  const asked = {} as Record<Who, { id: string; token: string; chat: string }>;
  const results: { what: string; who: Who; median: number; slowest: number; answer: string }[] = [];

  let db: Awaited<ReturnType<typeof openClient>>;
  /** Rows of one table, many per statement. */
  async function insert(table: string, columns: string[], rows: unknown[][]) {
    for (let from = 0; from < rows.length; from += 500) {
      const part = rows.slice(from, from + 500);
      const values = part.map((_, row) => `(${columns.map((_c, i) => `$${row * columns.length + i + 1}`).join(', ')})`);
      await db.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${values.join(', ')}`, part.flat());
    }
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    useEnvironment(DB, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    seedDatabase(DB);
    db = await openClient(DB);
    guarded = (await db.query(`SELECT to_regclass('public.access_grants') AS t`)).rows[0].t !== null;

    const roles = new Map((await db.query('SELECT id, name FROM roles')).rows.map((row) => [row.name, row.id]));
    const now = new Date();
    const people = Array.from({ length: PEOPLE }, (_, n) => ({ id: randomUUID(), role: n === 0 ? 'admin' : n % 10 === 9 ? 'viewer' : 'contributor' }));
    await insert('users', ['id', 'email', 'display_name', 'updated_at'], people.map(({ id }, n) => [id, `persona${n}@example.com`, `Persona ${n}`, now]));
    await insert('user_roles', ['user_id', 'role_id'], people.map(({ id, role }) => [id, roles.get(role)]));
    const [admin, grouped, nothing, ...others] = people;
    const owner = () => others[below(others.length)].id;

    const connections = Array.from({ length: ITEMS }, () => ({ id: randomUUID(), owner: owner() }));
    await insert(
      'data_connections',
      ['id', 'name', 'db_type', 'host', 'port', 'database_name', 'created_by_user_id', 'updated_at'],
      connections.map((c, n) => [c.id, `Conexion ${n}`, 'postgresql', '127.0.0.1', 1, 'ventas', c.owner, now]),
    );
    const raw = shopModel();
    validateAndFixModel(raw);
    const document = JSON.stringify(checkOssieDocument(raw).document);
    const models = connections.map((c) => ({ id: randomUUID(), owner: owner(), connection: c.id }));
    await insert(
      'semantic_models',
      ['id', 'name', 'status', 'connection_id', 'database_name', 'model', 'table_count', 'created_by_user_id', 'updated_at'],
      models.map((m, n) => [m.id, `Modelo ${n}`, 'ready', m.connection, 'ventas', document, 2, m.owner, now]),
    );
    await insert(
      'semantic_model_sources',
      ['id', 'semantic_model_id', 'connection_id', 'database_name', 'key', 'position', 'updated_at'],
      models.map((m) => [randomUUID(), m.id, m.connection, 'ventas', 'main', 0, now]),
    );
    const ontologies = models.map((m, n) => ({ id: randomUUID() as string, owner: owner(), model: m.id, status: n % 50 === 0 ? 'failed' : 'ready' }));
    // The ontology the question is asked on: business concepts only, so no warehouse is needed
    ontologyOfTheQuestion = randomUUID();
    ontologies[ITEMS - 1] = { id: ontologyOfTheQuestion, owner: owner(), model: null as never, status: 'ready' };
    await insert(
      'ontologies',
      ['id', 'name', 'status', 'semantic_model_id', 'created_by_user_id', 'updated_at'],
      ontologies.map((o, n) => [o.id, `Ontologia ${n}`, o.status, o.model, o.owner, now]),
    );
    await insert('ontology_business_models', ['id', 'ontology_id', 'name', 'updated_at'], [[randomUUID(), ontologyOfTheQuestion, 'Compras', now]]);
    await insert(
      'ontology_concepts',
      ['id', 'ontology_id', 'name', 'type', 'description', 'updated_at'],
      [[randomUUID(), ontologyOfTheQuestion, 'Supplier', 'entity', 'A company we buy from.', now]],
    );

    const groups = Array.from({ length: GROUPS }, () => randomUUID());
    let mine = 0;
    if (guarded) {
      await insert('user_groups', ['id', 'name', 'updated_at'], groups.map((id, n) => [id, `Grupo ${n}`, now]));
      const members = new Set<string>();
      for (const id of groups) for (let n = 0; n < 20; n++) members.add(`${id} ${others[below(others.length)].id}`);
      for (const id of groups.slice(0, 50)) members.add(`${id} ${grouped.id}`);
      mine = 50;
      await insert('user_group_members', ['group_id', 'user_id'], [...members].map((pair) => pair.split(' ')));

      for (const [column, table, items, level] of [
        ['connection_id', 'data_connections', connections, 'use'],
        ['semantic_model_id', 'semantic_models', models, 'edit'],
        ['ontology_id', 'ontologies', ontologies, 'edit'],
      ] as const) {
        await db.query(`UPDATE ${table} SET owner_user_id = created_by_user_id`);
        const grants: unknown[][] = [];
        for (const { id } of items) {
          if (UPGRADE_SHAPE) {
            grants.push([randomUUID(), 'everyone', null, null, id, level, now]);
            continue;
          }
          if (random() < 0.3) continue; // private
          for (const group of new Set(Array.from({ length: below(4) }, () => groups[below(GROUPS)]))) {
            grants.push([randomUUID(), 'group', null, group, id, level, now]);
          }
          for (const user of new Set(Array.from({ length: below(6) }, () => others[below(others.length)].id))) {
            grants.push([randomUUID(), 'user', user, null, id, level, now]);
          }
        }
        if (table === 'ontologies' && !UPGRADE_SHAPE) {
          await db.query(`INSERT INTO access_grants (id, subject, group_id, ontology_id, level, updated_at) VALUES ($1, 'group', $2, $3, 'use', now()) ON CONFLICT DO NOTHING`, [
            randomUUID(),
            groups[0],
            ontologyOfTheQuestion,
          ]);
        }
        await insert('access_grants', ['id', 'subject', 'user_id', 'group_id', column, 'level', 'updated_at'], grants.filter((g) => !(g[4] === ontologyOfTheQuestion && g[3] === groups[0])));
      }
    }

    // Old chats of each of the three, as home lists them
    for (const [who, person] of [['administrator', admin], ['in 50 groups', grouped], ['nothing', nothing]] as const) {
      const chats = Array.from({ length: 20 }, () => randomUUID());
      await insert('data_chats', ['id', 'name', 'ontology_id', 'owner_id', 'updated_at'], chats.map((id) => [id, 'Compras', ontologyOfTheQuestion, person.id, now]));
      asked[who] = { id: person.id, token: '', chat: chats[0] };
    }
    await db.query('ANALYZE');
    // For EXPLAIN: the server logs every statement of this database that takes at least this long
    const logged = Number(process.env.ACCESS_SPEED_LOG_SQL_MS);
    if (logged > 0) await db.query(`ALTER DATABASE "${DB}" SET log_min_duration_statement = ${logged}`);
    process.stdout.write(`speed: ${guarded ? 'with' : 'without'} access control, ${mine} groups, ${(await db.query(guarded ? 'SELECT count(*)::int AS n FROM access_grants' : 'SELECT 0 AS n')).rows[0].n} grants\n`);

    real = await bootRealApp();
    await real.app.listen(0, '127.0.0.1');
    port = (real.app.getHttpServer().address() as AddressInfo).port;
    const jwt = real.module.get(JwtService, { strict: false });
    for (const [who, role] of [['administrator', 'admin'], ['in 50 groups', 'contributor'], ['nothing', 'contributor']] as const) {
      const person = asked[who];
      const { email } = (await db.query('SELECT email FROM users WHERE id = $1', [person.id])).rows[0];
      person.token = jwt.sign({ sub: person.id, email, roles: [role] });
    }

    const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    const model = {
      withStructuredOutput: () => ({ invoke: async () => ({ parsed: { kind: 'definition', needs: [{ phrase: 'Supplier', term: 'Supplier' }] }, raw: usage }) }),
      stream: async () =>
        (async function* () {
          yield new AIMessageChunk({ content: 'A supplier sells goods to us.', ...usage });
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
  }, 600_000);

  afterAll(async () => {
    await real?.close();
    await db?.end();
    if (!process.env.ACCESS_SPEED_KEEP) await dropDatabase(DB);
  });

  const record = (what: string, who: Who, taken: number[], answer: string) => {
    const sorted = [...taken].sort((a, b) => a - b);
    const median = Math.round((sorted[RUNS / 2 - 1] + sorted[RUNS / 2]) / 2);
    results.push({ what, who, median, slowest: Math.round(sorted[RUNS - 1]), answer });
  };

  /** The time to the first bytes of the response of the stream route: its first event, or the refusal. */
  const firstEvent = (who: Who, path: string) =>
    new Promise<{ ms: number; answer: string }>((resolve, reject) => {
      const start = performance.now();
      const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { authorization: `Bearer ${asked[who].token}` } }, (res) => {
        let first: { ms: number; answer: string } | undefined;
        res.on('data', (chunk: Buffer) => {
          const type = /"type":"([a-z_]+)"/.exec(chunk.toString('utf8'))?.[1];
          const code = /"code":"([A-Z_]+)"/.exec(chunk.toString('utf8'))?.[1];
          first ??= { ms: performance.now() - start, answer: `${res.statusCode} ${type ?? code ?? ''}` };
        });
        // The next run starts once this answer has ended
        res.on('end', () => resolve(first!));
      });
      req.on('error', reject);
      req.end();
    });

  it('measures', async () => {
    for (const who of Object.keys(asked) as Who[]) {
      for (const [what, path] of [
        ['list connections', '/api/connections'],
        ['list semantic models', '/api/semantic-models'],
        ['list ontologies', '/api/ontologies'],
        ['home summary', '/api/home/summary'],
      ]) {
        const taken: number[] = [];
        let answer = '';
        for (let n = 0; n <= RUNS; n++) {
          const start = performance.now();
          const res = await request(real.app.getHttpServer()).get(path).set('Authorization', `Bearer ${asked[who].token}`);
          if (n > 0) taken.push(performance.now() - start); // the first one warms up
          expect([path, res.status]).toEqual([path, 200]);
          answer = what === 'home summary' ? `${res.body.data.state}` : `total ${res.body.data.total}`;
        }
        record(what, who, taken, answer);
      }

      const taken: number[] = [];
      let answer = '';
      for (let n = 0; n <= RUNS; n++) {
        const chatId = asked[who].chat;
        const messageId = randomUUID();
        await db.query(`INSERT INTO data_chat_messages (id, chat_id, role, content) VALUES ($1, $2, 'user', 'What is a Supplier?')`, [randomUUID(), chatId]);
        await db.query(`INSERT INTO data_chat_messages (id, chat_id, role, content, status, metadata) VALUES ($1, $2, 'assistant', '', 'generating', '{}')`, [messageId, chatId]);
        const first = await firstEvent(who, `/api/data-agent/chats/${chatId}/messages/${messageId}/stream`);
        if (n > 0) taken.push(first.ms);
        answer = first.answer;
      }
      record('stream, first event', who, taken, answer);
    }

    process.stdout.write(
      ['| what | who | median ms | slowest ms | answer |', '|---|---|---|---|---|', ...results.map((r) => `| ${r.what} | ${r.who} | ${r.median} | ${r.slowest} | ${r.answer} |`)].join('\n') + '\n',
    );
  }, 600_000);
});
