import { METHOD_METADATA } from '@nestjs/common/constants';
import type { OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';

interface ApiTagEntry {
  group: string;
  name: string;
  description: string;
}

const tag = (group: string, name: string, description: string): ApiTagEntry => ({ group, name, description });

/**
 * The groups and tags of the API reference, in reading order. A tag is one
 * thing a person wants to do; its name is unique across groups. Add a tag
 * here and nowhere else: test/openapi/openapi-tags.spec.ts compares.
 */
const TABLE = {
  SIGN_IN: tag('Access', 'Sign-in and sessions', 'Sign in, refresh the access token, sign out and read who is signed in.'),
  PERSONAL_ACCESS_TOKENS: tag('Access', 'Personal access tokens', 'Create, list, revoke and delete your own tokens for calling this API.'),
  DEVICE_SIGN_IN: tag('Access', 'Device sign-in', 'Sign in a CLI or a device without a browser (RFC 8628), and manage signed-in devices.'),

  CONNECTIONS: tag('Data sources', 'Connections', 'Database and data lake connections, and tests of their settings.'),
  SCHEMA_DISCOVERY: tag('Data sources', 'Schema discovery', 'Databases, schemas, tables and columns of one connection, read live.'),
  CATALOG: tag('Data sources', 'Catalog', 'Browse and search the tables of all connections. Never returns a data value.'),
  DATA_IMPORTS: tag(
    'Data sources',
    'Data imports',
    'Import CSV and Excel files. An import run is executed by `POST /api/data-imports/runs/{runId}/stream`, which answers with ' +
      'Server-Sent Events and is not listed here: see `docs/API.md`, "Data Imports".',
  ),
  FILES: tag('Data sources', 'Files', 'Upload, download and describe stored files.'),

  SEMANTIC_MODELS: tag('Semantic models', 'Models', 'List, read, change and delete semantic models, and compare one with the live catalog.'),
  MODEL_DOCUMENTS: tag('Semantic models', 'Import and export', 'Read, import, export and validate a semantic model as an Ossie document.'),
  MODEL_DOCUMENT_JOBS: tag('Semantic models', 'Files in the background', 'Check and import a YAML or JSON document as a background job (#1536).'),
  MODEL_RUNS: tag(
    'Semantic models',
    'Generation runs',
    'Generate a semantic model from tables, or part of one again. A run starts with the request that creates it. It can be followed with ' +
      '`POST /api/semantic-models/runs/{runId}/stream`, which answers with Server-Sent Events and is not listed here: see ' +
      '`docs/API.md`, "Semantic Models".',
  ),
  MODEL_CONTEXT: tag('Semantic models', 'Generation context', 'The text and files every AI step on a semantic model reads.'),
  MODEL_DRAFTS: tag('Semantic models', 'Drafts of new models', 'What you prepare before a semantic model is generated: its name, context, connections and tables. Only you see a draft.'),
  MODEL_ELEMENTS: tag('Semantic models', 'Elements', 'Review, add, change and check datasets, fields, relationships and metrics.'),
  DATASET_QUERIES: tag('Semantic models', 'Dataset queries', 'Draft and test a query, and add a dataset whose source is one.'),
  MODEL_SUGGESTIONS: tag('Semantic models', 'AI suggestions and drafts', 'Synonyms, descriptions and drafts of elements written by AI. None is saved.'),
  MODEL_DOMAINS: tag('Semantic models', 'Domains', 'The business domains of a semantic model and the domain of each dataset.'),
  CHANGE_HISTORY: tag('Semantic models', 'Change history', 'Who changed a semantic model, when, and what each version changed.'),

  ONTOLOGIES: tag('Ontologies', 'Ontologies', 'Create, build, switch on or off and delete ontologies, and refresh their value index.'),
  ONTOLOGY_GRAPH: tag('Ontologies', 'Graph', 'The data graph of an ontology, whole or in parts, and its RDF export.'),
  BUSINESS_CONCEPTS: tag('Ontologies', 'Business concepts', 'Business concepts with their relationships, mappings and hierarchy, and views and search over them.'),
  BUSINESS_DOMAINS: tag('Ontologies', 'Business domains', 'The domains business concepts are grouped in. Suggested domains are not saved.'),
  BUSINESS_DOCUMENTS: tag(
    'Ontologies',
    'Business import and export',
    'Validate, import and export the business ontology as an Ossie document, or seed it from the semantic model.',
  ),
  ONTOLOGY_PACKAGE: tag('Ontologies', 'Package', 'Export an ontology with its data links and its semantic model as one file, and import such a file.'),
  BUSINESS_HISTORY: tag('Ontologies', 'Business change history', 'Who changed the business concepts of an ontology, when, and what each version changed.'),
  DATA_GAPS: tag('Ontologies', 'Data gaps', 'What the business model has and the data does not, with how often questions needed it.'),
  VERIFIED_QUERIES: tag('Ontologies', 'Verified queries', 'Approved pairs of question and SQL that guide the Data Agent.'),
  ONTOLOGY_DOCTOR: tag('Ontologies', 'Ontology Doctor', 'Check-ups of an ontology, their findings and their schedule.'),

  CHATS: tag(
    'Data Agent',
    'Chats',
    'Ask questions in chats. A sent message is answered by `POST /api/data-agent/chats/{chatId}/messages/{messageId}/stream`, ' +
      'which answers with Server-Sent Events and is not listed here: see `docs/API.md`, "Data Agent".',
  ),
  CHAT_SHARING: tag('Data Agent', 'Sharing', 'Public links to a chat.'),
  AGENT_PREFERENCES: tag('Data Agent', 'Preferences', 'What the Data Agent remembers about how you like your answers.'),
  ANSWER_FEEDBACK: tag('Data Agent', 'Feedback and reviews', 'Ratings of answers, the review queue and the review of an answer.'),
  ANSWERS: tag('Data Agent', 'Answers', 'What people asked on an ontology, how it was answered and rated, and which answers are verified.'),
  DIAGNOSTICS: tag('Data Agent', 'Diagnostics', 'What a run used and what happened in it, for your own answers or, for administrators, for every answer.'),

  BENCHMARKS: tag('Benchmarks', 'Benchmarks', 'Estimate, start, follow, compare and export benchmarks.'),
  BENCHMARK_SUITES: tag('Benchmarks', 'Suites', 'Install, inspect and restore the suites benchmarks run on.'),
  BENCHMARK_CHECKS: tag('Benchmarks', 'Component checks', 'Check the parts of the Data Agent on a suite without calling a chat model.'),
  BENCHMARK_PACKS: tag('Benchmarks', 'Public packs', 'Optional public suites, downloaded from their publisher.'),

  OAUTH: tag(
    'AI clients',
    'OAuth',
    'The authorization server AI clients use to connect over MCP. The MCP endpoint itself (`/api/data-agent/mcp`) speaks JSON-RPC, ' +
      'takes only its own access tokens and is not listed here: see `docs/specs/MCP.md`.',
  ),
  CONNECTED_APPS: tag('AI clients', 'Connected apps', 'The AI apps you connected, and what a new one needs to connect.'),
  OAUTH_CLIENTS: tag('AI clients', 'OAuth clients', 'Registered AI apps, for administrators.'),
  OAUTH_DISCOVERY: tag('AI clients', 'OAuth discovery', 'Metadata that AI clients read to find the authorization server.'),

  USERS: tag('Administration', 'Users', 'Add, invite and manage users, their roles, passwords and sessions.'),
  GROUPS: tag('Administration', 'Groups', 'Groups of people to share with, and the search for people and groups an item can be shared with.'),
  ACCESS_REVIEW: tag('Administration', 'Access review', 'Who can reach which connection, semantic model, ontology and LLM model, for administrators.'),
  ALLOWLIST: tag('Administration', 'Allowlist', 'Email addresses that may sign in.'),
  LLM_PROVIDERS: tag('Administration', 'LLM providers', 'The AI providers Knecta can use, and tests of their settings.'),
  AI_USAGE: tag('Administration', 'AI usage', 'The AI tokens people used and their daily caps: your own, or for administrators those of any user.'),
  SYSTEM_SETTINGS: tag('Administration', 'System settings', 'Settings of the whole application.'),
  SIGN_IN_METHODS: tag('Administration', 'Sign-in methods', 'Which sign-in methods are on, and the switch for email and password.'),
  SAMPLE_DATA: tag('Administration', 'Sample data', 'Adventure Works, installed to try Knecta, and removed again.'),
  ABOUT: tag('Administration', 'About', 'The deployed version.'),

  HOME: tag('Account and platform', 'Home', 'Everything the home page shows, in one call.'),
  JOBS: tag('Account and platform', 'Work in progress', 'Your own background work: what runs, and what ended in the last 24 hours.'),
  USER_SETTINGS: tag('Account and platform', 'User settings', 'Your own settings.'),
  HEALTH: tag('Account and platform', 'Health', 'Liveness and readiness, for monitoring.'),
};

export type ApiTagKey = keyof typeof TABLE;
export const API_TAGS: Readonly<Record<ApiTagKey, ApiTagEntry>> = TABLE;

/**
 * The one tag of an operation. On a class it is the tag of every route that
 * has none of its own (`@ApiTags` adds the two up instead).
 */
export function ApiTag(key: ApiTagKey): MethodDecorator & ClassDecorator {
  const tags = [API_TAGS[key].name];
  return (target: any, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    if (descriptor) {
      Reflect.defineMetadata(DECORATORS.API_TAGS, tags, descriptor.value as object);
      return;
    }
    for (const name of Object.getOwnPropertyNames(target.prototype)) {
      const route = Object.getOwnPropertyDescriptor(target.prototype, name)?.value;
      if (typeof route !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, route)) continue;
      if (!Reflect.hasMetadata(DECORATORS.API_TAGS, route)) Reflect.defineMetadata(DECORATORS.API_TAGS, tags, route);
    }
  };
}

/** The `tags` of the document, with descriptions, in the order of the table. */
export const documentTags = (): NonNullable<OpenAPIObject['tags']> =>
  Object.values(API_TAGS).map(({ name, description }) => ({ name, description }));

/** The `x-tagGroups` of the document. */
export function documentTagGroups(): { name: string; tags: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const { group, name } of Object.values(API_TAGS)) groups.set(group, [...(groups.get(group) ?? []), name]);
  return [...groups].map(([name, tags]) => ({ name, tags }));
}
