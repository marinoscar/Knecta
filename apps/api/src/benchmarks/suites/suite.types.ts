/**
 * Shapes of a benchmark suite pack and of a loaded suite (BM.3, #240;
 * docs/specs/BENCHMARKS.md §4.1).
 */
import type { OSISemanticModel } from '../../semantic-models/agent/osi/types';
import type { BenchmarkQuestion, Category } from './questions';
import type { BenchmarkVerifiedQuery } from './verified-queries';
import type { BenchmarkValuePhrase } from './value-phrases';
import type { GradingRuleName } from '../grading/pack-rules';
import type { SuiteBusinessLayer } from './business-layer';

/** One table of a pack's seeded data: rows in the column order of `schema.sql`. */
export interface PackTableData {
  name: string;
  columns: string[];
  rows: Array<Array<string | number | boolean | null>>;
}

export interface PackChangelogEntry {
  version: number;
  date: string; // YYYY-MM-DD
  changes: string;
}

export interface PackCounts {
  questions: number;
  categories: number;
  verifiedQueries: number;
  valuePhrases: number;
  tables: number;
  rows: number;
  datasets: number;
  relationships: number;
  metrics: number;
}

/** One connection of a pack whose model reads several (#649). */
export interface PackSource {
  /** Key of the source in the semantic model (`source_key` of its datasets). */
  key: string;
  title: string;
  /** Schema of its tables; the pack's DDL creates it on this source's database only. */
  schemaName: string;
  /** Its database is `<suite database>_<databaseSuffix>`; absent on the first source, which has the suite database. */
  databaseSuffix?: string;
  /** Its tables, parents before children. A table name is unique within the pack. */
  tables: readonly string[];
}

/**
 * A built-in suite pack. Its non-TypeScript files sit beside `pack.ts` and are
 * read from `dir` (the pack's `__dirname`, in `src` or in `dist`).
 */
export interface BenchmarkPackManifest {
  /** Suite key, stable forever, e.g. `knecta-fixture`. */
  key: string;
  /**
   * Raised by any change that can change a result: a question, a reference
   * answer, the data or the grading rule. Two benchmarks are compared only on
   * the same key and version.
   */
  version: number;
  title: string;
  description: string;
  /** Warehouse schema the pack's DDL creates and its reference SQL reads. */
  schemaName: string;
  counts: PackCounts;
  changelog: PackChangelogEntry[];
  /**
   * `computePackFingerprint` of this version. A unit test fails when the
   * computed value differs, so a content change cannot ship without a new
   * version (raise `version`, add a changelog line, store the new value).
   */
  fingerprint: string;
  /** Directory holding the pack's files. */
  dir: string;
  files: {
    schema: string;
    questions: string;
    verifiedQueries: string;
    valuePhrases: string;
    /**
     * Frozen schema dump for the schema-only control arm (BM.18,
     * `control/schema-dump.ts`): tables, columns, types and declared keys.
     */
    schemaDump: string;
  };
  /**
   * A generated pack (BM.22, the scale pack) builds the text of its files in
   * memory, deterministically from code: nothing is read from `dir`, and
   * `files` only names them. Absent for a pack whose files sit beside `pack.ts`.
   */
  buildFiles?(): Record<keyof BenchmarkPackManifest['files'], string>;
  /**
   * DA4.17 (#350): a curated business layer (Ossie ontology and mapping
   * documents beside `pack.ts`). The suite install and restore import it in
   * place of the deterministic seed (`business-layer.ts`). Part of the
   * fingerprint. Absent: the suite keeps the seed.
   */
  businessLayer?: { ontology: string; mapping: string };
  /**
   * The suite database is `<BENCHMARK_DB_NAME>_<databaseSuffix>` (and its login
   * `<that>_ro`), so two installed suites never share a database or a login.
   * Absent: the database is `BENCHMARK_DB_NAME` itself (the fixture).
   */
  databaseSuffix?: string;
  /**
   * #649: the connections of a pack whose model reads several, first source
   * first, and the relationships between them, which the install proves.
   * Reference SQL is one statement over all schemas; the grader runs it in
   * DuckDB (`grading/across-sources.ts`). Part of the fingerprint. Absent: one
   * connection.
   */
  sources?: { list: readonly PackSource[]; crossingRelationships: readonly string[] };
  /** Deterministic seed data, parents before children. */
  buildData(): Record<string, PackTableData>;
  /** Table names in load order (parents before children). */
  tableOrder: readonly string[];
  /** The hand-written gold semantic model. */
  buildSemanticModel(): OSISemanticModel;
  /**
   * BM.21 (#258): set for a downloaded public pack. It has no gold model
   * (`buildSemanticModel` throws; semantics are generated), its data is loaded
   * by the public pack install, never by reload or restore, and its grading
   * rule may differ from Knecta's.
   */
  publicPack?: PublicPackSuiteInfo;
}

/** What a registered public pack carries (BM.21, #258). */
export interface PublicPackSuiteInfo {
  /** The `rows` check's rule (`grading/pack-rules.ts`). */
  gradingRule: GradingRuleName;
  /** The pack ships per-question hints (`BenchmarkQuestion.hint`). */
  hintsAvailable: boolean;
  publisher: string;
  homepage: string;
  licence: string;
  /** Questions in the pack, before exclusions and sampling. */
  sourceQuestions: number;
  /** Size of the stratified sample installed; null for all questions. */
  sampleSize: number | null;
}

/** What `SuiteRegistry.list` returns for each suite. */
export interface SuiteSummary {
  key: string;
  version: number;
  title: string;
  description: string;
  /** `public` for a downloaded public pack (BM.21). */
  kind: 'built_in' | 'public';
  counts: PackCounts;
  changelog: PackChangelogEntry[];
}

/** A pack with its files read and validated. */
export interface LoadedSuite {
  manifest: BenchmarkPackManifest;
  questions: BenchmarkQuestion[];
  categories: Record<Category, number>;
  /** Reference SQL by question id (questions with `expect` have none). */
  referenceSql: Record<string, string>;
  verifiedQueries: BenchmarkVerifiedQuery[];
  valuePhrases: BenchmarkValuePhrase[];
  schemaSql: string;
  /** The stored schema dump the control arm is given (`files.schemaDump`). */
  schemaDump: string;
  /** DA4.17: the pack's curated business layer, parsed; absent when the pack has none. */
  businessLayer?: SuiteBusinessLayer;
}
