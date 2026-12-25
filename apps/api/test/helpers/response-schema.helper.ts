import Ajv, { type ValidateFunction } from 'ajv';
import type { OpenAPIObject } from '@nestjs/swagger';

type Schema = Record<string, any>;

/**
 * Compares real responses with the API reference, strictly: a field that the
 * document does not name is a problem, unless the schema is declared open
 * (`additionalProperties: true`).
 */
export class ResponseSchemas {
  private readonly ajv = new Ajv({ strict: false, allErrors: true });
  private readonly compiled = new Map<string, ValidateFunction>();

  constructor(private readonly document: OpenAPIObject) {
    this.ajv.addFormat('date-time', (text: string) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(text) && !Number.isNaN(Date.parse(text)));
    for (const [name, schema] of Object.entries(document.components?.schemas ?? {})) {
      this.ajv.addSchema(strict(schema as Schema), componentId(name));
    }
  }

  /** The differences between a body and the documented response, one line each. */
  problems(method: string, path: string, status: number, body: unknown): string[] {
    const where = `${method.toUpperCase()} ${path} ${status}`;
    const operation = (this.document.paths[path] as Schema | undefined)?.[method.toLowerCase()];
    if (!operation) return [`${where}: not in the document`];
    const response = operation.responses[String(status)] as Schema | undefined;
    if (!response) return [`${where}: the status is not documented`];
    const schema = response.content?.['application/json']?.schema as Schema | undefined;
    if (!schema) return body === '' || body === undefined ? [] : [`${where}: has a body, none is documented`];

    let validate = this.compiled.get(where);
    if (!validate) this.compiled.set(where, (validate = this.ajv.compile(strict(schema))));
    if (validate(body)) return [];
    return (validate.errors ?? []).map(
      (e) => `${where}: ${e.instancePath || '/'} ${e.message}${e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`,
    );
  }
}

const componentId = (name: string) => `https://knecta.test/${name}`;

/** OpenAPI 3.0 to JSON Schema, with every object closed that is not declared open. */
function strict(schema: Schema): Schema {
  if (typeof schema !== 'object' || schema === null) return schema;
  const { nullable, ...rest } = schema;
  const out: Schema = {};
  for (const [key, value] of Object.entries(rest)) {
    if (key === 'exclusiveMinimum' || key === 'exclusiveMaximum') continue; // booleans in OpenAPI 3.0, only in request bodies
    if (key === '$ref') out.$ref = componentId((value as string).split('/').pop()!);
    else if (key === 'properties') out.properties = Object.fromEntries(Object.entries(value as Schema).map(([k, v]) => [k, strict(v)]));
    else if (Array.isArray(value) && ['anyOf', 'oneOf', 'allOf'].includes(key)) out[key] = value.map(strict);
    else if (key === 'items' || key === 'additionalProperties') out[key] = strict(value as Schema);
    else out[key] = value;
  }
  if (out.properties && out.additionalProperties === undefined) out.additionalProperties = false;
  return nullable ? { anyOf: [out, { type: 'null' }] } : out;
}
