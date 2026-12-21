import { Injectable } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020';

/**
 * The Ossie spec version Knecta stores (SMQ.4, #312). The vendored schema pins
 * `version` with `const: "0.1.1"`.
 */
export const OSSIE_SPEC_VERSION = '0.1.1';

/** Where the vendored schema comes from (see `schema/README.md`). */
export const OSSIE_SCHEMA_SOURCE = {
  repository: 'https://github.com/apache/ossie',
  tag: 'osi-0.1.1-rc1',
  commit: 'faf581054dcf7964d5fe0ceae7d6f415c8ce32a5',
  path: 'core-spec/osi-schema.json',
  sha256: 'c1e9adec39562786aa78809665fba568797b15f4c53a0847d9cbcf2dead1bc94',
  file: 'osi-schema-0.1.1.json',
} as const;

/** Absolute path of the vendored schema file (copied to dist as an asset). */
export const OSSIE_SCHEMA_PATH = join(__dirname, 'schema', OSSIE_SCHEMA_SOURCE.file);

/** At most this many problems are returned; `truncated` says when there were more. */
export const MAX_SCHEMA_PROBLEMS = 200;

export interface OssieSchemaProblem {
  /** JSON Pointer (RFC 6901) into the document, '' for the root. */
  pointer: string;
  message: string;
}

export interface OssieSchemaResult {
  valid: boolean;
  specVersion: string;
  problems: OssieSchemaProblem[];
  /** True when more than MAX_SCHEMA_PROBLEMS problems were found. */
  truncated: boolean;
}

let compiled: ValidateFunction | null = null;

function compiledValidator(): ValidateFunction {
  if (compiled) return compiled;
  const schema = JSON.parse(readFileSync(OSSIE_SCHEMA_PATH, 'utf8'));
  // strict: false: the official schema is used exactly as published; ajv's
  // strict mode is a schema-authoring lint, not part of validation.
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  compiled = ajv.compile(schema);
  return compiled;
}

function escapePointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Turn ajv errors into located, value-free problems (no document text is
 * echoed). Shared with the 0.3 export validator (SMQ.17), which passes its own
 * spec version for the messages.
 */
export function toOssieProblems(errors: ErrorObject[], specVersion: string = OSSIE_SPEC_VERSION): OssieSchemaProblem[] {
  // A oneOf failure (ai_context) also reports every branch's errors at the same
  // place; keep only the oneOf summary for that pointer.
  const oneOfPointers = new Set(errors.filter((e) => e.keyword === 'oneOf').map((e) => e.instancePath));
  const seen = new Set<string>();
  const out: OssieSchemaProblem[] = [];
  for (const e of errors) {
    if (e.keyword !== 'oneOf' && oneOfPointers.has(e.instancePath) && e.schemaPath.includes('/oneOf/')) continue;
    let pointer = e.instancePath;
    let message: string;
    switch (e.keyword) {
      case 'required': {
        const prop = String((e.params as { missingProperty: string }).missingProperty);
        pointer = `${e.instancePath}/${escapePointerToken(prop)}`;
        message = `missing required property "${prop}"`;
        break;
      }
      case 'additionalProperties': {
        const prop = String((e.params as { additionalProperty: string }).additionalProperty);
        pointer = `${e.instancePath}/${escapePointerToken(prop)}`;
        message = `unknown property "${prop}" (not in the Ossie ${specVersion} schema)`;
        break;
      }
      case 'enum':
        message = `must be one of: ${((e.params as { allowedValues: unknown[] }).allowedValues ?? []).join(', ')}`;
        break;
      case 'const':
        message = `must be "${String((e.params as { allowedValue: unknown }).allowedValue)}"`;
        break;
      case 'oneOf':
        message = 'must be a string or an object';
        break;
      default:
        message = e.message ?? `fails "${e.keyword}"`;
    }
    const key = `${pointer}\u0000${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ pointer, message });
  }
  return out;
}

/**
 * Validate a document against the vendored official Ossie 0.1.1 JSON Schema.
 * Pure and synchronous; never fetches anything.
 */
export function validateOssieDocument(document: unknown): OssieSchemaResult {
  const validate = compiledValidator();
  const valid = validate(document) as boolean;
  if (valid) return { valid: true, specVersion: OSSIE_SPEC_VERSION, problems: [], truncated: false };
  const problems = toOssieProblems(validate.errors ?? []);
  return {
    valid: false,
    specVersion: OSSIE_SPEC_VERSION,
    problems: problems.slice(0, MAX_SCHEMA_PROBLEMS),
    truncated: problems.length > MAX_SCHEMA_PROBLEMS,
  };
}

/** One-line summary of problems for an error message: pointers and keys only. */
export function summarizeOssieProblems(result: OssieSchemaResult, max = 5): string {
  const head = result.problems.slice(0, max).map((p) => `${p.pointer || '/'}: ${p.message}`);
  const more = result.problems.length - head.length + (result.truncated ? 1 : 0);
  return `${head.join('; ')}${more > 0 ? `; and ${more}${result.truncated ? '+' : ''} more` : ''}`;
}

/** Injectable wrapper so services can depend on the validator. */
@Injectable()
export class OssieSchemaValidator {
  readonly specVersion = OSSIE_SPEC_VERSION;

  validate(document: unknown): OssieSchemaResult {
    return validateOssieDocument(document);
  }
}
