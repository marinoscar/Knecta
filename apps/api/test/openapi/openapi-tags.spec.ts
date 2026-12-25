import { Controller, Get, RequestMethod } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { API_TAGS, ApiTag } from '../../src/openapi/api-tags';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';

const MAX_OPERATIONS = 20;

/** Tags that may hold more, and why. An entry that no longer needs to be here must leave the list. */
const LARGE_TAGS: Record<string, string> = {
  'Business ontology': 'one controller over one layer: concepts, mappings, domains and the views of them; the table of #807 keeps it whole',
};

/** Summaries start with one of these, so that a list of operations reads as a list of actions. */
const VERBS = new Set(
  ('Abort Accept Acknowledge Add Apply Approve Build Cancel Change Check Compare Complete Continue Count Create Delete ' +
    'Disconnect Download Draft Estimate Exchange Export Generate Get Import Install Invite List Measure Point Poll Preview ' +
    'Rate Rebuild Record Refresh Register Reload Remove Rename Replace Require Restore Retry Revoke Rotate Search Seed Send ' +
    'Set Sign Start Stop Suggest Switch Test Uninstall Unlock Update Upload Validate').split(' '),
);

describe('Groups and tags of the OpenAPI document', () => {
  let context: TestContext;
  let document: OpenAPIObject & { 'x-tagGroups'?: { name: string; tags: string[] }[] };
  let operations: { where: string; op: any }[];

  const names = () => Object.values(API_TAGS).map((t) => t.name);

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    document = buildOpenApiDocument(context.app);
    const methods = Object.keys(RequestMethod).map((m) => m.toLowerCase());
    operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item).filter(([m]) => methods.includes(m)).map(([m, op]) => ({ where: `${m} ${path}`, op })),
    );
  }, 60000);

  afterAll(() => closeTestApp(context));

  it('gives every operation exactly one tag of the table', () => {
    const problems = operations
      .filter(({ op }) => op.tags?.length !== 1 || !names().includes(op.tags[0]))
      .map(({ where, op }) => `${where}: ${JSON.stringify(op.tags)}`);
    expect(problems).toEqual([]);
    expect(operations.length).toBeGreaterThan(250);
  });

  it('has no tag without an operation', () => {
    const used = new Set(operations.flatMap(({ op }) => op.tags));
    expect(names().filter((name) => !used.has(name))).toEqual([]);
  });

  it('declares each tag once, described, and in exactly one group', () => {
    expect(new Set(names()).size).toBe(names().length);
    expect(document.tags!.map((t) => t.name)).toEqual(names());
    expect(document.tags!.filter((t) => !t.description)).toEqual([]);
    expect(document['x-tagGroups']!.flatMap((g) => g.tags).sort()).toEqual(names().sort());
  });

  it('orders the groups by task', () => {
    expect(document['x-tagGroups']!.map((g) => g.name)).toEqual([
      'Access', 'Data sources', 'Semantic models', 'Ontologies', 'Data Agent', 'Benchmarks', 'AI clients', 'Administration',
      'Account and platform',
    ]);
    // Contiguous in the table: the flat tag list has the same order as the groups
    expect(document['x-tagGroups']!.flatMap((g) => g.tags)).toEqual(names());
  });

  it(`holds at most ${MAX_OPERATIONS} operations per tag`, () => {
    const large = names().filter((name) => operations.filter(({ op }) => op.tags.includes(name)).length > MAX_OPERATIONS);
    expect(large).toEqual(Object.keys(LARGE_TAGS));
  });

  it('puts an answer on an ontology under the Data Agent, and the sign-in routes of administrators together', () => {
    const wrong = operations.filter(({ where, op }) => {
      const tag = op.tags[0];
      if (/\/ontologies\/\{id\}\/diagnostics/.test(where)) return tag !== 'Diagnostics';
      if (/\/ontologies\/\{id\}\/answer-(feedback|reviews)/.test(where)) return tag !== 'Feedback and reviews';
      if (/\/api\/admin\/auth/.test(where)) return tag !== 'Sign-in methods';
      return false;
    });
    expect(wrong.map((o) => o.where)).toEqual([]);
  });

  it('leaves out the test sign-in, the event streams and the MCP endpoint, and says where they are documented', () => {
    const out = /^\w+ \/api\/(auth\/test\/|data-agent\/mcp$)|\/stream$/;
    expect(operations.map((o) => o.where).filter((w) => out.test(w))).toEqual([]);
    const text = document.tags!.map((t) => t.description).join('\n');
    for (const route of [
      '/api/data-imports/runs/{runId}/stream',
      '/api/semantic-models/runs/{runId}/stream',
      '/api/data-agent/chats/{chatId}/messages/{messageId}/stream',
      '/api/data-agent/mcp',
    ]) {
      expect(text).toContain(route);
    }
  });

  it('gives every operation a short summary in one style', () => {
    const problems = operations.filter(({ op: { summary = '' } }) =>
      !VERBS.has(summary.split(/[ ,]/)[0]) || summary.length > 75 || /[.:;]$|\b[a-z_]+:[a-z]|\(admin/i.test(summary),
    );
    expect(problems.map(({ where, op }) => `${where}: ${op.summary}`)).toEqual([]);
  });

  it('names no two operations of a tag alike', () => {
    const seen = operations.map(({ op }) => `${op.tags[0]}: ${op.summary}`);
    expect(seen.filter((s, i) => seen.indexOf(s) !== i)).toEqual([]);
  });
});

describe('ApiTag', () => {
  it('replaces the tag of the class on a route with its own', () => {
    @ApiTag('CHATS')
    @Controller('x')
    class Example {
      @Get('a')
      @ApiTag('CHAT_SHARING')
      own() {}

      @Get('b')
      inherited() {}
    }
    const tagsOf = (handler: Function) => Reflect.getMetadata(DECORATORS.API_TAGS, handler);
    expect(tagsOf(Example.prototype.own)).toEqual(['Sharing']);
    expect(tagsOf(Example.prototype.inherited)).toEqual(['Chats']);
    expect(Reflect.getMetadata(DECORATORS.API_TAGS, Example)).toBeUndefined();
  });
});
