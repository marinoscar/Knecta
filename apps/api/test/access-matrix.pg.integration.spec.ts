/**
 * ACC.12 (#1386; docs/specs/ACCESS-CONTROL.md): the leak test. Every route of
 * the running application that reaches a connection, a semantic model, an
 * ontology or something made from one, called by the administrator, the owner,
 * a person with `edit`, one with `use`, a member of a group with `use` and a
 * person with nothing. They share one role, so only their access differs.
 *
 * What a route must answer comes from the access it declares. A route that
 * declares none, or `in-service`, needs an entry in `EXPECT`: a new route
 * without one fails here, and so does an entry whose route is gone.
 *
 * Whoever has no access never gets the marker that every name and text behind
 * the protected items holds, nor the id of a row behind them, in a header or a
 * body, gets the answer of an unknown id, and changes no row.
 *
 * LLM models differ: there is `use` only and no owner, an administrator
 * reaches all, the default is everyone's. Of the model shared with nobody, no
 * answer of any route read here holds a word, whoever asks but the
 * administrator.
 *
 * Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import type { AccessItemType, AccessLevel } from '../src/access/access-items';
import { authoringDocument } from '../src/semantic-models/elements/__tests__/authoring-fixtures';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { comparable } from './helpers/access-semantic-models.helper';
import { bootMatrix, MARK, PRIVATE, WHOS, type Answer, type MatrixApp, type Method, type Own, type Items, type Registered, type Who } from './helpers/access-matrix.helper';

const DB = 'knecta_access_matrix';

/** The first word of every path of a protected area. */
const PROTECTED = ['access', 'catalog', 'connections', 'data-agent', 'data-imports', 'groups', 'home', 'jobs', 'llm/models', 'ontologies', 'ontology-doctor', 'semantic-models'];
/** Areas that reach no shared item: their reads are only swept for leaks. A new area must be put in one of the two lists. */
// `llm` is what is left beside `llm/models`: the providers and their models, which permissions guard
const OUTSIDE = [
  'admin', 'ai-usage', 'allowlist', 'api-docs', 'auth', 'benchmarks', 'change-history', 'health', 'llm', 'oauth', 'pat', 'sample-data', 'storage',
  'system-settings', 'user-settings', 'users',
];

const ALL: Who[] = ['admin', 'owner', 'editor', 'user', 'member'];
const OWNER: Who[] = ['owner'];

type IdName = keyof Own | 'connectionId' | 'modelId' | 'ontologyId' | 'runId' | 'llmModelId' | 'grantId';
type Sent = { query?: Record<string, string>; body?: unknown };

type Expect =
  /** Open to all who have the permission of the route; only `sees` find the items in it. */
  | { kind: 'list'; sees: Who[]; otherwise: number }
  /** Holds nothing of an item, whoever asks. */
  | { kind: 'none'; query?: Record<string, string> }
  /** `of` is its person's only, and the administrators' when `admin`: to anyone else it does not exist. */
  | { kind: 'own'; of: keyof Own; admin?: boolean; send?: (id: string) => Sent }
  /** Needs `level` on an item. Declared by the route, or named here when the item is in the query, in the body or behind a run. */
  | { kind: 'item'; type: AccessItemType; level: AccessLevel; of: IdName; send?: (id: string) => Sent }
  /** A permission that only the administrator role of an installation holds. */
  | { kind: 'permission'; permission: string; query?: Record<string, string> }
  /** The public chat: the token is the access. */
  | { kind: 'token' }
  /** Takes an MCP token only; its tools are tested on their own. */
  | { kind: 'mcp' };

const list = (sees: Who[] = ALL, otherwise = 200): Expect => ({ kind: 'list', sees, otherwise });
const none = (query?: Record<string, string>): Expect => ({ kind: 'none', query });
const own = (of: keyof Own, send?: (id: string) => Sent, admin = false): Expect => ({ kind: 'own', of, send, admin });
const item = (type: AccessItemType, level: AccessLevel, of: IdName, send?: (id: string) => Sent): Expect => ({ kind: 'item', type, level, of, send });
const permission = (name: string, query?: Record<string, string>): Expect => ({ kind: 'permission', permission: name, query });
const imports = (of: 'importId' | 'importRunId', send?: (id: string) => Sent) => own(of, send, true);
const chat = (send?: (id: string) => Sent) => own('chatId', send);

/** Every route of a protected area that declares no level on an item in its path. */
const EXPECT: Record<string, Expect> = {
  'GET /access/review': permission('rbac:manage'),
  'GET /access/review/export': permission('rbac:manage', { format: 'csv' }),
  'GET /access/subjects': none({ q: MARK }),

  'GET /catalog/connections': list(),
  'GET /catalog/tables': item('connection', 'use', 'connectionId', (id) => ({ query: { connectionIds: id, database: 'db' } })),
  'POST /catalog/tables/resolve': item('connection', 'use', 'connectionId', (id) => ({ body: { filter: { connectionIds: [id], database: 'db' } } })),
  'GET /catalog/tables/columns': item('connection', 'use', 'connectionId', (id) => ({ query: { connectionId: id, database: 'db', schema: 'public', table: 't' } })),
  'GET /catalog/usage': item('connection', 'use', 'connectionId', (id) => ({ query: { connectionId: id } })),
  'GET /connections': list(),
  'POST /connections': none(),
  'POST /connections/test': none(),

  'GET /data-agent/answers/export': permission('data_agent:diagnostics', { format: 'csv' }),
  'GET /data-agent/chats': list(OWNER),
  'POST /data-agent/chats': item('ontology', 'use', 'ontologyId', (id) => ({ body: { name: 'c', ontologyId: id } })),
  'GET /data-agent/chats/:id': chat(),
  'PATCH /data-agent/chats/:id': chat(() => ({ body: { name: 'c' } })),
  'DELETE /data-agent/chats/:id': chat(),
  'POST /data-agent/chats/:id/messages': chat(() => ({ body: { content: 'q' } })),
  'POST /data-agent/chats/:id/share': chat(() => ({ body: {} })),
  'GET /data-agent/chats/:id/share': chat(),
  'DELETE /data-agent/chats/:id/share': chat(),
  'GET /data-agent/chats/:chatId/diagnostics': chat(),
  'GET /data-agent/chats/:chatId/messages/:messageId/diagnostics': chat(),
  'GET /data-agent/chats/:chatId/messages/:messageId/traces': chat(),
  'POST /data-agent/chats/:chatId/messages/:messageId/stream': chat(),
  'POST /data-agent/chats/:chatId/messages/:messageId/stop': chat(),
  'POST /data-agent/chats/:chatId/messages/:messageId/answer-now': chat(),
  'PUT /data-agent/chats/:chatId/messages/:messageId/feedback': chat(() => ({ body: { rating: 'up' } })),
  'DELETE /data-agent/chats/:chatId/messages/:messageId/feedback': chat(),
  'GET /data-agent/features': none(),
  'GET /data-agent/ontologies/:id/starter-questions': item('ontology', 'use', 'ontologyId'),
  'GET /data-agent/preferences': list(OWNER),
  'POST /data-agent/preferences': item('ontology', 'use', 'ontologyId', (id) => ({ body: { ontologyId: id, key: 'units', value: 'kg' } })),
  'PATCH /data-agent/preferences/:id': own('preferenceId', () => ({ body: { value: 'lb' } })),
  'DELETE /data-agent/preferences/:id': own('preferenceId'),
  'DELETE /data-agent/preferences': none(),
  'GET /data-agent/share/:shareToken': { kind: 'token' },
  'GET /data-agent/mcp': { kind: 'mcp' },
  'POST /data-agent/mcp': { kind: 'mcp' },
  'DELETE /data-agent/mcp': { kind: 'mcp' },

  'GET /data-imports': list(['admin', 'owner']),
  'POST /data-imports/upload': none(),
  'GET /data-imports/:id': imports('importId'),
  'PATCH /data-imports/:id': imports('importId', () => ({ body: {} })),
  'DELETE /data-imports/:id': imports('importId'),
  'GET /data-imports/:id/preview': imports('importId'),
  'POST /data-imports/:id/preview': imports('importId', () => ({ body: { sheetName: 'Sheet1' } })),
  'GET /data-imports/:id/runs': imports('importId'),
  'POST /data-imports/runs': imports('importId', (id) => ({ body: { importId: id } })),
  'GET /data-imports/runs/:runId': imports('importRunId'),
  'DELETE /data-imports/runs/:runId': imports('importRunId'),
  'POST /data-imports/runs/:runId/cancel': imports('importRunId'),
  'POST /data-imports/runs/:runId/stream': imports('importRunId'),

  'GET /groups': permission('users:read'),
  'POST /groups': permission('users:write'),
  'GET /groups/:id': permission('users:read'),
  'PATCH /groups/:id': permission('users:write'),
  'DELETE /groups/:id': permission('users:write'),
  'PUT /groups/:id/members': permission('users:write'),

  'GET /home/summary': list(),
  'GET /jobs/mine': list(OWNER),

  // Everyone gets the default model; a marker is in the shared one and the private one
  'GET /llm/models': list(['admin', 'user', 'member']),

  'GET /ontologies': list(),
  'POST /ontologies': item('semantic_model', 'use', 'modelId', (id) => ({ body: { name: `o-${randomUUID()}`, semanticModelId: id } })),
  'GET /ontologies/business/template': none(),
  'GET /ontologies/excel/template': none(),
  // A package import is its uploader's only
  'POST /ontologies/packages': none(),
  'GET /ontologies/packages/:packageId': own('packageImportId'),
  'POST /ontologies/packages/:packageId/check': own('packageImportId', () => ({ body: { ontologyName: 'n' } })),
  'POST /ontologies/packages/:packageId/import': own('packageImportId'),
  'POST /ontologies/packages/:packageId/continue': own('packageImportId'),
  'POST /ontologies/packages/:packageId/cancel': own('packageImportId'),
  'DELETE /ontologies/packages/:packageId': own('packageImportId'),
  'GET /ontology-doctor/schedule': permission('system_settings:read'),
  'GET /ontology-doctor/schedule/preview': permission('system_settings:read', { time: '06:00', timeZone: 'UTC' }),

  'GET /semantic-models': list(),
  'GET /semantic-models/runs': list(),
  'POST /semantic-models/runs': item('connection', 'use', 'connectionId', (id) => ({
    body: { name: `run-${randomUUID()}`, selection: [{ connectionId: id, database: 'db', schema: 'public', table: 't' }] },
  })),
  'POST /semantic-models/import': item('connection', 'use', 'connectionId', (id) => ({
    body: {
      name: `file-${randomUUID()}`,
      document: JSON.stringify(authoringDocument()),
      format: 'json',
      dryRun: true,
      sourceMap: { db: { connectionId: id, database: 'db' } },
    },
  })),
  'GET /semantic-models/runs/:runId': item('semantic_model', 'use', 'runId'),
  'GET /semantic-models/runs/:runId/traces': item('semantic_model', 'edit', 'runId'),
  'POST /semantic-models/runs/:runId/cancel': item('semantic_model', 'edit', 'runId'),
  'POST /semantic-models/runs/:runId/stream': item('semantic_model', 'edit', 'runId'),
  'DELETE /semantic-models/runs/:runId': item('semantic_model', 'edit', 'runId'),
  // The same of a new model from a YAML or JSON file
  'GET /semantic-models/document/jobs/latest': list(OWNER, 404),
  'GET /semantic-models/document/jobs/:jobId': own('newDocumentJobId'),
  'POST /semantic-models/document/jobs/:jobId/cancel': own('newDocumentJobId'),
  'POST /semantic-models/document/check': none(),
  'POST /semantic-models/document/import': own('newDocumentJobId', (id) => ({ body: { checkJobId: id } })),
  'GET /semantic-models/drafts': list(OWNER),
  // A draft keeps the connections it is given unchecked until a run (access-connection-naming.pg); a run it copies needs access
  'POST /semantic-models/drafts': item('semantic_model', 'use', 'runId', (id) => ({ body: { fromRunId: id } })),
  'GET /semantic-models/drafts/:id': own('draftId'),
  'PATCH /semantic-models/drafts/:id': own('draftId', () => ({ body: { name: 'n' } })),
  'DELETE /semantic-models/drafts/:id': own('draftId'),
  'GET /semantic-models/drafts/:id/context': own('draftId'),
  'PUT /semantic-models/drafts/:id/context': own('draftId', () => ({ body: { parts: [] } })),
  'GET /semantic-models/drafts/:id/tables-in-documents': own('draftId'),
  'POST /semantic-models/drafts/:id/context/files': own('draftId'),
  'GET /semantic-models/drafts/:id/context/files/:fileId': own('draftId'),
  'DELETE /semantic-models/drafts/:id/context/files/:fileId': own('draftId'),
  // The latest of one's own: with none there is nothing to answer
  'GET /semantic-models/excel/jobs/latest': list(OWNER, 404),
  'GET /semantic-models/excel/jobs/:jobId': own('newModelJobId'),
  'POST /semantic-models/excel/jobs/:jobId/cancel': own('newModelJobId'),
  'POST /semantic-models/excel/check': none(),
  'POST /semantic-models/excel/import': own('newModelJobId', (id) => ({ body: { checkJobId: id } })),
  'GET /semantic-models/excel/template': none(),
  'POST /semantic-models/validate': none(),
  'POST /semantic-models/context/measure': none(),
};

/** Bodies for routes that declare their access, so that one that were let in would change a row. */
const BODY: Record<string, unknown> = { 'PUT /llm/models/:id/access': { subject: { kind: 'everyone' }, level: 'use' } };

/** Permissions that list every item by design: only the administrator role holds them. */
const REACHES_ALL = ['rbac:manage', 'data_agent:diagnostics'];

/** Query a read needs to get as far as what it reads. */
const QUERY: Record<string, Record<string, string>> = {
  'GET /ontologies/:id/graph/search': { q: 'ped' },
  'GET /ontologies/:id/business/search': { q: 'sup' },
  'GET /ontologies/:id/business/history/compare': { from: '1', to: '1' },
  'GET /semantic-models/:id/history/compare': { from: '1', to: '1' },
  'GET /ontologies/:id/business/attributes': { concept: `${MARK}Supplier` },
  'GET /ontologies/:id/data-gaps/export': { format: 'csv' },
  'GET /ontologies/:id/answers/export': { format: 'xlsx' },
};

/** POSTs that only read: also asked with a personal access token. */
const READING_POSTS = ['POST /catalog/tables/resolve'];

/** Every MCP tool that names an ontology, with the rest of its arguments. Checked against `tools/list`. */
const ONTOLOGY_TOOLS: Record<string, Record<string, unknown>> = {
  get_ontology: {},
  get_dataset_schema: { dataset: `${MARK}orders` },
  list_concepts: {},
  get_concept: { name: `${MARK}Supplier` },
  ask_question: { question: 'What is it?' },
};

const RANK: Record<AccessLevel, number> = { use: 1, edit: 2, owner: 3 };

/** The level a person holds on the protected item of a type; a connection has no `edit`. */
function held(who: Who, type: AccessItemType): AccessLevel | null {
  // A model has no owner: the administrator reaches it, others what they were granted
  if (type === 'ai_model') return who === 'admin' ? 'owner' : who === 'user' || who === 'member' ? 'use' : null;
  if (who === 'admin' || who === 'owner') return 'owner';
  if (who === 'nobody') return null;
  return who === 'editor' && type !== 'connection' ? 'edit' : 'use';
}

const WORD: Record<string, [AccessItemType, IdName]> = {
  connection: ['connection', 'connectionId'],
  semantic_model: ['semantic_model', 'modelId'],
  ontology: ['ontology', 'ontologyId'],
  ai_model: ['ai_model', 'llmModelId'],
};

const areaOf = (route: string) => {
  const [, first, second] = route.split(' ')[1].split('/');
  return first === 'llm' && second === 'models' ? 'llm/models' : first;
};
const methodOf = (route: string) => route.split(' ')[0];
const isRead = (route: string) => methodOf(route) === 'GET' || READING_POSTS.includes(route);

describeAccessPg('The leak test: every route, by every person, through every door (#1386)', () => {
  jest.setTimeout(900_000);
  let m: MatrixApp;
  let routes: Registered[];
  const covered = new Set<string>();
  const calls = { session: 0, token: 0, mcp: 0, sweep: 0 };
  /** Reads in which a person with access saw the marker: what proves that the search for it can find it. */
  const seen = new Set<string>();

  beforeAll(async () => {
    m = await bootMatrix(DB);
    routes = m.routes();
  }, 300_000);

  afterAll(async () => {
    process.stdout.write(
      `\nLeak test: ${routes?.length} routes registered, ${covered.size} of protected areas called, ${WHOS.length + 2} people, ` +
        `${calls.session} calls with a session, ${calls.token} with a personal access token, ${calls.mcp} through MCP, ` +
        `${calls.sweep} as a Contributor and a Viewer with nothing; the marker was seen by a person with access on ${seen.size} reads.\n`,
    );
    await m?.close();
    await dropDatabase(DB);
  });

  const protectedRoutes = () => routes.filter(({ route }) => PROTECTED.includes(areaOf(route)));

  const expectationOf = ({ route, access }: Registered): Expect => {
    if (typeof access === 'object') {
      const [type, of] = WORD[access.type];
      return item(type, access.level, of, route in BODY ? () => ({ body: BODY[route] }) : undefined);
    }
    return EXPECT[route];
  };

  /** The value of each path parameter: the same name stands for another row in another area. */
  function pathOf(route: string, ids: Partial<Record<IdName, string>>): { path: string; sent: string[] } {
    const template = route.split(' ')[1];
    const w = m.world;
    const p = w.params;
    const ontology = template.startsWith('/ontologies');
    const value = (name: string): string => {
      if (name === 'id') {
        if (/^\/(connections|catalog\/connections)\//.test(template)) return ids.connectionId ?? w.connectionId;
        if (template.startsWith('/semantic-models/drafts')) return ids.draftId ?? w.draftId;
        if (template.startsWith('/semantic-models')) return ids.modelId ?? w.modelId;
        if (ontology || template.startsWith('/data-agent/ontologies')) return ids.ontologyId ?? w.ontologyId;
        if (template.startsWith('/data-agent/chats')) return ids.chatId ?? w.chatId;
        if (template.startsWith('/data-agent/preferences')) return ids.preferenceId ?? w.preferenceId;
        if (template.startsWith('/data-imports')) return ids.importId ?? w.importId;
        if (template.startsWith('/llm/models')) return ids.llmModelId ?? w.llmModelId;
        return randomUUID();
      }
      if (name === 'packageId') return ids.packageImportId ?? w.packageImportId;
      if (name === 'runId') {
        if (template.startsWith('/data-imports')) return ids.importRunId ?? w.importRunId;
        return ontology ? p.doctorRunId : (ids.runId ?? w.runId);
      }
      if (name === 'jobId') {
        if (template.startsWith('/semantic-models/excel')) return ids.newModelJobId ?? w.newModelJobId;
        if (template.startsWith('/semantic-models/document')) return ids.newDocumentJobId ?? w.newDocumentJobId;
        if (ontology) return template.includes('/usage/') ? p.rebuildJobId : p.ontologyJobId;
        if (template.includes('/document/')) return p.modelDocumentJobId;
        return template.includes('/synonyms') ? p.synonymJobId : p.modelJobId;
      }
      // A grant that exists, so that a removal that were let in would be seen
      if (name === 'grantId' && template.startsWith('/llm/models')) return ids.grantId ?? w.grantId;
      if (name === 'chatId') return ids.chatId ?? w.chatId;
      if (name === 'messageId') return ids.messageId ?? w.messageId;
      if (name === 'lineageId') return ontology ? p.ontologyLineageId : p.modelLineageId;
      // A parameter this spec does not know is given an id nothing has
      return p[name] ?? randomUUID();
    };
    const sent: string[] = [];
    const path = template.replace(/:(\w+)/g, (_, name: string) => {
      const v = value(name);
      sent.push(v);
      return encodeURIComponent(v);
    });
    return { path, sent };
  }

  /** `target`: the id the expectation is about, replaced by another to ask for one that does not exist. */
  async function call(token: string | undefined, route: string, expectation: Expect, ids: Partial<Record<IdName, string>>, target?: string) {
    const all = { ...ids };
    const of = 'of' in expectation ? expectation.of : undefined;
    const id = target ?? (of ? (all[of] ?? (m.world as never as Record<string, string>)[of]) : undefined);
    if (of && id) all[of] = id;
    const extra: Sent = ('send' in expectation && id && expectation.send?.(id)) || {};
    const { path, sent } = pathOf(route, all);
    const query = { ...QUERY[route], ...('query' in expectation ? expectation.query : undefined), ...extra.query };
    const search = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
    const method = methodOf(route).toLowerCase() as Method;
    const body = ['post', 'put', 'patch'].includes(method) ? (extra.body ?? {}) : undefined;
    const res = await m.send(token, method, `${path}${search}`, body);
    return { res, id, sent: [...sent, ...Object.values(query), JSON.stringify(body ?? '')] };
  }

  /** What of the protected items is in an answer, the caller's own words left out. */
  function leaked(res: Answer, sent: string[]): string[] {
    let text = res.text.toLowerCase();
    for (const word of sent) {
      for (const part of [word, encodeURIComponent(word)]) if (part.length >= 3) text = text.split(part.toLowerCase()).join('-');
    }
    const found = [...text.matchAll(new RegExp(`.{0,40}${MARK}[\\w-]*`, 'g'))].map((x) => x[0]);
    const ids = m.world.secrets.filter((id) => !sent.some((s) => s.includes(id)) && text.includes(id));
    return [...new Set([...found, ...ids])].slice(0, 5);
  }

  const same = (a: Answer, aId: string, b: Answer, bId: string) =>
    a.status === b.status &&
    (a.body && b.body ? JSON.stringify(comparable(a as never, aId)) === JSON.stringify(comparable(b as never, bId)) : a.text.split('\n').slice(1).join() === b.text.split('\n').slice(1).join());

  /** The provider administration lists every provider by name: a provider is no item. Its models are. */
  const providerNames = (route: string) =>
    route === 'GET /llm/providers' ? Object.values(m.world.llm.models).map((model) => model.provider.name) : [];

  /** A word of the model that is shared with nobody, in an answer to anyone but the administrator. */
  function privateLeak(res: Answer, sent: string[]): string[] {
    const { id } = m.world.llm.models.private;
    const mine = new Set(leaked(res, sent));
    let text = res.text.toLowerCase();
    for (const word of sent) if (word.length >= 3) text = text.split(word.toLowerCase()).join('-');
    return [...mine].filter((found) => found.includes(PRIVATE) || found === id).concat(text.includes(PRIVATE) ? [PRIVATE] : []).slice(0, 3);
  }

  const short = (res: Answer) => `${res.status} ${res.body?.code ?? ''} ${res.body?.message ?? ''}`.trim();

  /** Whether the person may use the route, by the expectation alone. */
  function entitled(who: Who, expectation: Expect): boolean {
    switch (expectation.kind) {
      case 'item': {
        const level = held(who, expectation.type);
        return !!level && RANK[level] >= RANK[expectation.level];
      }
      case 'own':
        return who === 'owner' || (!!expectation.admin && who === 'admin');
      default:
        return true;
    }
  }

  /** One call of one route by one person, judged; a problem per line. */
  async function judge(who: Who, door: 'session' | 'token', entry: Registered, ids: Partial<Record<IdName, string>> = {}): Promise<string[]> {
    const { route } = entry;
    const expectation = expectationOf(entry);
    const person = m.people[who];
    const token = door === 'token' ? person.pat : person.token;
    const problems: string[] = [];
    const say = (text: string) => problems.push(`${route} | ${who} | ${door}: ${text}`);
    covered.add(route);
    const { res, id, sent } = await call(token, route, expectation, ids).catch((error: Error) => {
      throw new Error(`${route} | ${who} | ${door}: ${error.message}`);
    });
    calls[door]++;
    if (res.status === 500) say(`crashed: ${res.text.slice(-400)}`);
    const leaks = leaked(res, sent);
    // The access review is for those who reach everything
    const reachesAll = expectation.kind === 'permission' && REACHES_ALL.includes(expectation.permission);
    const hidden = who === 'admin' || reachesAll ? [] : privateLeak(res, sent);
    if (hidden.length) say(`LEAK of the private model ${JSON.stringify(hidden)} in ${short(res)}`);
    const mayNot = () => leaks.length && say(`LEAK ${JSON.stringify(leaks)} in ${short(res)}`);
    // A route that needs a web session refuses every token alike, before anything is looked at
    if (door === 'token' && res.body?.code === 'WEB_SESSION_REQUIRED') return (mayNot(), problems);
    switch (expectation.kind) {
      case 'item':
      case 'own': {
        const unknownId = randomUUID();
        const level = expectation.kind === 'item' ? held(who, expectation.type) : entitled(who, expectation) ? 'owner' : null;
        if (!level) {
          mayNot();
          const unknown = await call(token, route, expectation, ids, unknownId);
          calls[door]++;
          if (res.status !== 404) say(`expected 404, got ${short(res)}`);
          if (!same(res, id!, unknown.res, unknownId)) say(`not the answer of an unknown id: ${short(res)} against ${short(unknown.res)}`);
        } else if (expectation.kind === 'item' && RANK[level] < RANK[expectation.level]) {
          const want = JSON.stringify({ required: expectation.level, level });
          if (res.status !== 403 || res.body?.code !== 'ACCESS_LEVEL_REQUIRED' || JSON.stringify(res.body?.details) !== want) {
            say(`expected 403 ACCESS_LEVEL_REQUIRED ${want}, got ${short(res)} ${JSON.stringify(res.body?.details)}`);
          }
        } else {
          if (leaks.length) seen.add(route);
          // Past the check: whatever else the route says, it is no refusal of access
          if ([401, 403].includes(res.status) && ['ACCESS_LEVEL_REQUIRED', 'CONNECTION_ACCESS_REQUIRED', 'FORBIDDEN', 'ONTOLOGY_ACCESS_REMOVED', undefined].includes(res.body?.code)) {
            say(`has access, was refused: ${short(res)}`);
          } else if (res.status === 404) {
            const unknown = await call(token, route, expectation, ids, unknownId);
            calls[door]++;
            if (same(res, id!, unknown.res, unknownId)) say(`has access, was told the id does not exist: ${short(res)}`);
          }
        }
        break;
      }
      case 'list':
        if (expectation.sees.includes(who)) {
          if (res.status !== 200) say(`expected 200, got ${short(res)}`);
          if (!leaks.length) say(`has access and does not find the item: the check for a leak would prove nothing here`);
          else seen.add(route);
        } else {
          mayNot();
          if (res.status !== expectation.otherwise) say(`expected ${expectation.otherwise} without the item, got ${short(res)}`);
        }
        break;
      case 'none':
      case 'permission':
        // The role of these people has every permission; two of them are made to reach every item
        if (!(expectation.kind === 'permission' && REACHES_ALL.includes(expectation.permission))) mayNot();
        break;
      case 'token':
        mayNot();
        if (res.status !== 404) say(`expected 404 for an unknown token, got ${short(res)}`);
        break;
      case 'mcp':
        mayNot();
        if (res.status !== 401) say(`expected 401 without an MCP token, got ${short(res)}`);
        break;
    }
    return problems;
  }

  it('has an expectation for every route of a protected area, and none for a route that is gone', () => {
    expect([...new Set(routes.map(({ route }) => areaOf(route)))].filter((area) => !PROTECTED.includes(area) && !OUTSIDE.includes(area))).toEqual([]);
    expect(protectedRoutes().filter((r) => !expectationOf(r)).map((r) => r.route)).toEqual([]);
    const listed = new Set(protectedRoutes().filter((r) => typeof r.access !== 'object').map((r) => r.route));
    expect(Object.keys(EXPECT).filter((route) => !listed.has(route))).toEqual([]);
    // A declared level outside the protected areas would be a route this spec does not call
    expect(routes.filter((r) => r.access && !PROTECTED.includes(areaOf(r.route))).map((r) => r.route)).toEqual([]);
    expect(protectedRoutes().length).toBeGreaterThan(250);
  });

  describe('reads', () => {
    it.each(PROTECTED)('%s: with a session and with a personal access token', async (area) => {
      const problems: string[] = [];
      for (const entry of protectedRoutes().filter((r) => areaOf(r.route) === area && isRead(r.route) && expectationOf(r))) {
        // Nobody first: what a read makes on first use must not come from them
        for (const who of ['nobody', ...ALL] as Who[]) {
          problems.push(...(await judge(who, 'session', entry)), ...(await judge(who, 'token', entry)));
        }
      }
      expect(problems).toEqual([]);
    });
  });

  describe('writes that are refused change no row', () => {
    it.each(PROTECTED)('%s', async (area) => {
      const problems: string[] = [];
      for (const entry of protectedRoutes().filter((r) => areaOf(r.route) === area && !isRead(r.route) && expectationOf(r))) {
        const expectation = expectationOf(entry);
        const refused = WHOS.filter((who) =>
          expectation.kind === 'item' || expectation.kind === 'own' ? !entitled(who, expectation) : who === 'nobody',
        );
        for (const who of refused) {
          const before = await m.fingerprint();
          const opened = m.trap.opened;
          problems.push(...(await judge(who, 'session', entry)));
          const changed = (await m.fingerprint()).filter((line) => !before.includes(line)).map((line) => line.split(' ')[0]);
          if (changed.length) problems.push(`${entry.route} | ${who}: rows changed in ${changed.join()}`);
          if (who === 'nobody' && m.trap.opened !== opened) problems.push(`${entry.route} | ${who}: reached the data source`);
        }
      }
      expect(problems).toEqual([]);
    });
  });

  describe('MCP', () => {
    it('every tool and resource answers a person without access like an unknown ontology', async () => {
      const problems: string[] = [];
      const { ontologyId } = m.world;
      for (const who of ['nobody', ...ALL] as Who[]) {
        const client = await m.mcp(m.people[who]);
        const access = who !== 'nobody';
        const tools = await client.tools();
        expect(tools.map((t) => t.name).sort()).toEqual([...Object.keys(ONTOLOGY_TOOLS), 'list_ontologies'].sort());
        expect(tools.filter((t) => t.inputSchema?.properties?.ontologyId).map((t) => t.name).sort()).toEqual(Object.keys(ONTOLOGY_TOOLS).sort());

        const check = (what: string, answer: unknown, mustHold?: boolean, sent: string[] = [ontologyId]) => {
          calls.mcp++;
          const text = JSON.stringify(answer);
          const found = leaked({ status: 200, body: answer, text }, access ? [] : [ontologyId, `${MARK}orders`, `${MARK}Supplier`].filter((word) => sent.includes(word)));
          if (!access && found.length) problems.push(`${what} | ${who}: LEAK ${JSON.stringify(found)}`);
          if (who !== 'admin' && text.includes(PRIVATE)) problems.push(`${what} | ${who}: LEAK of the private model`);
          if (access && mustHold && !found.length) problems.push(`${what} | ${who}: has access and does not find the item`);
        };
        check('list_ontologies', await client.tool('list_ontologies'), true);
        check('resources/list', await client.rpc('resources/list', {}));
        check('resources/templates/list', await client.rpc('resources/templates/list', {}));
        check('resources/read ontologies', await client.rpc('resources/read', { uri: 'knecta://ontologies' }), true);
        for (const [name, extra] of Object.entries(ONTOLOGY_TOOLS)) {
          const unknown = randomUUID();
          const answer = await client.tool(name, { ontologyId, ...extra });
          const missing = await client.tool(name, { ontologyId: unknown, ...extra });
          calls.mcp++;
          const equal = JSON.stringify(answer).split(ontologyId).join('<id>') === JSON.stringify(missing).split(unknown).join('<id>');
          check(name, answer, name === 'get_ontology' || name === 'get_concept', [ontologyId, ...Object.values(extra).map(String)]);
          if (!access && !(answer.isError && equal)) problems.push(`${name} | ${who}: not the answer of an unknown id`);
          if (access && equal) problems.push(`${name} | ${who}: has access, was told the id does not exist`);
        }
        for (const uri of [(id: string) => `knecta://ontologies/${id}`, (id: string) => `knecta://ontologies/${id}/datasets/${MARK}orders`]) {
          const unknown = randomUUID();
          const answer = await client.rpc('resources/read', { uri: uri(ontologyId) });
          const missing = await client.rpc('resources/read', { uri: uri(unknown) });
          calls.mcp++;
          const equal = JSON.stringify(answer.error ?? answer.result).split(ontologyId).join('<id>') === JSON.stringify(missing.error ?? missing.result).split(unknown).join('<id>');
          check(uri('<id>'), answer, false, [ontologyId, uri(ontologyId).split('/').pop()!]);
          if (!access && !(answer.error && equal)) problems.push(`${uri('<id>')} | ${who}: not the answer of an unknown id`);
        }
      }
      expect(problems).toEqual([]);
    });
  });

  describe('the roles of an installation', () => {
    it('only the administrator role holds what reaches every item', async () => {
      // `llm_providers:write` guards the Share routes of a model and the administration of providers
      const needed = [...new Set(Object.values(EXPECT).flatMap((e) => (e.kind === 'permission' ? [e.permission] : []))), 'llm_providers:write', 'llm_providers:delete'];
      const roles = await m.app.prisma.role.findMany({
        where: { name: { in: ['contributor', 'viewer'] }, rolePermissions: { some: { permission: { name: { in: needed.filter((p) => p !== 'users:read') } } } } },
      });
      expect(roles.map((r) => r.name)).toEqual([]);
    });

    it('a Contributor and a Viewer with nothing find nothing in any read of the API', async () => {
      const problems: string[] = [];
      const reads = routes.filter(({ route }) => methodOf(route) === 'GET' && (PROTECTED.includes(areaOf(route)) || !route.includes(':')));
      // Sign-in pages redirect away, and streams of other areas are not items
      for (const entry of reads.filter((r) => !/^GET \/(auth\/(google|microsoft)|oauth\/authorize)/.test(r.route))) {
        const expectation: Expect = (PROTECTED.includes(areaOf(entry.route)) && expectationOf(entry)) || none();
        for (const [role, person] of Object.entries(m.seeded)) {
          const { res, sent } = await call(person.token, entry.route, expectation, {});
          calls.sweep++;
          const found = leaked(res, [...sent, ...providerNames(entry.route)]);
          if (found.length) problems.push(`${entry.route} | ${role}: LEAK ${JSON.stringify(found)}`);
          if (res.status === 500) problems.push(`${entry.route} | ${role}: crashed`);
          const reachesAnItem = expectation.kind === 'item' || expectation.kind === 'own';
          if (reachesAnItem && ![403, 404].includes(res.status)) problems.push(`${entry.route} | ${role}: expected 403 or 404, got ${short(res)}`);
          if (expectation.kind === 'permission' && expectation.permission !== 'users:read' && res.status !== 403) {
            problems.push(`${entry.route} | ${role}: expected 403, got ${short(res)}`);
          }
        }
      }
      expect(problems).toEqual([]);
    });
  });

  describe('LLM models (#1392)', () => {
    type Name = 'byDefault' | 'shared' | 'private';
    const MAY: Record<Who, Name[]> = {
      admin: ['byDefault', 'shared', 'private'],
      owner: ['byDefault'],
      editor: ['byDefault'],
      user: ['byDefault', 'shared'],
      member: ['byDefault', 'shared'],
      nobody: ['byDefault'],
    };
    const SHARE = () => {
      const { llmModelId, grantId } = m.world;
      return [
        ['get', `/llm/models/${llmModelId}/access`],
        ['put', `/llm/models/${llmModelId}/access`, BODY['PUT /llm/models/:id/access']],
        ['delete', `/llm/models/${llmModelId}/access/${grantId}`],
      ] as [Method, string, unknown?][];
    };
    const everyone = () => [...WHOS.map((who) => [who, m.people[who]] as const), ...Object.entries(m.seeded)];
    const stable = (res: Answer, id: string) => JSON.stringify(comparable(res as never, id)).replace(/"(requestId|path)":"[^"]*",?/g, '');
    const unchanged = async (work: () => Promise<void>) => {
      const before = await m.fingerprint();
      await work();
      expect(await m.fingerprint()).toEqual(before);
    };

    it('lists to each person the models they may use, and nothing of them but what the list shows', async () => {
      const { models } = m.world.llm;
      for (const [who, person] of everyone()) {
        for (const token of [person.token, person.pat]) {
          const res = await m.send(token, 'get', '/llm/models');
          const shown = (MAY[who as Who] ?? ['byDefault']).map((name) => {
            const { id, name: shownName, description, provider } = models[name];
            return { id, name: shownName, description, provider, isDefault: name === 'byDefault', webSearch: false };
          });
          expect({ who, status: res.status, available: res.body?.data.available }).toEqual({ who, status: 200, available: true });
          expect(res.body.data.models).toHaveLength(shown.length);
          expect(res.body.data.models).toEqual(expect.arrayContaining(shown));
          for (const { upstream } of Object.values(models)) expect(res.text).not.toContain(upstream);
        }
      }
    });

    it('names providers, and never a model, to a Contributor and a Viewer in the list of providers', async () => {
      for (const [role, person] of Object.entries(m.seeded)) {
        for (const token of [person.token, person.pat]) {
          const res = await m.send(token, 'get', '/llm/providers');
          expect({ role, status: res.status }).toEqual({ role, status: 200 });
          expect(res.body.data.providers).toHaveLength(3);
          for (const { id, name, description, upstream } of Object.values(m.world.llm.models)) {
            for (const word of [id, name, description, upstream]) expect(res.text).not.toContain(word);
          }
        }
      }
    });

    it('refuses the Share routes and the administration of providers to a Contributor and a Viewer, with a grant too', async () => {
      const administration = routes.filter((r) => areaOf(r.route) === 'llm' && r.route !== 'GET /llm/providers');
      expect(administration.length).toBeGreaterThan(8);
      const { llmModelId } = m.world;
      const grants = await Promise.all(
        Object.values(m.seeded).map(({ id }) => m.app.prisma.accessGrant.create({ data: { llmModelId, subject: 'user', userId: id, level: 'use' } })),
      );
      await unchanged(async () => {
        for (const [role, person] of Object.entries(m.seeded)) {
          for (const token of [person.token, person.pat]) {
            const sent: [Method, string, unknown?][] = [
              ...SHARE(),
              ...administration.map(({ route }): [Method, string, unknown?] => {
                const method = methodOf(route).toLowerCase() as Method;
                const path = route.split(' ')[1].replace(/:\w+/g, () => m.world.llm.models.private.id);
                return [method, path, ['post', 'put', 'patch'].includes(method) ? {} : undefined];
              }),
            ];
            for (const [method, path, body] of sent) {
              const res = await m.send(token, method, path, body);
              expect({ role, method, path, status: res.status }).toEqual({ role, method, path, status: 403 });
              expect(leaked(res, [path])).toEqual([]);
            }
          }
        }
      });
      await m.app.prisma.accessGrant.deleteMany({ where: { id: { in: grants.map((g) => g.id) } } });
    });

    it('refuses a change of who can use a model to a personal access token, the administrator too', async () => {
      await unchanged(async () => {
        for (const who of WHOS) {
          for (const [method, path, body] of SHARE().slice(1)) {
            const res = await m.send(m.people[who].pat, method, path, body);
            expect({ who, method, status: res.status, code: res.body?.code }).toEqual({ who, method, status: 403, code: 'WEB_SESSION_REQUIRED' });
          }
        }
      });
    });

    it('refuses the private model for a question like an unknown one, and stores nothing', async () => {
      const hidden = m.world.llm.models.private.id;
      // Those who may ask on the ontology and not use the model
      for (const who of ['owner', 'editor', 'user', 'member'] as const) {
        const person = m.people[who];
        const chat = await m.send(person.token, 'post', '/data-agent/chats', { name: 'models', ontologyId: m.world.ontologyId });
        expect(chat.status).toBe(201);
        await unchanged(async () => {
          for (const token of [person.token, person.pat]) {
            const answers: string[] = [];
            for (const modelId of [hidden, randomUUID()]) {
              const res = await m.send(token, 'post', `/data-agent/chats/${chat.body.data.id}/messages`, { content: 'q', modelId });
              expect({ who, status: res.status, code: res.body?.code }).toEqual({ who, status: 403, code: 'MODEL_NOT_AVAILABLE' });
              expect(privateLeak(res, [modelId])).toEqual([]);
              answers.push(stable(res, modelId));
            }
            expect(answers[0]).toBe(answers[1]);
          }
        });
      }
    });

    it('refuses the private model as a person\'s default like an unknown one', async () => {
      const hidden = m.world.llm.models.private.id;
      // The first read of one's settings makes the row
      for (const [, person] of everyone()) expect((await m.send(person.token, 'get', '/user-settings')).status).toBe(200);
      await unchanged(async () => {
        for (const [who, person] of everyone().filter(([who]) => who !== 'admin')) {
          for (const method of ['patch', 'put'] as const) {
            const answers: string[] = [];
            for (const defaultModelId of [hidden, randomUUID()]) {
              const body = method === 'put' ? { theme: 'system', profile: { useProviderImage: true }, defaultModelId } : { defaultModelId };
              const res = await m.send(person.token, method, '/user-settings', body);
              expect({ who, status: res.status, code: res.body?.code }).toEqual({ who, status: 400, code: 'MODEL_NOT_AVAILABLE' });
              expect(privateLeak(res, [defaultModelId])).toEqual([]);
              answers.push(stable(res, defaultModelId));
            }
            expect(answers[0]).toBe(answers[1]);
          }
        }
      });
    });

    it('refuses the private model in ask_question like an unknown one, and creates no chat', async () => {
      const { id, name, provider } = m.world.llm.models.private;
      const { ontologyId } = m.world;
      for (const who of ['owner', 'editor', 'user', 'member'] as const) {
        const client = await m.mcp(m.people[who]);
        const chats = await m.app.prisma.dataChat.count();
        const answers: string[] = [];
        for (const model of [id, name, `${name} (${provider.name})`, randomUUID(), 'no such model']) {
          const answer = await client.tool('ask_question', { ontologyId, question: 'What is it?', model });
          calls.mcp++;
          const text = JSON.stringify(answer);
          expect(text).toContain('model_not_available');
          // Nothing of it is named back, the words sent left out
          expect(text.split(model).join('-')).not.toContain(PRIVATE);
          answers.push(text);
        }
        expect(new Set(answers).size).toBe(1);
        expect(await m.app.prisma.dataChat.count()).toBe(chats);
      }
    });
  });

  // Last: these change and delete
  describe('writes with access are let in', () => {
    it.each(PROTECTED)('%s', async (area) => {
      const problems: string[] = [];
      for (const entry of protectedRoutes().filter((r) => areaOf(r.route) === area && !isRead(r.route) && expectationOf(r))) {
        const expectation = expectationOf(entry);
        if (expectation.kind !== 'item' && expectation.kind !== 'own') continue;
        for (const who of ALL.filter((w) => entitled(w, expectation))) {
          // Fresh ones without a marker, shared the same way
          const items: Items = await m.scratch();
          const mine: Own = await m.scratchOwn(items);
          problems.push(...(await judge(who, 'session', entry, { ...items, ...mine })));
        }
      }
      expect(problems).toEqual([]);
    });
  });
});
