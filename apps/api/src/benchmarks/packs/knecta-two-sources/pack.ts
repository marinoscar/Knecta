/**
 * Manifest of the built-in two-source suite (#649): one semantic model over
 * two connections, each on its own database, for questions whose answer needs
 * both. Suite version rule as in the fixture: any change that can change a
 * result raises `version`, adds a changelog line and stores the new
 * fingerprint; `pack-fingerprint.spec.ts` fails otherwise.
 */
import type { BenchmarkPackManifest } from '../../suites/suite.types';
import { buildTwoSourcesData, ERP_TABLES, SUPPORT_TABLES } from './data';
import { buildTwoSourcesModel, CROSSING_RELATIONSHIPS, ERP, SUPPORT } from './osi-model';

export const KNECTA_TWO_SOURCES_PACK: BenchmarkPackManifest = {
  key: 'knecta-two-sources',
  version: 1,
  title: 'Knecta two sources',
  description:
    'An invented software reseller whose sales are in one database and whose support tickets are in another, with one hand-written gold model over both. ' +
    'Most questions need both connections: joins on declared relationships between them, fan-out, filters and time. ' +
    'Others need one connection, or ask for a link that is not declared.',
  schemaName: ERP.schema,
  counts: {
    questions: 18,
    categories: 8,
    verifiedQueries: 2,
    valuePhrases: 5,
    tables: 7,
    rows: 915,
    datasets: 7,
    relationships: 6,
    metrics: 3,
  },
  changelog: [
    {
      version: 1,
      date: '2026-12-24',
      changes:
        'First release (#649): two databases, 7 tables, a gold model with two relationships between the connections, 18 questions (12 across the connections, 4 within one, 2 with no declared relationship), 2 verified examples, 5 value phrases.',
    },
  ],
  fingerprint: 'sha256:cfda618b20ec244ec05644c2c64ed1651960e81f88a1a943de7196ee1e67a219',
  dir: __dirname,
  files: {
    schema: 'schema.sql',
    questions: 'questions.yaml',
    verifiedQueries: 'verified-queries.yaml',
    valuePhrases: 'value-phrases.yaml',
    schemaDump: 'schema-dump.txt',
  },
  databaseSuffix: 'two_sources',
  sources: {
    list: [
      { key: ERP.key, title: 'ERP', schemaName: ERP.schema, tables: ERP_TABLES },
      { key: SUPPORT.key, title: 'Support', schemaName: SUPPORT.schema, databaseSuffix: 'support', tables: SUPPORT_TABLES },
    ],
    crossingRelationships: CROSSING_RELATIONSHIPS,
  },
  buildData: buildTwoSourcesData,
  tableOrder: [...ERP_TABLES, ...SUPPORT_TABLES],
  buildSemanticModel: buildTwoSourcesModel,
};
