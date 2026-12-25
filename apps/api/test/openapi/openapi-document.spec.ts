import { RequestMethod } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { z, type ZodTypeAny } from 'zod';
import { buildOpenApiDocument, UNRECORDED_VERSION } from '../../src/openapi/openapi-document';
import { describeZod } from '../../src/openapi/zod-swagger.patch';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';

/**
 * Whole `@Body()`, `@Query()` or `@Param()` arguments whose type is not a Zod
 * DTO, so nothing is derived from it. Each must be described by hand.
 */
const DESCRIBED_BY_HAND: Record<string, string> = {
  'OAuthController_authorize query': 'RFC 6749: unknown parameters are allowed and errors are redirects',
  'ObjectsController_list query': 'the type is a z.infer alias; the schema is given to the pipe',
  'ObjectsController_initUpload body': 'the type is a z.infer alias; the schema is given to the pipe',
  'BusinessOntologyController_createConcept body': 'an Ossie concept, validated as part of the whole model by the service',
  'BusinessOntologyController_replaceConcept body': 'an Ossie concept, validated as part of the whole model by the service',
  'BusinessOntologyController_putConceptMapping body': 'an Ossie concept mapping, validated as part of the whole model by the service',
  'BusinessOntologyController_suggestDomains body': 'optional body, parsed in the handler',
  'VerifiedQueriesController_validate body': 'optional body, parsed in the handler',
  'SemanticModelsController_validateStored body': 'optional body, parsed in the handler',
  'SemanticModelDomainsController_suggest body': 'optional body, parsed in the handler',
  'PublicPacksController_install body': 'optional body, parsed in the handler',
  'BenchmarkSuitesController_restore body': 'optional body, parsed in the handler',
  'BenchmarkSuitesController_generate body': 'optional body, parsed in the handler',
};

/** Free-form JSON documents: an object with any member is the real description. */
const FREE_FORM_BODIES = new Set([
  'BusinessOntologyController_createConcept',
  'BusinessOntologyController_replaceConcept',
  'BusinessOntologyController_putConceptMapping',
]);

/** Zod kinds `describeZod` turns into a schema; `any` and `unknown` are rightly `{}`. */
const DESCRIBABLE = new Set([
  'ZodString', 'ZodNumber', 'ZodBoolean', 'ZodEnum', 'ZodNativeEnum', 'ZodLiteral', 'ZodArray', 'ZodObject',
  'ZodRecord', 'ZodUnion', 'ZodDiscriminatedUnion', 'ZodIntersection', 'ZodOptional', 'ZodNullable', 'ZodDefault',
  'ZodEffects', 'ZodLazy', 'ZodDate', 'ZodAny', 'ZodUnknown',
]);

type ZodDto = { name: string; isZodDto: true; schema: ZodTypeAny };
type Source = 'body' | 'query' | 'param';
interface Route {
  id: string;
  handler: Function;
  /** Arguments that take the whole body, query or path parameters */
  whole: { source: Source; type: unknown }[];
}

const SOURCES: Partial<Record<number, Source>> = {
  [RouteParamtypes.BODY]: 'body',
  [RouteParamtypes.QUERY]: 'query',
  [RouteParamtypes.PARAM]: 'param',
};

const isZodDto = (type: unknown): type is ZodDto => typeof type === 'function' && (type as any).isZodDto === true;

/** Every documented handler of the app, read from the decorators and not from the document */
function routesOf(context: TestContext): Route[] {
  const routes = new Map<string, Route>();
  for (const module of context.app.get(ModulesContainer).values()) {
    for (const { metatype } of module.controllers.values()) {
      const controller = metatype as Function;
      if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_CONTROLLER, controller)?.[0]) continue;
      for (const method of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[method];
        if (method === 'constructor' || typeof handler !== 'function' || Reflect.getMetadata('path', handler) === undefined) continue;
        if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_ENDPOINT, handler)?.disable) continue;
        const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {};
        const types = Reflect.getMetadata('design:paramtypes', controller.prototype, method) ?? [];
        const whole = Object.entries<{ index: number; data?: unknown }>(args)
          .filter(([key, arg]) => SOURCES[parseInt(key, 10)] && !key.includes('__custom') && arg.data === undefined)
          .map(([key, arg]) => ({ source: SOURCES[parseInt(key, 10)]!, type: types[arg.index] }));
        const id = `${controller.name}_${method}`;
        routes.set(id, { id, handler, whole });
      }
    }
  }
  return [...routes.values()];
}

/** The object fields of a schema through its wrappers; both sides of an intersection, all options of a union */
function fieldsOf(schema: ZodTypeAny): string[] {
  if (schema instanceof z.ZodObject) return Object.keys(schema.shape);
  if (schema instanceof z.ZodEffects) return fieldsOf(schema.innerType());
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return fieldsOf(schema.unwrap());
  if (schema instanceof z.ZodDefault) return fieldsOf(schema.removeDefault());
  if (schema instanceof z.ZodIntersection) return [...fieldsOf(schema._def.left), ...fieldsOf(schema._def.right)];
  if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    return [...new Set((schema.options as ZodTypeAny[]).flatMap(fieldsOf))];
  }
  return [];
}

/** Every Zod kind used in a schema, with the path of its first use */
function kindsOf(schema: ZodTypeAny, path = '', found = new Map<string, string>(), seen = new Set<unknown>()) {
  if (seen.has(schema)) return found;
  seen.add(schema);
  const def = schema._def;
  if (!found.has(def.typeName)) found.set(def.typeName, path);
  const children: [string, unknown][] = [
    ...Object.entries(schema instanceof z.ZodObject ? schema.shape : {}),
    ...Object.entries({ ...def, shape: undefined, catchall: undefined, getter: undefined, ...(def.getter ? { lazy: def.getter() } : {}) }),
    ...(def.options ? [...def.options].map((o: unknown, i: number): [string, unknown] => [`option${i}`, o]) : []),
  ];
  for (const [key, child] of children) {
    if (child instanceof z.ZodType && !(schema instanceof z.ZodRecord && key === 'keyType')) {
      kindsOf(child, `${path}/${key}`, found, seen);
    }
  }
  return found;
}

const documentedFields = (schema: any): string[] => [
  ...Object.keys(schema?.properties ?? {}),
  ...(schema?.oneOf ?? []).flatMap(documentedFields),
];
const isEmpty = (schema: any): boolean =>
  !schema || (!schema.enum && !schema.items && !schema.anyOf && !schema.additionalProperties && documentedFields(schema).length === 0);

describe('OpenAPI document of the whole API', () => {
  let context: TestContext;
  let document: OpenAPIObject;
  let routes: Route[];
  let operations: { id: string | undefined; where: string; op: any }[];

  const operation = (id: string) => operations.find((o) => o.id === id)?.op;
  const resolve = (schema: any) =>
    schema?.$ref ? document.components!.schemas![schema.$ref.replace('#/components/schemas/', '')] : schema;
  const bodySchemas = (op: any): any[] => Object.values<any>(op?.requestBody?.content ?? {}).map((c) => resolve(c.schema));

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    document = buildOpenApiDocument(context.app);
    routes = routesOf(context);
    const methods = Object.keys(RequestMethod).map((m) => m.toLowerCase());
    operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([method]) => methods.includes(method))
        .map(([method, op]) => ({ id: (op as any).operationId, where: `${method} ${path}`, op })),
    );
  }, 60000);

  afterAll(() => closeTestApp(context));

  it('holds every documented route', () => {
    expect(operations.length).toBeGreaterThan(250);
    expect(routes.filter((r) => !operation(r.id)).map((r) => r.id)).toEqual([]);
  });

  it('gives every operation a unique operationId', () => {
    const seen = new Map<string, string>();
    const problems: string[] = [];
    for (const { id, where } of operations) {
      if (!id) problems.push(`${where}: no operationId`);
      else if (seen.has(id)) problems.push(`${where}: ${id} is also ${seen.get(id)}`);
      else seen.set(id, where);
    }
    expect(problems).toEqual([]);
  });

  it('has no empty component schema', () => {
    const empty = Object.entries(document.components!.schemas!).filter(([, schema]) => isEmpty(schema));
    expect(empty.map(([name]) => name)).toEqual([]);
  });

  it('has no empty request body, except free-form documents', () => {
    const empty = operations.filter(({ id, op }) =>
      op.requestBody && !FREE_FORM_BODIES.has(id!) && (bodySchemas(op).length === 0 || bodySchemas(op).some(isEmpty)),
    );
    expect(empty.map((o) => o.where)).toEqual([]);
  });

  it('gives the fields of every Zod DTO a route takes, and which are required', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const { id, whole } of routes) {
      const op = operation(id);
      for (const { source, type } of whole) {
        if (!isZodDto(type)) continue;
        checked++;
        const fields = fieldsOf(type.schema);
        if (fields.length === 0) problems.push(`${id} ${source}: ${type.name} has no fields this test can read`);
        if (source === 'body') {
          for (const schema of bodySchemas(op).length ? bodySchemas(op) : [undefined]) {
            const missing = fields.filter((f) => !documentedFields(schema).includes(f));
            if (missing.length) problems.push(`${id} body: ${type.name} lacks ${missing.join(', ')}`);
          }
          continue;
        }
        const required = describeZod(type.schema).required ?? [];
        for (const field of fields) {
          const param = (op.parameters ?? []).find((p: any) => p.name === field && p.in === (source === 'param' ? 'path' : 'query'));
          if (!param?.schema || Object.keys(param.schema).length === 0) problems.push(`${id} ${source}: ${field} is not described`);
          else if (param.required !== (source === 'param' || required.includes(field))) {
            problems.push(`${id} ${source}: ${field} has required ${param.required}`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it('uses each DTO name for one class only, because the name is the component', () => {
    const classes = new Map<string, Set<unknown>>();
    for (const { type } of routes.flatMap((r) => r.whole)) {
      if (isZodDto(type)) classes.set(type.name, (classes.get(type.name) ?? new Set()).add(type));
    }
    expect([...classes].filter(([, set]) => set.size > 1).map(([name]) => name)).toEqual([]);
  });

  it('uses only Zod kinds that can be described in a request', () => {
    const problems = routes.flatMap(({ id, whole }) =>
      whole.filter((w) => isZodDto(w.type)).flatMap(({ type }) =>
        [...kindsOf((type as ZodDto).schema)]
          .filter(([kind]) => !DESCRIBABLE.has(kind))
          .map(([kind, path]) => `${id}: ${(type as ZodDto).name}${path} is a ${kind}`),
      ),
    );
    expect(problems).toEqual([]);
  });

  it('describes by hand every whole argument that is not a Zod DTO', () => {
    const others = routes.flatMap(({ id, whole }) => whole.filter((w) => !isZodDto(w.type)).map((w) => ({ id, source: w.source })));
    expect(others.map((o) => `${o.id} ${o.source}`).sort()).toEqual(Object.keys(DESCRIBED_BY_HAND).sort());
    const silent = others.filter(({ id, source }) =>
      source === 'body' ? !operation(id).requestBody : !(operation(id).parameters ?? []).some((p: any) => p.in === 'query'),
    );
    expect(silent).toEqual([]);
  });

  it('describes the body of a handler that reads the raw request', () => {
    const raw = routes.filter((r) => /\breq(uest)?\s*\.\s*(body\b|file\(|files\(|parts\()/.test(r.handler.toString()));
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.filter((r) => !operation(r.id).requestBody).map((r) => r.id)).toEqual([]);
  });

  describe('identity', () => {
    const recorded = process.env.KNECTA_GIT_SHA;
    afterEach(() => {
      if (recorded === undefined) delete process.env.KNECTA_GIT_SHA;
      else process.env.KNECTA_GIT_SHA = recorded;
    });

    it('is Knecta, at the deployed commit', () => {
      process.env.KNECTA_GIT_SHA = '3F2C9A1E8B7D6C5F4A3B2C1D0E9F8A7B6C5D4E3F';
      expect(buildOpenApiDocument(context.app).info).toMatchObject({
        title: 'Knecta API',
        version: '3f2c9a1e8b7d6c5f4a3b2c1d0e9f8a7b6c5d4e3f',
      });
    });

    it.each([undefined, '', 'postgresql://secret@db'])('has a fixed version when the commit is %p', (value) => {
      if (value === undefined) delete process.env.KNECTA_GIT_SHA;
      else process.env.KNECTA_GIT_SHA = value;
      expect(buildOpenApiDocument(context.app).info.version).toBe(UNRECORDED_VERSION);
    });
  });
});

describe('describeZod', () => {
  it('describes a date as a date-time string', () => {
    const described = describeZod(z.object({ at: z.date(), until: z.coerce.date().optional() })) as any;
    expect(described.properties.at).toMatchObject({ type: 'string', format: 'date-time' });
    expect(described.properties.until).toMatchObject({ type: 'string', format: 'date-time' });
  });

  it('requires exactly the fields the schema refuses to miss', () => {
    const blankIsAbsent = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());
    const schema = z.object({
      a: z.string(),
      b: blankIsAbsent,
      c: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
      d: z.string().optional().nullable(),
      e: z.string().nullable(),
      list: z.array(z.object({ f: blankIsAbsent, g: z.number() })).default([]),
      choice: z.union([z.object({ h: blankIsAbsent }), z.object({ i: z.string() })]),
    });
    const described = describeZod(schema.superRefine(() => undefined)) as any;
    expect(described.required).toEqual(['a', 'e', 'choice']);
    expect(described.properties.list.items.required).toEqual(['g']);
    expect(described.properties.choice.oneOf.map((o: any) => o.required)).toEqual([undefined, ['i']]);
  });
});
