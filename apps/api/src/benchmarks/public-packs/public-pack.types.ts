/**
 * Shapes of an optional public pack (BM.21, #258; docs/specs/BENCHMARKS.md §4.6).
 *
 * A public pack is a published text-to-SQL set that Knecta does not ship:
 * its licence is share-alike or unclear, so an administrator downloads it
 * from the publisher's own location, by an explicit action, after the page
 * has shown the source, the licence and the size. An adapter describes where
 * the files are, how big they are and what their SHA-256 must be, and turns
 * the verified files into questions with gold SQL, column descriptions and
 * plain `pg_dump` scripts that load into the pack's own PostgreSQL database.
 *
 * Nothing here downloads at build or start time.
 */
import type { GradingRuleName } from '../grading/pack-rules';

/** A file fetched from the publisher's official location. */
export interface PublicPackArtifact {
  /** Stable id within the pack, e.g. `archive`; also names the checksum override. */
  id: string;
  /** Name of the file in the pack's download folder. */
  fileName: string;
  /** The publisher's official download address. */
  url: string;
  /** Exact size in bytes, as verified (the download refuses more). */
  sizeBytes: number;
  /** Pinned SHA-256 (hex) of this pack version; null when it could not be verified. */
  sha256: string | null;
  description: string;
}

/**
 * A file the administrator obtains from the publisher and places in the
 * pack folder (it cannot be downloaded automatically, e.g. LiveSQLBench's
 * withheld gold SQL). Its checksum cannot be pinned; it is recorded.
 */
export interface PublicPackSuppliedFile {
  id: string;
  fileName: string;
  description: string;
  /** How to obtain it, shown before install. */
  howToObtain: string;
}

export interface PublicPackLicence {
  /** SPDX-style name, e.g. `CC-BY-SA-4.0`. */
  name: string;
  url: string;
  /** What the publisher's pages say, including any conflict between them. */
  note: string;
}

export interface PublicPackSource {
  publisher: string;
  homepage: string;
  licence: PublicPackLicence;
  /** Date (YYYY-MM-DD) the location, licence, sizes and checksums were verified. */
  verifiedOn: string;
}

export type PublicPackDifficulty = 'simple' | 'moderate' | 'challenging';

/** One question of a pack, before conversion to a Knecta benchmark question. */
export interface PublicPackQuestion {
  /** The pack's own id (BIRD `question_id`, LiveSQLBench `instance_id`). */
  sourceId: string;
  /** The pack database the question is about (BIRD `db_id`). */
  database: string;
  question: string;
  /** Per-question hint (BIRD `evidence`, LiveSQLBench knowledge); null when none. */
  hint: string | null;
  /** Gold SQL, as it runs on the loaded pack database. */
  goldSql: string;
  difficulty: PublicPackDifficulty;
  /** The pack's rule compares rows in order for this question. */
  orderMatters?: boolean;
}

/** A question the adapter left out, and why (e.g. a write task). */
export interface ExcludedQuestion {
  sourceId: string;
  reason: string;
}

/** A column description that ships with the pack, written as a column comment. */
export interface ColumnDescription {
  /** Table name as loaded (after any prefixing). */
  table: string;
  column: string;
  description: string;
}

/** One plain `pg_dump` script to load. */
export interface DumpSource {
  /** Label for progress and errors (never data). */
  label: string;
  /** Prefix for object names, so packs whose databases share names can share a schema. */
  namePrefix: string;
  lines(): AsyncIterable<string>;
}

/** What an adapter reads from the verified files. */
export interface OpenedPublicPack {
  questions: PublicPackQuestion[];
  excluded: ExcludedQuestion[];
  columnDescriptions: ColumnDescription[];
  /** Dumps in load order. */
  dumps: DumpSource[];
  /** Release resources (open archives). */
  close(): Promise<void>;
}

export interface PublicPackSampling {
  /** Default sample size; the administrator can choose all questions instead. */
  defaultSize: number;
  /** What the sample is stratified by. */
  strata: 'difficulty';
}

export interface PublicPackAdapter {
  /** Suite key, e.g. `bird-minidev`. */
  key: string;
  /** Raised when the files, the conversion or the grading rule change. */
  version: number;
  title: string;
  description: string;
  source: PublicPackSource;
  artifacts: PublicPackArtifact[];
  suppliedFiles: PublicPackSuppliedFile[];
  /** Schema the pack loads into, in its own database. */
  schemaName: string;
  /** Database `<BENCHMARK_DB_NAME>_<databaseSuffix>`. */
  databaseSuffix: string;
  /** Question ids are `<questionIdPrefix>_<sourceId>`. */
  questionIdPrefix: string;
  gradingRule: GradingRuleName;
  /** Whether the pack has per-question hints, and what they are. */
  hints: { available: boolean; description: string };
  sampling: PublicPackSampling | null;
  /** Expected numbers once loaded (shown before download). */
  expected: { questions: number; usableQuestions: number; databases: number; tables: number };
  /** Read the verified files: `files` maps artifact and supplied-file ids to paths. */
  open(files: Record<string, string>): Promise<OpenedPublicPack>;
}
