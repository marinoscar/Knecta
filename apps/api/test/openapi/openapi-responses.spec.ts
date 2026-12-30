import { RequestMethod } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { z } from 'zod';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { component, dateTime, describeResponse } from '../../src/openapi/response-schema';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';

/**
 * Operations whose success response has no schema. This list may only shrink:
 * a new operation states its response (`ApiData` and its siblings in
 * src/openapi/response-schema.ts), and one that gains a schema leaves the list.
 */
const WITHOUT_SCHEMA: string[] = [];

/** Text downloads and streams: their content type says what is sent, and there is no JSON to describe. */
const isText = (type: string) => type.startsWith('text/') || ['application/yaml', 'application/x-yaml', 'application/x-ndjson'].includes(type);

/** A named schema, a list, a binary file, an object with stated fields, or one declared open with the reason. A bare `type: object` says nothing. */
const isDescribed = (schema: any) =>
  Boolean(schema && (schema.$ref || schema.format === 'binary' || schema.items || schema.properties || (schema.additionalProperties && schema.description)));

/** Handlers that set the status on the raw reply. */
const SETS_STATUS_ITSELF: Record<string, string> = {
  OAuthController_token: '200',
  OAuthController_revoke: '200',
  // 200 for a dry run, 201 when the model was created
  SemanticModelsController_createFromFile: '200,201',
};

/** Every returned field that is a credential. Each exists to hand one over, once or for the session. */
const CREDENTIAL_FIELDS = [
  'CreatedAccessToken.token',
  'CreatedOAuthClient.clientSecret',
  'DeviceTokens.accessToken',
  'DeviceTokens.refreshToken',
  'GeneratedPassword.password',
  'OAuthTokens.access_token',
  'OAuthTokens.refresh_token',
  'PasswordSession.accessToken',
  'RefreshedSession.accessToken',
  'RegisteredClient.client_secret',
  'RotatedClientSecret.clientSecret',
];
const CREDENTIAL = /^(token|password|secret|credential|apiKey)$|(access|refresh)_?token$|_?secret$|(token|password)_?hash$|encrypted|credentials?$/i;

const OAUTH_PATHS = ['/api/oauth/token', '/api/oauth/revoke', '/api/oauth/register'];

interface Operation {
  id: string;
  where: string;
  path: string;
  responses: Record<string, any>;
}

describe('Responses in the API reference', () => {
  let context: TestContext;
  let document: OpenAPIObject;
  let operations: Operation[];
  const schemas = () => document.components!.schemas as Record<string, any>;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    document = buildOpenApiDocument(context.app);
    operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([method]) => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
        .map(([method, op]) => ({ id: op.operationId, where: `${method.toUpperCase()} ${path}`, path, responses: op.responses })),
    );
  }, 60000);

  afterAll(() => closeTestApp(context));

  /** 204 and 302 have no body; any other success needs content with a schema for JSON. */
  function describesSuccess({ responses }: Operation): boolean {
    const success = Object.entries(responses).filter(([status]) => /^[23]/.test(status));
    return (
      success.length > 0 &&
      success.every(([status, response]) => {
        if (status === '204' || status === '302') return !response.content;
        const content = Object.entries<any>(response.content ?? {});
        return content.length > 0 && content.every(([type, { schema }]) => isText(type) || isDescribed(schema));
      })
    );
  }

  it('describes the success response of every operation', () => {
    expect(operations.length).toBeGreaterThan(250);
    const without = operations.filter((o) => !describesSuccess(o)).map((o) => o.where);
    expect(without.sort()).toEqual([...WITHOUT_SCHEMA].sort());
  });

  it('documents the success status the handler sends', () => {
    const sent = new Map<string, string>();
    for (const module of context.app.get(ModulesContainer).values()) {
      for (const { metatype } of module.controllers.values()) {
        const prototype = (metatype as Function).prototype;
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const method = Reflect.getMetadata(METHOD_METADATA, prototype[name]);
          if (method === undefined) continue;
          const status = Reflect.getMetadata(HTTP_CODE_METADATA, prototype[name]) ?? (method === RequestMethod.POST ? 201 : 200);
          sent.set(`${(metatype as Function).name}_${name}`, String(status));
        }
      }
    }
    const wrong = operations
      .map((o) => ({ ...o, success: Object.keys(o.responses).filter((status) => /^[23]/.test(status)) }))
      .filter(({ id, success }) => !success.includes('302') && success.join() !== (SETS_STATUS_ITSELF[id] ?? sent.get(id)))
      .map(({ id, where, success }) => `${where}: documents ${success.join() || 'none'}, sends ${sent.get(id)}`);
    expect(wrong).toEqual([]);
  });

  it('gives every 4xx and 5xx the error it is sent in', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const { where, path, responses } of operations) {
      for (const [status, response] of Object.entries(responses).filter(([s]) => /^[45]/.test(s))) {
        checked += 1;
        const names = JSON.stringify(response.content?.['application/json']?.schema ?? null).match(/(?<=schemas\/)\w+/g) ?? [];
        const expected = OAUTH_PATHS.includes(path) ? ['OAuthError'] : where === 'POST /api/auth/device/token' && status === '400' ? ['OAuthError', 'Error'] : ['Error'];
        if (names.join() !== expected.join()) problems.push(`${where} ${status}: ${names.join() || 'no schema'}`);
      }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(700);
  });

  it('documents the errors every operation of a kind can answer', () => {
    const missing = operations.flatMap(({ where, path, responses }) => {
      const op = (document.paths[path] as any)[where.split(' ')[0].toLowerCase()];
      const needed = [...(op.requestBody ? ['400'] : []), ...(op.security?.length ? ['401'] : []), ...(op['x-required-permissions'] ? ['403'] : [])];
      return needed.filter((status) => !responses[status]).map((status) => `${where} ${status}`);
    });
    expect(missing).toEqual([]);
  });

  // Every paged list answers one form, with `pageOf` (src/openapi/response-schema.ts) and `totalPagesOf`
  // (src/common/utils/paging.ts). There is no list of exceptions: a new route has the fields from the start.
  it('answers items, total, page, pageSize and totalPages to every operation with a page parameter', () => {
    const resolve = (schema: any): any => (schema?.$ref ? resolve(schemas()[schema.$ref.split('/').pop()]) : schema);
    const isNumber = (schema: any, orNull = false) => ['number', 'integer'].includes(schema?.type) && (orNull || !schema.nullable);
    let checked = 0;
    const problems = operations.flatMap(({ where, path, responses }) => {
      const op = (document.paths[path] as any)[where.split(' ')[0].toLowerCase()];
      const parameters = (op.parameters ?? []).filter((p: any) => p.in === 'query').map((p: any) => p.name);
      if (!parameters.includes('page')) return [];
      checked += 1;
      const data = resolve(resolve(responses['200']?.content?.['application/json']?.schema)?.properties?.data);
      const field = (name: string) => resolve(data?.properties?.[name]);
      // A search whose end may not have been read (`searchPageOf`) may send `total` and `totalPages` as null:
      // only where it always says whether there is a next page and whether the total is exact.
      const unknownEnd = ['hasMore', 'totalIsExact'].every((name) => field(name)?.type === 'boolean' && data.required?.includes(name));
      return [
        ...(parameters.includes('pageSize') ? [] : ['the pageSize parameter']),
        ...(field('items')?.type === 'array' ? [] : ['items']),
        ...['total', 'page', 'pageSize', 'totalPages'].filter((name) => !isNumber(field(name), unknownEnd && name.startsWith('total'))),
        ...['items', 'total', 'page', 'pageSize', 'totalPages'].filter((name) => field(name) && !data.required?.includes(name)).map((name) => `${name} always sent`),
      ].map((name) => `${where}: ${name}`);
    });
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(20);
  });

  it('marks the older fields as deprecated', () => {
    const deprecated = Object.entries(schemas()).flatMap(([name, schema]) =>
      Object.entries<any>(schema.properties ?? {})
        .filter(([, field]) => field.deprecated)
        .map(([field, { description }]) => `${name}.${field}: ${description}`),
    );
    expect(deprecated.sort()).toEqual([
      'CatalogTree.databases: Use `items`.',
      'CatalogTree.schemas: Use `items`.',
      'DeviceSessionPage.limit: Use `pageSize`.',
      'DeviceSessionPage.sessions: Use `items`.',
      'SemanticModelRunPage.runs: Use `items`.',
      'StorageObjectPage.meta: Use the fields beside it: `total` is its `totalItems`.',
    ]);
    const limit = (document.paths['/api/auth/device/sessions'] as any).get.parameters.find((p: any) => p.name === 'limit');
    expect(limit.deprecated).toBe(true);
  });

  it('refers only to schemas that exist', () => {
    const names = [...JSON.stringify(document).matchAll(/#\/components\/schemas\/([^"]+)/g)].map(([, name]) => name);
    expect([...new Set(names)].filter((name) => !schemas()[name])).toEqual([]);
  });

  it('names no field that holds a credential, except where one is handed over', () => {
    const found = new Set<string>();
    const visit = (node: any, owner: string) => {
      if (!node || typeof node !== 'object') return;
      if (node.$ref) return visitComponent(node.$ref.split('/').pop());
      for (const [name, field] of Object.entries<any>(node.properties ?? {})) {
        if (field.type === 'string' && CREDENTIAL.test(name)) found.add(`${owner}.${name}`);
      }
      for (const child of Object.values(node)) visit(child, owner);
    };
    const visited = new Set<string>();
    const visitComponent = (name: string) => {
      if (visited.has(name)) return;
      visited.add(name);
      visit(schemas()[name], name);
    };
    for (const { responses, where } of operations) visit(responses, where);
    expect([...found].sort()).toEqual(CREDENTIAL_FIELDS);
  });
});

describe('describeResponse', () => {
  it('describes a date as the ISO string JSON sends', () => {
    expect(describeResponse(z.object({ at: dateTime(), gone: dateTime().nullable() }))).toMatchObject({
      properties: { at: { type: 'string', format: 'date-time' }, gone: { type: 'string', format: 'date-time', nullable: true } },
      required: ['at', 'gone'],
    });
  });

  it('refers to a named schema, but not once it is extended', () => {
    const Named = component('SpecOnlyNamed', z.object({ id: z.string() }));
    expect(describeResponse(Named)).toEqual({ $ref: '#/components/schemas/SpecOnlyNamed' });
    expect(describeResponse(Named.nullable())).toEqual({ allOf: [{ $ref: '#/components/schemas/SpecOnlyNamed' }], nullable: true });
    expect(describeResponse(Named.extend({ more: z.number() }))).toMatchObject({ properties: { id: { type: 'string' }, more: { type: 'number' } } });
    expect(() => component('SpecOnlyNamed', z.object({}))).toThrow('SpecOnlyNamed');
  });

  it('refuses a kind it cannot describe instead of showing an empty schema', () => {
    expect(() => describeResponse(z.object({ at: z.date() }))).toThrow('ZodDate');
  });
});
