import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import { MAX_SCHEMA_PROBLEMS, type OssieSchemaResult, toOssieProblems } from '../ossie-schema-validator';

/**
 * The Ossie development version the 0.3 export targets (SMQ.17, #325). It is
 * unreleased and declared mutable upstream: Knecta stores 0.1.1 and only
 * exports this shape. The vendored schema pins `version` with this constant.
 */
export const OSSIE_03_SPEC_VERSION = '0.3.0.dev0';

/** True while the export target is an unreleased development version. */
export const OSSIE_03_IS_DEVELOPMENT_VERSION = true;

/**
 * Where the vendored 0.3 schema comes from (see `../schema/README.md`).
 * Changing the pin is a deliberate PR: update the file, this record and the
 * README together; `__tests__/ossie-03-conformance.spec.ts` checks the SHA-256.
 */
export const OSSIE_03_SCHEMA_SOURCE = {
  repository: 'https://github.com/apache/ossie',
  branch: 'main',
  commit: '5c13e62a31513dc7dd44e9b5e241878016a282b3',
  path: 'core-spec/ossie-schema.json',
  url: 'https://raw.githubusercontent.com/apache/ossie/5c13e62a31513dc7dd44e9b5e241878016a282b3/core-spec/ossie-schema.json',
  sha256: 'b19c09a4f917130f0027e97904497cf72fd643e6c88d4d7631c7f36f0862e244',
  file: 'ossie-schema-0.3.0.dev0.json',
} as const;

/** Absolute path of the vendored 0.3 schema (copied to dist with the other schema assets). */
export const OSSIE_03_SCHEMA_PATH = join(__dirname, '..', 'schema', OSSIE_03_SCHEMA_SOURCE.file);

let compiled: ValidateFunction | null = null;

function compiledValidator(): ValidateFunction {
  if (compiled) return compiled;
  const schema = JSON.parse(readFileSync(OSSIE_03_SCHEMA_PATH, 'utf8'));
  compiled = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
  return compiled;
}

/**
 * Validate a document against the vendored Ossie 0.3.0.dev0 JSON Schema.
 * Pure and synchronous; never fetches anything.
 */
export function validateOssie03Document(document: unknown): OssieSchemaResult {
  const validate = compiledValidator();
  if (validate(document)) return { valid: true, specVersion: OSSIE_03_SPEC_VERSION, problems: [], truncated: false };
  const problems = toOssieProblems(validate.errors ?? [], OSSIE_03_SPEC_VERSION);
  return {
    valid: false,
    specVersion: OSSIE_03_SPEC_VERSION,
    problems: problems.slice(0, MAX_SCHEMA_PROBLEMS),
    truncated: problems.length > MAX_SCHEMA_PROBLEMS,
  };
}
