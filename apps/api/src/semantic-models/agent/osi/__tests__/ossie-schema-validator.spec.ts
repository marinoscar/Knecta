import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as yaml from 'js-yaml';
import {
  MAX_SCHEMA_PROBLEMS,
  OSSIE_SCHEMA_PATH,
  OSSIE_SCHEMA_SOURCE,
  OSSIE_SPEC_VERSION,
  OssieSchemaValidator,
  summarizeOssieProblems,
  validateOssieDocument,
} from '../ossie-schema-validator';
import { checkOssieDocument } from '../ossie-document';
import { OSI_SPEC_TAG } from '../osi-spec.service';
import { buildOsiModel } from '../../../../benchmarks/packs/knecta-fixture/osi-model';

const example = () =>
  yaml.load(readFileSync(join(__dirname, 'fixtures', 'ossie-0.1.1-tpcds-example.yaml'), 'utf8')) as Record<string, any>;

const minimal = (): Record<string, any> => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'm',
      datasets: [
        {
          name: 'orders',
          source: 'db.public.orders',
          fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }],
        },
      ],
    },
  ],
});

describe('OssieSchemaValidator', () => {
  it('uses the vendored schema byte for byte (pinned SHA-256 and tag)', () => {
    const bytes = readFileSync(OSSIE_SCHEMA_PATH);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(OSSIE_SCHEMA_SOURCE.sha256);
    expect(OSSIE_SCHEMA_SOURCE.tag).toBe(OSI_SPEC_TAG);
    const schema = JSON.parse(bytes.toString('utf8'));
    expect(schema.properties.version.const).toBe(OSSIE_SPEC_VERSION);
  });

  it('accepts the official example of the pinned version', () => {
    const result = validateOssieDocument(example());
    expect(result).toEqual({ valid: true, specVersion: '0.1.1', problems: [], truncated: false });
  });

  it('accepts a minimal document', () => {
    expect(new OssieSchemaValidator().validate(minimal()).valid).toBe(true);
  });

  it('refuses an unknown key with a pointer to it', () => {
    const doc = minimal();
    doc.semantic_model[0].datasets[0].fields[0].data_type = 'integer';
    const result = validateOssieDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.problems).toEqual([
      {
        pointer: '/semantic_model/0/datasets/0/fields/0/data_type',
        message: 'unknown property "data_type" (not in the Ossie 0.1.1 schema)',
      },
    ]);
  });

  it('refuses a missing required key with a pointer to where it belongs', () => {
    const doc = minimal();
    delete doc.semantic_model[0].datasets[0].source;
    delete doc.version;
    const result = validateOssieDocument(doc);
    expect(result.valid).toBe(false);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        { pointer: '/version', message: 'missing required property "version"' },
        { pointer: '/semantic_model/0/datasets/0/source', message: 'missing required property "source"' },
      ]),
    );
  });

  it('reports enum, const and ai_context shape problems once each', () => {
    const doc = minimal();
    doc.version = '0.3.0';
    doc.semantic_model[0].datasets[0].fields[0].expression.dialects[0].dialect = 'POSTGRES';
    doc.semantic_model[0].ai_context = 42;
    const result = validateOssieDocument(doc);
    expect(result.problems).toEqual([
      { pointer: '/version', message: 'must be "0.1.1"' },
      { pointer: '/semantic_model/0/ai_context', message: 'must be a string or an object' },
      {
        pointer: '/semantic_model/0/datasets/0/fields/0/expression/dialects/0/dialect',
        message: 'must be one of: ANSI_SQL, SNOWFLAKE, MDX, TABLEAU, DATABRICKS, MAQL',
      },
    ]);
  });

  it('escapes pointer tokens (RFC 6901)', () => {
    const doc = minimal();
    doc.semantic_model[0]['a/b~c'] = 1;
    expect(validateOssieDocument(doc).problems[0].pointer).toBe('/semantic_model/0/a~1b~0c');
  });

  it('caps the problems and says so', () => {
    const doc = minimal();
    const extra: Record<string, number> = {};
    for (let i = 0; i < MAX_SCHEMA_PROBLEMS + 5; i++) extra[`k${i}`] = i;
    Object.assign(doc.semantic_model[0], extra);
    const result = validateOssieDocument(doc);
    expect(result.problems).toHaveLength(MAX_SCHEMA_PROBLEMS);
    expect(result.truncated).toBe(true);
    expect(summarizeOssieProblems(result, 1)).toMatch(/; and \d+\+ more$/);
  });

  describe('the built-in suite gold model (knecta-fixture)', () => {
    it('as written lacks the root version and carries a dataset label per dataset', () => {
      const gold = buildOsiModel();
      const result = validateOssieDocument(gold);
      expect(result.valid).toBe(false);
      const datasets = gold.semantic_model[0].datasets.length;
      expect(result.problems).toHaveLength(1 + datasets);
      expect(result.problems[0]).toEqual({ pointer: '/version', message: 'missing required property "version"' });
      expect(result.problems.slice(1).every((p) => /^\/semantic_model\/0\/datasets\/\d+\/label$/.test(p.pointer))).toBe(true);
    });

    it('validates once normalized, the way every write stores it', () => {
      const checked = checkOssieDocument(buildOsiModel());
      expect(checked.schema).toEqual({ valid: true, specVersion: '0.1.1', problems: [], truncated: false });
      expect(checked.normalization.versionAdded).toBe(true);
      expect(checked.normalization.knectaValuesMoved.elements).toBe(buildOsiModel().semantic_model[0].datasets.length);
    });
  });
});
