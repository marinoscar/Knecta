/**
 * Manifest of the built-in Knecta fixture suite (BM.3, #240;
 * docs/specs/BENCHMARKS.md §4.1).
 *
 * The pack is an invented retail warehouse (`schema.sql`, seeded by
 * `data.ts`), its hand-written gold semantic model (`osi-model.ts`), the
 * benchmark questions with reference SQL (`questions.yaml`), verified
 * examples (`verified-queries.yaml`) and labelled value phrases
 * (`value-phrases.yaml`), the frozen schema dump of the schema-only
 * control arm (`schema-dump.txt`, built by `control/schema-dump.ts`), and the
 * curated business layer (`business-ontology.yaml`, `business-mapping.yaml`;
 * DA4.17) the install imports in place of the seed.
 *
 * Suite version rule: any change that can change a result (a question, a
 * reference answer, the data, the grading rule) raises `version` and adds a
 * changelog line. `fingerprint` is `computePackFingerprint` of this version;
 * `pack-fingerprint.spec.ts` fails when the content changes and it does not.
 * After a deliberate change: raise `version`, add the changelog line, and
 * store the new fingerprint the failing test prints.
 */
import type { BenchmarkPackManifest } from '../../suites/suite.types';
import { FIXTURE_SCHEMA, TABLE_ORDER, buildFixtureData } from './data';
import { buildOsiModel } from './osi-model';

export const KNECTA_FIXTURE_PACK: BenchmarkPackManifest = {
  key: 'knecta-fixture',
  version: 4,
  title: 'Knecta fixture',
  description:
    'An invented retail business (stores, customers, orders, products, promotions and stock) with a hand-written gold semantic model. ' +
    'Questions cover single tables, joins up to four tables, metrics, literal filters, time, fan-out, ambiguous joins, follow-ups, ' +
    'empty results, information questions, questions the data cannot answer, and research questions one query cannot answer ' +
    '(with a curated business layer).',
  schemaName: FIXTURE_SCHEMA,
  counts: {
    questions: 101,
    categories: 13,
    verifiedQueries: 8,
    valuePhrases: 16,
    tables: 13,
    rows: 3700,
    datasets: 13,
    relationships: 18,
    metrics: 7,
  },
  changelog: [
    {
      version: 4,
      date: '2026-12-21',
      changes:
        'Deep research (DA4.17): category research with 16 questions one query cannot answer (period over period by a dimension, share of total and ranking within groups, ' +
        'two facts compared on a shared dimension, decomposition of a change), each with the final table as reference SQL and the findings it expects; ' +
        'one partial question (expect: partial, unansweredConcepts) and one the data cannot answer; a curated business layer (business-ontology.yaml, business-mapping.yaml: ' +
        'definitions, synonyms, relationship sentences, two rules, CustomerSatisfaction deliberately unmapped) that the install imports in place of the seed. ' +
        'New checks findings and unanswered for research reports; rows of a research answer compare the primary finding. Existing questions, data and model unchanged.',
    },
    {
      version: 3,
      date: '2026-12-21',
      changes:
        'Schema-only control arm (BM.18): the pack stores the frozen schema dump the control arm is given (schema-dump.txt, format 1: tables, columns, types and declared keys, built from schema.sql), ' +
        'and the dump is part of the fingerprint. Questions, data, model and grading of ontology arms unchanged.',
    },
    {
      version: 2,
      date: '2026-12-21',
      changes:
        'Grading in the product (BM.8): named checks outcome, rows, no_sql and declared_joins; no_sql now also applies to cannot_answer questions; ' +
        'every join of the final SQL must be a declared relationship; infrastructure failures (no model output, provider error, timeout, warehouse unreachable, grader error) are an error verdict, not a fail. Questions, data and model unchanged.',
    },
    {
      version: 1,
      date: '2026-12-21',
      changes:
        'First versioned release: the fixture, gold model, 83 questions and 8 verified examples of the command-line benchmark (DA2.1 to DA3.6), plus 16 labelled value phrases.',
    },
  ],
  fingerprint: 'sha256:96fd62bb298852ce832854dd485f8ad6a01872a685cfbc1a46c0bb8f765a8f1b',
  dir: __dirname,
  files: {
    schema: 'schema.sql',
    questions: 'questions.yaml',
    verifiedQueries: 'verified-queries.yaml',
    valuePhrases: 'value-phrases.yaml',
    schemaDump: 'schema-dump.txt',
  },
  businessLayer: { ontology: 'business-ontology.yaml', mapping: 'business-mapping.yaml' },
  buildData: () => buildFixtureData(),
  tableOrder: TABLE_ORDER,
  buildSemanticModel: buildOsiModel,
};
