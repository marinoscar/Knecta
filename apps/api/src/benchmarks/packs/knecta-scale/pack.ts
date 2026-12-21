/**
 * Manifest of the built-in Knecta scale suite (BM.22, #259;
 * docs/specs/BENCHMARKS.md §4.4).
 *
 * A generated pack: `generator.ts` builds the warehouse (120+ tables over
 * sales, finance, supply and people), its seeded data, the gold semantic
 * model, the templated questions with reference SQL, the verified examples,
 * the labelled value phrases and the control arm's schema dump from
 * `spec.ts` and a fixed seed. No generated file is committed: the files are
 * built in memory (`buildFiles`), the same bytes every time, so `src` and
 * `dist` (and the production image) carry the pack as compiled code only.
 *
 * Suite version rule (as the fixture): any change to the specification, the
 * generator or the seed that changes a result raises `version` and adds a
 * changelog line, and the new fingerprint is stored here;
 * `pack-fingerprint.spec.ts` fails otherwise.
 */
import type { BenchmarkPackManifest } from '../../suites/suite.types';
import { SCALE_SCHEMA, SCALE_SEED, type ScalePack, generateScalePack, resolveTables } from './generator';

let cached: ScalePack | undefined;
/** The pack of the fixed seed, generated once per process (about a third of a second). */
export function scalePack(): ScalePack {
  return (cached ??= generateScalePack(SCALE_SEED));
}


export const KNECTA_SCALE_PACK: BenchmarkPackManifest = {
  key: 'knecta-scale',
  version: 1,
  title: 'Knecta scale',
  description:
    'A generated enterprise warehouse of 121 tables over sales, finance, supply and people, with near-duplicate tables, role-playing dimensions, ' +
    'bridge tables and tables with no relationship. Gold model and templated questions come from the same generator. ' +
    'Stresses retrieval and join resolution at width: single tables, joins of 2 to 5 tables, bridges, ambiguous roles, metrics and questions the data cannot answer.',
  schemaName: SCALE_SCHEMA,
  counts: {
    questions: 172,
    categories: 10,
    verifiedQueries: 8,
    valuePhrases: 19,
    tables: 121,
    rows: 83068,
    datasets: 121,
    relationships: 150,
    metrics: 16,
  },
  changelog: [
    {
      version: 1,
      date: '2026-12-21',
      changes: `First release (BM.22): generator seed ${SCALE_SEED}, 121 tables, 172 templated questions in 10 categories over four domains, 8 verified examples, 19 value phrases.`,
    },
  ],
  fingerprint: 'sha256:ee75fb3dd719a270dab37005ada5e043a785111dd385dc2c59cf1bd75a221dcf',
  dir: __dirname,
  files: {
    schema: 'schema.sql',
    questions: 'questions.yaml',
    verifiedQueries: 'verified-queries.yaml',
    valuePhrases: 'value-phrases.yaml',
    schemaDump: 'schema-dump.txt',
  },
  buildFiles: () => scalePack().files,
  databaseSuffix: 'scale',
  buildData: () => scalePack().data,
  // Load order, parents before children: from the specification alone, no data generated.
  tableOrder: resolveTables().map((t) => t.name),
  // A copy: callers may edit the model they get.
  buildSemanticModel: () => structuredClone(scalePack().model),
};
