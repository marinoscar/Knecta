/**
 * ACC.12 (#1386): the world of the leak test. One item of each kind, private to
 * its owner, with a marker in every name and text behind it; people who differ
 * only in their access to it; and what it takes to see a leak: every byte of an
 * answer (archives unpacked), and a fingerprint of every table.
 */
import { randomUUID } from 'crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { ACCESS_KEY, type AccessDeclaration } from '../../src/access/access.guard';
import { normalizeAppUrl, mcpResourceUri } from '../../src/oauth/oauth.constants';
import { PACKAGE_STEPS } from '../../src/ontologies/package/ontology-package-import.job';
import { authoringDocument } from '../../src/semantic-models/elements/__tests__/authoring-fixtures';
import { bootOntologyAccess, type OntologyAccessApp, type Person as BasePerson } from './access-ontologies.helper';
import { memoryStorage } from './access-connections.helper';
import { openTrap, type Trap } from './access-semantic-models.helper';
import { startModelServer } from './model-server.stub';
import { initializeRpc, mcpPost, toolCallRpc, toolsListRpc } from './mcp-rpc.helper';

/** In the name or text of everything behind the protected items, and nowhere else. */
export const MARK = 'zqx';
const mark = (what: string) => `${MARK}${what}`;
/** In the name and texts of the model that is shared with nobody, and of its provider. */
export const PRIVATE = `${MARK}secret`;

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface Person extends BasePerson {
  pat: string;
}

/** `member` holds `use` through a group, the others a grant of their own. */
export const WHOS = ['admin', 'owner', 'editor', 'user', 'member', 'nobody'] as const;
export type Who = (typeof WHOS)[number];

export interface Registered {
  /** `METHOD /path`, without the `/api` prefix. */
  route: string;
  access?: AccessDeclaration;
}

export interface Answer {
  status: number;
  /** The parsed JSON body; undefined otherwise. */
  body: any;
  /** Headers and body as text, the entries of an archive unpacked. */
  text: string;
}

export interface Own {
  draftId: string;
  chatId: string;
  messageId: string;
  preferenceId: string;
  importId: string;
  importRunId: string;
  newModelJobId: string;
  newDocumentJobId: string;
  packageImportId: string;
}

export interface World extends Own {
  connectionId: string;
  modelId: string;
  ontologyId: string;
  /** Every path parameter of a route that names something behind the items. */
  params: Record<string, string>;
  runId: string;
  /** Ids of rows behind the protected items: none may reach a person without access. */
  secrets: string[];
  llm: LlmWorld;
  /** The model that is shared as the items are, and its grant to the `use` person. */
  llmModelId: string;
  grantId: string;
}

/** The registered models: the default, one shared with the `use` person and the group, one shared with nobody. */
export interface LlmWorld {
  models: Record<'byDefault' | 'shared' | 'private', { id: string; name: string; description: string; upstream: string; provider: { id: string; name: string } }>;
}

export interface Items {
  connectionId: string;
  modelId: string;
  ontologyId: string;
  runId: string;
  /** A shared model and its grant to the `use` person (`scratch` only). */
  llmModelId?: string;
  grantId?: string;
}

export interface MatrixApp {
  app: OntologyAccessApp;
  trap: Trap;
  people: Record<Who, Person>;
  /** People with the roles of the seed and nothing shared. */
  seeded: { contributor: Person; viewer: Person };
  world: World;
  routes(): Registered[];
  /** Fresh items without a marker, shared as the protected ones: what a permitted write may change. */
  scratch(): Promise<Items>;
  /** Fresh things of the owner's own, without a marker. */
  scratchOwn(of: Items): Promise<Own>;
  send(token: string | undefined, method: Method, path: string, body?: unknown): Promise<Answer>;
  /** One line per table with its row count and a digest of its rows. */
  fingerprint(): Promise<string[]>;
  mcp(who: Person): Promise<McpClient>;
  close(): Promise<void>;
}

export interface McpClient {
  rpc(method: string, params: object): Promise<any>;
  tools(): Promise<any[]>;
  tool(name: string, args?: Record<string, unknown>): Promise<any>;
}

/** Counters and credentials that move with any request, also a refused one. */
const NOT_ITEM_DATA = ['_prisma_migrations', 'rate_limit_windows', 'personal_access_tokens', 'unknown_login_attempts', 'client_assertion_proofs', 'mcp_sessions'];

const SCOPES = 'ontologies:read data_agent:read data_agent:write';

/** Every handler of the running application, with what it declares. */
function registered(app: OntologyAccessApp): Registered[] {
  const found = new Map<string, Registered>();
  for (const nestModule of app.real.app.get(ModulesContainer).values()) {
    for (const { metatype } of nestModule.controllers.values()) {
      if (!metatype) continue;
      const names = new Set<string>();
      for (let proto = (metatype as { prototype: object }).prototype; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        Object.getOwnPropertyNames(proto).forEach((name) => names.add(name));
      }
      for (const name of names) {
        const handler = (metatype as any).prototype[name];
        if (name === 'constructor' || typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
        const verb = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
        const access = Reflect.getMetadata(ACCESS_KEY, handler) ?? Reflect.getMetadata(ACCESS_KEY, metatype);
        for (const prefix of [Reflect.getMetadata(PATH_METADATA, metatype) ?? ''].flat() as string[]) {
          for (const path of [Reflect.getMetadata(PATH_METADATA, handler) ?? ''].flat() as string[]) {
            const route = `${verb} /${[prefix, path].map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
            found.set(route, { route, access });
          }
        }
      }
    }
  }
  return [...found.values()].sort((a, b) => a.route.localeCompare(b.route));
}

/** The content of a zip archive (a workbook), so that a marker inside one is seen. */
async function unpacked(raw: Buffer): Promise<string> {
  if (raw.subarray(0, 4).toString('latin1') !== 'PK\u0003\u0004') return raw.toString('utf8');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const zip = await require('jszip').loadAsync(raw);
  const entries = await Promise.all(Object.values(zip.files as Record<string, any>).map((file) => file.async('string')));
  return entries.join('\n');
}

export async function bootMatrix(database: string): Promise<MatrixApp> {
  const app = await bootOntologyAccess(database);
  const trap = await openTrap();
  const { prisma, api } = app;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { STORAGE_PROVIDER } = require('../../src/storage/providers/storage-provider.interface');
  const { encrypt, getEncryptionKey } = require('../../src/common/utils/encryption.util');
  /* eslint-enable @typescript-eslint/no-var-requires */
  // No object storage is reached: an import that is read finds an empty one
  const storage = memoryStorage();
  const stored = storage.download;
  // As a real store: a file that is not there is an error, not an empty stream
  storage.download = async (key: string) => (storage.objects.has(key) ? stored(key) : Promise.reject(new Error('NoSuchKey')));
  Object.assign(app.real.module.get(STORAGE_PROVIDER, { strict: false }), storage);

  const send = async (token: string | undefined, method: Method, path: string, body?: unknown): Promise<Answer> => {
    let req = request(app.real.app.getHttpServer())
      [method](`/api${path}`)
      .set('X-Forwarded-For', api.nextAddress())
      .timeout(20_000)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });
    if (token) req = req.set('Authorization', `Bearer ${token}`);
    const res = await (body === undefined ? req : req.send(body as object));
    const raw = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.text ?? '');
    const text = await unpacked(raw);
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed, text: `${JSON.stringify(res.headers)}\n${text}` };
  };

  const must = async (who: Person, method: Method, path: string, body?: unknown) => {
    const res = await send(who.token, method, path, body);
    if (res.status >= 300) throw new Error(`setup: ${method} ${path} answered ${res.status} ${res.text}`);
    return res.body?.data;
  };

  const person = async (name: string, role?: string): Promise<Person> => {
    const base = await app.person(name, role);
    const res = await send(base.token, 'post', '/pat', { name: 'script', durationValue: 1, durationUnit: 'days' });
    if (res.status !== 201) throw new Error(`setup: no token for ${name}: ${res.text}`);
    return { ...base, pat: res.body.data.token };
  };

  const people: Record<Who, Person> = {
    admin: await person('Ada Admin', 'admin'),
    owner: await person('Olga Owner'),
    editor: await person('Elena Edita'),
    user: await person('Ulises Uso'),
    member: await person('Marta Miembro'),
    nobody: await person('Nora Nadie'),
  };
  const seeded = { contributor: await person('Carlos Sin Nada', 'contributor'), viewer: await person('Vera Sin Nada', 'viewer') };
  const { id: groupId } = await prisma.userGroup.create({ data: { name: 'Finanzas', members: { create: [{ userId: people.member.id }] } } });
  const ownerId = people.owner.id;

  /** `edit` to the editor, `use` to the user and to the group; a connection has no `edit`. */
  const grants = (editorLevel: 'use' | 'edit') => ({
    create: [
      { subject: 'user' as const, level: editorLevel, userId: people.editor.id },
      { subject: 'user' as const, level: 'use' as const, userId: people.user.id },
      { subject: 'group' as const, level: 'use' as const, groupId },
    ],
  });

  async function items(named: (what: string) => string, document: unknown): Promise<Items> {
    const connection = await prisma.dataConnection.create({
      data: {
        name: named('connection'),
        description: named('connectiondescription'),
        dbType: 'postgresql',
        host: '127.0.0.1',
        port: trap.port,
        databaseName: 'db',
        username: named('login'),
        encryptedCredential: encrypt('clave', getEncryptionKey()),
        useSsl: false,
        lastTestResult: true,
        ownerUserId: ownerId,
        createdByUserId: ownerId,
        grants: grants('use'),
      },
    });
    const model = await prisma.semanticModel.create({
      data: {
        name: named('model'),
        description: named('modeldescription'),
        status: 'ready',
        model: document as object,
        connectionId: connection.id,
        databaseName: 'db',
        generationContext: named('generationcontext'),
        ownerUserId: ownerId,
        createdByUserId: ownerId,
        sources: { create: { key: 'shop', connectionId: connection.id, databaseName: 'db', position: 0 } },
        grants: grants('edit'),
      },
    });
    const ontology = await prisma.ontology.create({
      data: {
        name: named('ontology'),
        description: named('ontologydescription'),
        status: 'ready',
        semanticModelId: model.id,
        ownerUserId: ownerId,
        createdByUserId: ownerId,
        grants: grants('edit'),
      },
    });
    const run = await prisma.semanticModelRun.create({
      data: {
        semanticModelId: model.id,
        connectionId: connection.id,
        databaseName: 'db',
        status: 'failed',
        name: named('run'),
        instructions: named('instructions'),
        errorMessage: named('runerror'),
        createdByUserId: ownerId,
      },
    });
    return { connectionId: connection.id, modelId: model.id, ontologyId: ontology.id, runId: run.id };
  }

  const excelJob = async (named: (what: string) => string, subject: { semanticModelId?: string; ontologyId?: string; newModelName?: string }, format: 'xlsx' | 'document' = 'xlsx') =>
    (
      await prisma.excelJob.create({
        data: {
          // A job of a new model is a check that an import may name
          kind: subject.newModelName ? 'check' : 'export',
          status: 'completed',
          format,
          userId: ownerId,
          steps: [],
          finishedAt: new Date(),
          ...subject,
          // How the jobs of a model that does not exist yet are found
          counts: subject.newModelName ? { newModel: true } : {},
          content: { create: { fileName: `${named('workbook')}.${format === 'xlsx' ? 'xlsx' : 'yaml'}`, file: Buffer.from(named('workbookcells')) } },
        },
      })
    ).id;

  /** What is its person's only: a draft, a chat, a preference, a data import, a job of a new model and a package import. */
  async function owned(named: (what: string) => string, connectionId: string, ontologyId?: string): Promise<Own> {
    const draft = await prisma.semanticModelDraft.create({
      data: {
        ownerId,
        name: named('draft'),
        description: named('draftdescription'),
        connectionIds: [connectionId],
        contextParts: { create: { position: 0, kind: 'file', title: named('draftfile'), fileName: `${named('draftfile')}.md`, text: named('drafttext'), readStatus: 'read' } },
      },
    });
    const imported = await prisma.dataImport.create({
      data: {
        name: named('import'),
        sourceFileName: `${named('importfile')}.csv`,
        sourceFileType: 'csv',
        sourceFileSizeBytes: 1,
        sourceStoragePath: `data-imports/${named('path')}.csv`,
        status: 'ready',
        parseResult: { type: 'csv', columns: [{ name: named('column'), type: 'VARCHAR' }], sampleRows: [] },
        createdByUserId: ownerId,
      },
    });
    const importRun = await prisma.dataImportRun.create({ data: { importId: imported.id, status: 'completed', createdByUserId: ownerId } });
    const newModelJobId = await excelJob(named, { newModelName: named('newmodel') });
    const newDocumentJobId = await excelJob(named, { newModelName: named('newdocument') }, 'document');
    const packageImport = await prisma.ontologyPackageImport.create({
      data: {
        userId: ownerId,
        status: 'completed',
        fileName: `${named('package')}.knecta.zip`,
        ontologyName: named('packageontology'),
        steps: PACKAGE_STEPS.read.initial() as never,
        finishedAt: new Date(),
      },
    });
    const own = { draftId: draft.id, importId: imported.id, importRunId: importRun.id, newModelJobId, newDocumentJobId, packageImportId: packageImport.id };
    if (!ontologyId) return { ...own, chatId: '', messageId: '', preferenceId: '' };
    const chat = await prisma.dataChat.create({ data: { name: named('chat'), ontologyId, ownerId } });
    const message = await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: named('answer'), metadata: {} } });
    const preference = await prisma.dataAgentPreference.create({ data: { userId: ownerId, ontologyId, key: named('preferencekey'), value: named('preferencevalue') } });
    return { ...own, chatId: chat.id, messageId: message.id, preferenceId: preference.id };
  }

  // The models answer on a stub that refuses every call: what runs one ends with an error, at once
  const modelServer = await startModelServer(() => ({ status: 401, body: { error: { message: 'refused' } } }));
  const encryptedConfig = encrypt(JSON.stringify({ baseUrl: modelServer.baseUrl, structuredOutput: 'tool' }), getEncryptionKey());
  const provider = (name: string, isDefault = false) =>
    prisma.llmProvider.create({ data: { type: 'openai_compatible', name, isDefault, encryptedConfig }, select: { id: true, name: true } });

  /** A model, shared with the `use` person and the group unless `grants` is false. */
  async function llmModel(on: { id: string; name: string }, texts: { name: string; description: string; upstream: string }, { grants = true, isDefault = false } = {}) {
    const { id, grants: made } = await prisma.llmModel.create({
      data: {
        providerId: on.id,
        model: texts.upstream,
        name: texts.name,
        description: texts.description,
        enabled: true,
        isDefault,
        ...(grants ? { grants: { create: [{ subject: 'user', level: 'use', userId: people.user.id }, { subject: 'group', level: 'use', groupId }] } } : {}),
      },
      select: { id: true, grants: { select: { id: true, userId: true } } },
    });
    return { model: { id, ...texts, provider: on }, grantId: made.find((g) => g.userId)?.id ?? '' };
  }

  async function seedModels() {
    const common = await provider('Common server', true);
    const byDefault = await llmModel(common, { name: 'Everyday model', description: 'For everyone', upstream: 'upstream-everyday' }, { grants: false, isDefault: true });
    const texts = (of: string) => ({ name: `${of}model`, description: `${of}description`, upstream: `${of}upstream` });
    const shared = await llmModel(await provider(mark('sharedprovider')), texts(mark('shared')));
    const hidden = await llmModel(await provider(`${PRIVATE}provider`), texts(PRIVATE), { grants: false });
    return { common, grantId: shared.grantId, models: { byDefault: byDefault.model, shared: shared.model, private: hidden.model } };
  }
  const llm = await seedModels();

  async function seedWorld(): Promise<World> {
    const document = JSON.parse(
      JSON.stringify(authoringDocument())
        .replace(/avg_order/g, mark('average'))
        .replace(/customers|orders|notes/g, (name) => mark(name)),
    );
    document.semantic_model[0].description = mark('documentdescription');
    const { connectionId, modelId, ontologyId, runId } = await items(mark, document);
    const owner = people.owner;

    const part = await prisma.semanticModelContextPart.create({
      data: {
        semanticModelId: modelId,
        position: 0,
        kind: 'file',
        title: mark('contexttitle'),
        fileName: `${mark('contextfile')}.md`,
        mime: 'text/markdown',
        text: `# ${mark('heading')}\n\n${mark('contexttext')}`,
        readStatus: 'read',
        addedById: ownerId,
      },
    });
    const model = `/semantic-models/${modelId}`;
    // Elements, sections and the first history versions are made on first read
    await must(owner, 'get', `${model}/context`);
    const elements = await must(owner, 'get', `${model}/elements`);
    await must(owner, 'get', `${model}/history`);
    const element = elements.items[0];
    const section = await prisma.semanticModelContextSection.findFirst({ where: { partId: part.id } });
    await must(owner, 'put', `${model}/history/1/pin`, { name: mark('modelpin') });

    const modelJobId = await excelJob(mark, { semanticModelId: modelId });
    const modelDocumentJobId = await excelJob(mark, { semanticModelId: modelId }, 'document');
    const synonymJob = await prisma.semanticModelSuggestionJob.create({
      data: {
        semanticModelId: modelId,
        userId: ownerId,
        status: 'completed',
        steps: [],
        finishedAt: new Date(),
        result: { items: [{ name: mark('synonymfield'), synonyms: [mark('synonym')] }], skipped: [], fieldCount: 1 },
      },
    });

    // Concepts, a domain and verified queries of the ontology
    const ontology = `/ontologies/${ontologyId}`;
    const concept = mark('Supplier');
    await must(owner, 'post', `${ontology}/business/concepts`, { name: concept, type: 'EntityType', description: mark('conceptdescription') });
    await prisma.ontologyConcept.updateMany({ where: { ontologyId }, data: { domain: mark('domain'), displayName: mark('displayname'), synonyms: [mark('synonym')] } });
    await must(owner, 'get', `${ontology}/business/history`);
    const query = await prisma.dataAgentVerifiedQuery.create({
      data: { ontologyId, question: mark('verifiedquestion'), sql: `SELECT '${mark('sql')}'`, notes: mark('verifiednotes'), createdByUserId: ownerId },
    });
    const doctorRun = await prisma.ontologyDoctorRun.create({
      data: { ontologyId, tier: 'quick', trigger: 'manual', status: 'completed', verdict: 'needs_attention', startedByUserId: ownerId, startedAt: new Date(), finishedAt: new Date() },
    });
    const finding = await prisma.ontologyDoctorFinding.create({
      data: {
        runId: doctorRun.id,
        ontologyId,
        fingerprint: 'a'.repeat(64),
        code: 'MISSING_TABLE',
        severity: 'breaking',
        layer: 'warehouse',
        subject: { kind: 'dataset', dataset: mark('orders'), name: mark('orders') },
        concepts: [concept],
        affects: { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] },
        evidence: {},
        treatment: { kind: 'none' },
        firstSeenAt: new Date(),
      },
    });
    const rebuild = await prisma.dataAgentUsageRebuild.create({ data: { ontologyId, startedById: ownerId, status: 'completed', steps: [], finishedAt: new Date() } });
    const ontologyJobId = await excelJob(mark, { ontologyId });

    // A chat of the owner, with an answered question
    const chat = await prisma.dataChat.create({ data: { name: mark('chat'), ontologyId, ownerId } });
    await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'user', content: mark('question') } });
    const message = await prisma.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: mark('answer'), metadata: {} } });
    const feedback = await prisma.dataAgentAnswerFeedback.create({
      data: { messageId: message.id, chatId: chat.id, ontologyId, userId: ownerId, rating: 'down', comment: mark('comment'), reviewRequested: true, reviewStatus: 'open' },
    });
    await prisma.dataAgentAnswerReview.create({
      data: { messageId: message.id, chatId: chat.id, ontologyId, rootCause: 'wrong_dataset', note: mark('reviewnote'), createdById: ownerId },
    });
    const preference = await prisma.dataAgentPreference.create({ data: { userId: ownerId, ontologyId, key: mark('preferencekey'), value: mark('preferencevalue') } });

    const mine = await owned(mark, connectionId);
    const params: Record<string, string> = {
      runId,
      version: '1',
      elementId: element.id,
      fileId: part.id,
      sectionId: section?.id ?? part.id,
      name: concept,
      queryId: query.id,
      feedbackId: feedback.id,
      findingId: finding.id,
      messageId: message.id,
      chatId: chat.id,
      grantId: randomUUID(),
      lineageId: randomUUID(),
      patternKey: 'a'.repeat(64),
      fingerprint: 'a'.repeat(64),
      database: 'db',
      schema: 'public',
      table: mark('orders'),
      shareToken: 'b'.repeat(64),
    };
    return {
      connectionId,
      modelId,
      ontologyId,
      params,
      llm: { models: llm.models },
      llmModelId: llm.models.shared.id,
      grantId: llm.grantId,
      // The draft, import and job of a new model are the owner's; the chat below is the one with the answer
      ...mine,
      chatId: chat.id,
      messageId: message.id,
      preferenceId: preference.id,
      runId,
      secrets: [
        llm.models.shared.id,
        llm.models.private.id,
        connectionId,
        modelId,
        ontologyId,
        runId,
        element.id,
        part.id,
        query.id,
        feedback.id,
        finding.id,
        doctorRun.id,
        rebuild.id,
        chat.id,
        message.id,
        preference.id,
        mine.draftId,
        mine.importId,
        mine.importRunId,
        mine.newModelJobId,
        mine.newDocumentJobId,
        mine.packageImportId,
        modelJobId,
        modelDocumentJobId,
        ontologyJobId,
        synonymJob.id,
        ...(section ? [section.id] : []),
      ],
    };
  }

  const world = await seedWorld();
  // Ids the routes of one area only take: the same parameter name stands for another row
  const lineage = async (where: object) => (await prisma.changeItem.findFirst({ where: { version: where } }))?.lineageId;
  Object.assign(world.params, {
    modelLineageId: (await lineage({ semanticModelId: world.modelId })) ?? randomUUID(),
    ontologyLineageId: (await lineage({ ontologyId: world.ontologyId })) ?? randomUUID(),
  });
  const jobOf = async (where: object) => (await prisma.excelJob.findFirstOrThrow({ where })).id;
  Object.assign(world.params, {
    modelJobId: await jobOf({ semanticModelId: world.modelId, format: 'xlsx' }),
    modelDocumentJobId: await jobOf({ semanticModelId: world.modelId, format: 'document' }),
    ontologyJobId: await jobOf({ ontologyId: world.ontologyId }),
    synonymJobId: (await prisma.semanticModelSuggestionJob.findFirstOrThrow({ where: { semanticModelId: world.modelId } })).id,
    rebuildJobId: (await prisma.dataAgentUsageRebuild.findFirstOrThrow({ where: { ontologyId: world.ontologyId } })).id,
    doctorRunId: (await prisma.ontologyDoctorRun.findFirstOrThrow({ where: { ontologyId: world.ontologyId } })).id,
  });

  const tables = (
    await prisma.$queryRawUnsafe<{ name: string }[]>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)
  )
    .map(({ name }) => name)
    .filter((name) => !NOT_ITEM_DATA.includes(name));
  const fingerprintSql = tables
    .map((t) => `SELECT '${t}' || ' ' || count(*) || ' ' || md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS line FROM "${t}" x`)
    .join(' UNION ALL ') + ' ORDER BY 1';

  async function mcp(who: Person): Promise<McpClient> {
    const clientId = `client-${randomUUID()}`;
    const client = await prisma.oAuthClient.create({
      data: { clientId, name: 'Claude', redirectUris: ['http://localhost/callback'], type: 'public', source: 'admin' },
    });
    const grant = await prisma.oAuthGrant.create({ data: { userId: who.id, oauthClientId: client.id, scopes: SCOPES.split(' ') } });
    const issuer = normalizeAppUrl(process.env.APP_URL);
    const token = app.real.module
      .get(JwtService, { strict: false })
      .sign({ sub: who.id, token_use: 'mcp', gid: grant.id, client_id: clientId, scope: SCOPES }, { audience: mcpResourceUri(issuer), issuer, expiresIn: 600 });
    const server = app.real.app.getHttpServer();
    const first = await mcpPost(server, token, initializeRpc());
    if (first.status !== 200) throw new Error(`setup: MCP answered ${first.status}`);
    const session = first.headers['mcp-session-id'];
    let id = 10;
    const message = async (body: object) => (await mcpPost(server, token, body as never, session)).message;
    return {
      rpc: (method, params) => message({ jsonrpc: '2.0', id: ++id, method, params }),
      tools: async () => (await message(toolsListRpc(++id))).result.tools,
      tool: async (name, args = {}) => (await message(toolCallRpc(name, args, ++id))).result,
    };
  }

  return {
    app,
    trap,
    people,
    seeded,
    world,
    send,
    mcp,
    routes: () => registered(app),
    scratch: async () => {
      const id = randomUUID();
      const made = await items((what) => `scratch-${what}-${id}`, authoringDocument());
      const { model, grantId } = await llmModel(llm.common, { name: `scratch-${id}`, description: '', upstream: `scratch-${id}` });
      return { ...made, llmModelId: model.id, grantId };
    },
    scratchOwn: (of) => {
      const id = randomUUID();
      return owned((what) => `scratch-${what}-${id}`, of.connectionId, of.ontologyId);
    },
    fingerprint: async () => (await prisma.$queryRawUnsafe<{ line: string }[]>(fingerprintSql)).map(({ line }) => line),
    close: async () => {
      await app.real.close();
      await trap.close();
      await modelServer.close();
    },
  };
}
