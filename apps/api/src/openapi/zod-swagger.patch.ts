import type { Type } from '@nestjs/common';
import { ParametersMetadataMapper } from '@nestjs/swagger/dist/services/parameters-metadata-mapper';
import { SchemaObjectFactory } from '@nestjs/swagger/dist/services/schema-object-factory';
import { patchNestJsSwagger, zodToOpenAPI } from 'nestjs-zod';
import { z, type ZodTypeAny } from 'zod';

type SchemaObject = ReturnType<typeof zodToOpenAPI>;
type ZodDtoClass = Type<unknown> & { isZodDto: true; schema: ZodTypeAny };

function isZodDto(type: unknown): type is ZodDtoClass {
  return typeof type === 'function' && (type as Partial<ZodDtoClass>).isZodDto === true;
}

/**
 * The OpenAPI schema of a Zod schema. `zodToOpenAPI` decides `required` by the
 * outermost wrapper only, so it calls `z.preprocess(..., x.optional())`,
 * `x.optional().transform(...)` and `x.optional().nullable()` required. Here a
 * field is required when the schema refuses its absence. It also has no form for
 * `z.date()`, which is an ISO date-time in JSON.
 */
export function describeZod(schema: ZodTypeAny): SchemaObject {
  const described = zodToOpenAPI(schema);
  correctRequired(schema, described);
  return described;
}

function correctRequired(schema: ZodTypeAny, described: SchemaObject | undefined): void {
  if (!described) return;
  if (schema instanceof z.ZodDate) Object.assign(described, { type: 'string', format: 'date-time' });
  if (schema instanceof z.ZodObject) {
    const required = new Set(described.required ?? []);
    for (const [key, field] of Object.entries<ZodTypeAny>(schema.shape)) {
      if (field.isOptional()) required.delete(key);
      else required.add(key);
      correctRequired(field, described.properties?.[key] as SchemaObject);
    }
    if (required.size > 0) described.required = [...required];
    else delete described.required;
  } else if (schema instanceof z.ZodEffects) {
    correctRequired(schema.innerType(), described);
  } else if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    correctRequired(schema.unwrap(), described);
  } else if (schema instanceof z.ZodDefault) {
    correctRequired(schema.removeDefault(), described);
  } else if (schema instanceof z.ZodArray) {
    correctRequired(schema.element, described.items as SchemaObject);
  } else if (schema instanceof z.ZodRecord) {
    correctRequired(schema.valueSchema, described.additionalProperties as SchemaObject);
  } else if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) {
    (schema.options as ZodTypeAny[]).forEach((option, i) => correctRequired(option, described.oneOf?.[i] as SchemaObject));
  } else if (schema instanceof z.ZodIntersection) {
    correctRequired(schema._def.left, described);
    correctRequired(schema._def.right, described);
  }
}

let applied = false;

/**
 * Teaches `@nestjs/swagger` to read `createZodDto` classes. It changes how the
 * document is generated and nothing else: requests are validated by
 * `ZodValidationPipe`, which reads the Zod schema itself.
 *
 * Remove this file with #790 (Zod 4, `nestjs-zod` 5): `cleanupOpenApiDoc`
 * replaces it, for bodies, queries and path parameters alike.
 */
export function applyZodSwaggerPatch(): void {
  if (applied) return;
  applied = true;

  // Bodies and named components
  patchNestJsSwagger();
  const factory = SchemaObjectFactory.prototype;
  const explore = factory.exploreModelSchema;
  factory.exploreModelSchema = function (this: SchemaObjectFactory, type, schemas, pending) {
    const name = explore.call(this, type, schemas, pending);
    const model = this['isLazyTypeFunc'](type as Function) ? (type as () => unknown)() : type;
    if (isZodDto(model)) schemas[name] = describeZod(model.schema) as (typeof schemas)[string];
    return name;
  };

  // `@Query() dto` and `@Param() dto`: patchNestJsSwagger leaves these out, and
  // Swagger then drops every parameter without an @ApiQuery or @ApiParam. What
  // such a decorator says (description, required) still wins over the schema.
  const mapper = ParametersMetadataMapper.prototype;
  const transform = mapper.transformModelToProperties;
  mapper.transformModelToProperties = function (this: ParametersMetadataMapper, parameters) {
    const others: typeof parameters = {};
    const fields: Record<string, unknown>[] = [];
    for (const [key, param] of Object.entries(parameters)) {
      if (!param || param.name || (param.in as string) === 'body' || !isZodDto(param.type)) {
        others[key] = param;
        continue;
      }
      const { properties = {}, required = [] } = describeZod(param.type.schema);
      for (const [name, property] of Object.entries(properties)) {
        const { description, ...schema } = property as SchemaObject;
        fields.push({
          in: param.in,
          name,
          required: (param.in as string) === 'path' || required.includes(name),
          ...(description ? { description } : {}),
          schema,
        });
      }
    }
    return [...transform.call(this, others), ...(fields as unknown as ReturnType<typeof transform>)];
  };

  // Swagger drops the `example` of an @ApiQuery or @ApiParam once the parameter has a schema
  const create = factory.createFromModel;
  factory.createFromModel = function (this: SchemaObjectFactory, parameters, schemas) {
    const withExamples = parameters.map((param) => {
      const { schema, example } = param as { schema?: object; example?: unknown };
      return schema && example !== undefined && (param.in as string) !== 'body'
        ? { ...param, schema: { ...schema, example } }
        : param;
    });
    return create.call(this, withExamples as typeof parameters, schemas);
  };
}
