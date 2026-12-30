import { ApiResponse, type ApiResponseOptions, type OpenAPIObject } from '@nestjs/swagger';
import { z, type ZodTypeAny } from 'zod';

type SchemaObject = Record<string, unknown>;

/**
 * Response schemas: written in Zod next to the module that answers, named once,
 * and shown as components of the API reference. They describe the JSON a client
 * receives, so a date is an ISO string. They document and test responses; no
 * response is parsed or changed at run time.
 */

/** Where a schema keeps its component name. It survives `.describe()`, and `.extend()` drops it. */
const COMPONENT = Symbol('component');
interface ComponentMark {
  name: string;
  shape: unknown;
}

const components = new Map<string, ZodTypeAny>();

/** Gives a schema a component name of its own in the document. */
export function component<S extends ZodTypeAny>(name: string, schema: S): S {
  if (components.has(name)) throw new Error(`Two response schemas are named ${name}`);
  const mark: ComponentMark = { name, shape: schema._def.shape };
  schema._def[COMPONENT] = mark;
  components.set(name, schema);
  return schema;
}

function componentOf(schema: ZodTypeAny): string | undefined {
  const mark = schema._def[COMPONENT] as ComponentMark | undefined;
  return mark && mark.shape === schema._def.shape ? mark.name : undefined;
}

/** A `Date` as JSON sends it. */
export const dateTime = () => z.string().datetime();

/** An object whose fields are not fixed. The reason is shown to the reader. */
export const openObject = (reason: string): z.ZodType<any> => z.record(z.unknown()).describe(reason);

/** A JSON column whose form the writer fixes. Prisma types it as any JSON value, so `tsc` cannot compare it. */
export const jsonColumn = (schema: ZodTypeAny): z.ZodType<any> => schema;

/** Marks a deprecated field. */
const DEPRECATED = Symbol('deprecated');

/** A field that is still sent and that new clients leave alone. `use` says what to read instead. */
export function deprecated<S extends ZodTypeAny>(schema: S, use: string): S {
  const marked = schema.describe(use) as S;
  marked._def[DEPRECATED] = true;
  return marked;
}

/** The fields of a paged list. Every route with a `page` parameter answers them (`totalPagesOf` in common/utils/paging.ts). */
export const pageOf = <S extends ZodTypeAny>(item: S) => ({
  items: z.array(item),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  totalPages: z.number(),
});

/**
 * The fields of a paged search whose end may not have been read (#1342): those
 * of `pageOf`, with `total` and `totalPages` null while the number of matches
 * is not known, and `hasMore` to go on without it. Only for a search that a
 * data source runs; a list of Knecta's own rows is counted and uses `pageOf`.
 */
export const searchPageOf = <S extends ZodTypeAny>(item: S) => ({
  ...pageOf(item),
  total: z.number().nullable().describe('Null when the search was not read to its end.'),
  totalIsExact: z.boolean().describe('False when `total` is null, or counts only what could be read.'),
  totalPages: z.number().nullable().describe('Null when `total` is.'),
  hasMore: z.boolean().describe('There is a page after this one.'),
});

/** The OpenAPI 3.0 schema of a response schema, with references to the named ones. */
export function describeResponse(schema: ZodTypeAny): SchemaObject {
  const described = describeSent(schema);
  if (!schema._def[DEPRECATED]) return described;
  return described.$ref ? { allOf: [described], deprecated: true } : { ...described, deprecated: true };
}

function describeSent(schema: ZodTypeAny): SchemaObject {
  const name = componentOf(schema);
  if (!name) return describeInline(schema);
  const ref = { $ref: `#/components/schemas/${name}` };
  const note = schema.description !== components.get(name)?.description ? schema.description : undefined;
  return note ? { allOf: [ref], description: note } : ref;
}

function describeInline(schema: ZodTypeAny): SchemaObject {
  const described = describeKind(schema);
  return schema.description ? { ...described, description: schema.description } : described;
}

function describeKind(schema: ZodTypeAny): SchemaObject {
  if (schema instanceof z.ZodString) return schema.isDatetime ? { type: 'string', format: 'date-time' } : { type: 'string' };
  if (schema instanceof z.ZodNumber) return { type: schema.isInt ? 'integer' : 'number' };
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodUnknown) return {};
  if (schema instanceof z.ZodEnum) return { type: 'string', enum: [...schema.options] };
  if (schema instanceof z.ZodLiteral) return { type: typeof schema.value, enum: [schema.value] };
  if (schema instanceof z.ZodArray) return { type: 'array', items: describeResponse(schema.element) };
  if (schema instanceof z.ZodRecord) {
    return { type: 'object', additionalProperties: describeOpen(schema.valueSchema) };
  }
  if (schema instanceof z.ZodUnion) {
    const options = schema.options as ZodTypeAny[];
    const described = { anyOf: options.filter((option) => !(option instanceof z.ZodNull)).map((option) => describeResponse(option)) };
    return described.anyOf.length < options.length ? { ...described, nullable: true } : described;
  }
  if (schema instanceof z.ZodOptional) return describeResponse(schema.unwrap());
  if (schema instanceof z.ZodNullable) return nullable(describeResponse(schema.unwrap()));
  if (schema instanceof z.ZodLazy) return describeResponse(schema.schema);
  if (schema instanceof z.ZodObject) {
    const fields = Object.entries<ZodTypeAny>(schema.shape);
    // `isOptional()` is also true for `z.unknown()`, which is always sent
    const required = fields.filter(([, field]) => !(field instanceof z.ZodOptional)).map(([key]) => key);
    const catchall = schema._def.catchall as ZodTypeAny;
    return {
      type: 'object',
      properties: Object.fromEntries(fields.map(([key, field]) => [key, describeResponse(field)])),
      ...(required.length > 0 ? { required } : {}),
      ...(schema._def.unknownKeys === 'passthrough' ? { additionalProperties: true } : {}),
      ...(catchall instanceof z.ZodNever ? {} : { additionalProperties: describeOpen(catchall) }),
    };
  }
  throw new Error(`No OpenAPI form for the Zod kind ${schema._def.typeName} in a response schema`);
}

function describeOpen(schema: ZodTypeAny): SchemaObject | true {
  return schema instanceof z.ZodUnknown ? true : describeResponse(schema);
}

/** OpenAPI 3.0 ignores what stands beside a `$ref`, so a nullable reference is wrapped. */
function nullable(described: SchemaObject): SchemaObject {
  if (described.$ref) return { allOf: [described], nullable: true };
  if (Array.isArray(described.enum)) return { ...described, enum: [...described.enum, null], nullable: true };
  return { ...described, nullable: true };
}

/** Adds every named schema the document refers to. */
export function addResponseComponents(document: OpenAPIObject): void {
  const schemas = ((document.components ??= {}).schemas ??= {}) as Record<string, SchemaObject>;
  const pending: unknown[] = [document.paths];
  const taken = new Set<string>();
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    const ref = (node as SchemaObject).$ref;
    const name = typeof ref === 'string' ? ref.replace('#/components/schemas/', '') : undefined;
    const schema = name ? components.get(name) : undefined;
    if (name && schema && !taken.has(name)) {
      if (schemas[name]) throw new Error(`The response schema ${name} has the name of another component`);
      taken.add(name);
      schemas[name] = describeInline(schema);
      pending.push(schemas[name]);
    }
    pending.push(...Object.values(node));
  }
}

/** A value as `JSON.stringify` sends it: an undefined value of a map is left out. */
type Sent<T> = T extends Date
  ? string
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly (infer U)[]
      ? Sent<U>[]
      : T extends object
        ? { [K in keyof T]: string extends K ? Exclude<Sent<T[K]>, undefined> : Sent<T[K]> }
        : T;

/**
 * Compiles only on a handler whose result fits the schema: `tsc` then points at
 * the decorator when a service drops or retypes a documented field.
 */
type OnHandler<Documented> = <Result>(
  target: object,
  key: string | symbol,
  descriptor: TypedPropertyDescriptor<(...args: any[]) => Result>,
) => Sent<Awaited<Result>> extends Documented ? void : 'The response schema does not fit what the handler returns';

interface Described {
  /** Default 200 */
  status?: number;
  description: string;
}

/** `meta` as `TransformInterceptor` writes it. */
const MetaSchema = z.object({ timestamp: dateTime() });

function respondWith(options: Described, schema: SchemaObject) {
  return ApiResponse({ status: options.status ?? 200, description: options.description, schema });
}

/**
 * The success response of a handler that returns the value itself: the response
 * interceptor sends `{ data, meta: { timestamp } }`. `meta` replaces the
 * schema of a `meta` with more in it.
 */
export function ApiData<S extends ZodTypeAny>(schema: S, options: Described & { meta?: ZodTypeAny }): OnHandler<z.input<S> | { data: z.input<S>; meta: object }> {
  return respondWith(options, {
    type: 'object',
    required: ['data', 'meta'],
    properties: {
      data: describeResponse(schema),
      meta: describeResponse(options.meta ?? MetaSchema),
    },
  }) as OnHandler<z.input<S> | { data: z.input<S>; meta: object }>;
}

/** The success response of a handler that returns `{ data }` itself: it is sent as it is, without `meta`. */
export function ApiBareData<S extends ZodTypeAny>(schema: S, options: Described): OnHandler<{ data: z.input<S> }> {
  return respondWith(options, {
    type: 'object',
    required: ['data'],
    properties: { data: describeResponse(schema) },
  }) as OnHandler<{ data: z.input<S> }>;
}

/** The success response of a handler that returns nothing and does not answer 204: `meta` alone. */
export function ApiNoData(options: Described): MethodDecorator {
  return respondWith(options, {
    type: 'object',
    required: ['meta'],
    properties: { meta: describeResponse(MetaSchema) },
  });
}

/** A JSON success response without the `{ data }` envelope, as the OAuth standards ask. */
export function ApiRawJson(schema: ZodTypeAny, options: Described): MethodDecorator {
  return respondWith(options, describeResponse(schema));
}

/** A download: one entry per content type, with a schema for JSON, null for text and `'binary'` for any other file. */
export function ApiDownload(types: Record<string, ZodTypeAny | 'binary' | null>, options: Described & Pick<ApiResponseOptions, 'headers'>): MethodDecorator {
  return ApiResponse({
    status: options.status ?? 200,
    description: options.description,
    ...(options.headers ? { headers: options.headers } : {}),
    content: Object.fromEntries(
      Object.entries(types).map(([type, schema]) => [
        type,
        { schema: schema === 'binary' ? { type: 'string', format: 'binary' } : schema ? describeResponse(schema) : { type: 'string' } },
      ]),
    ),
  });
}
