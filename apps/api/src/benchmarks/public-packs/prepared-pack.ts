/**
 * A public pack after install: its questions in Knecta's question format, the
 * sample, the exclusions, the checksums of the files it came from and the
 * DDL for the control arm (BM.21, #258). Stored as `prepared.json` in the
 * pack folder and turned into a registered suite (`toLoadedSuite`), so the
 * runner, the trial executor and generated semantics treat it as any suite.
 */
import * as fs from 'fs';
import * as path from 'path';
import { countByCategory, validateQuestions, type BenchmarkQuestion } from '../suites/questions';
import { buildSchemaDump } from '../control/schema-dump';
import type { BenchmarkPackManifest, LoadedSuite } from '../suites/suite.types';
import type { GradingRuleName } from '../grading/pack-rules';
import type { ExcludedQuestion, PublicPackAdapter, PublicPackQuestion } from './public-pack.types';
import { stratifiedSample } from './sample';

export const PREPARED_FORMAT = 1;
/** Seed of the stratified sample: fixed, so every deployment draws the same questions. */
export const SAMPLE_SEED = 20261221;

export interface PreparedPack {
  format: typeof PREPARED_FORMAT;
  key: string;
  version: number;
  title: string;
  description: string;
  schemaName: string;
  gradingRule: GradingRuleName;
  hintsAvailable: boolean;
  source: { publisher: string; homepage: string; licence: string };
  files: Array<{ id: string; fileName: string; sha256: string; checksum: 'pinned' | 'override' | 'supplied' }>;
  /** Questions in the pack before exclusions and sampling. */
  sourceQuestions: number;
  sampleSize: number | null;
  sampleSeed: number | null;
  questions: BenchmarkQuestion[];
  excluded: ExcludedQuestion[];
  tables: string[];
  rows: number;
  databases: number;
  schemaSql: string;
  preparedAt: string;
}

/** `bird_1471`: lower case letters, digits and underscores only. */
export function questionId(prefix: string, sourceId: string): string {
  return `${prefix}_${sourceId.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`.replace(/_+$/, '');
}

export function toBenchmarkQuestion(adapter: Pick<PublicPackAdapter, 'questionIdPrefix'>, q: PublicPackQuestion): BenchmarkQuestion {
  return {
    id: questionId(adapter.questionIdPrefix, q.sourceId),
    question: q.question,
    category: `difficulty_${q.difficulty}`,
    referenceSql: q.goldSql,
    ...(q.orderMatters ? { orderMatters: true } : {}),
    ...(q.hint ? { hint: q.hint } : {}),
  };
}

/**
 * Questions to install: exclusions removed, then the stratified sample (by
 * difficulty) when `sampleSize` is set and smaller than what is left.
 */
export function selectPackQuestions(
  adapter: Pick<PublicPackAdapter, 'questionIdPrefix'>,
  questions: readonly PublicPackQuestion[],
  sampleSize: number | null,
): { questions: BenchmarkQuestion[]; excluded: ExcludedQuestion[]; sampled: boolean } {
  const excluded: ExcludedQuestion[] = [];
  const usable = questions.filter((q) => {
    if (q.goldSql.trim().length < 10) {
      excluded.push({ sourceId: q.sourceId, reason: 'gold SQL too short to be a query' });
      return false;
    }
    return true;
  });
  const sampled = sampleSize !== null && sampleSize < usable.length;
  const chosen = sampled ? stratifiedSample(usable, (q) => q.difficulty, sampleSize, SAMPLE_SEED) : usable;
  return { questions: validateQuestions({ questions: chosen.map((q) => toBenchmarkQuestion(adapter, q)) }), excluded, sampled };
}

export function preparedPath(dir: string): string {
  return path.join(dir, 'prepared.json');
}

export function writePrepared(dir: string, prepared: PreparedPack): void {
  fs.mkdirSync(dir, { recursive: true });
  const file = preparedPath(dir);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(prepared, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}

export function readPrepared(dir: string): PreparedPack | null {
  const file = preparedPath(dir);
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as PreparedPack;
  if (parsed.format !== PREPARED_FORMAT) return null;
  return parsed;
}

function schemaDumpOf(prepared: PreparedPack): string {
  try {
    return buildSchemaDump(prepared.schemaSql);
  } catch {
    return `# Schema dump unavailable for public pack ${prepared.key}: its DDL could not be parsed.\n`;
  }
}

/** The registered suite of an installed public pack. */
export function toLoadedSuite(prepared: PreparedPack, dir: string, databaseSuffix: string): LoadedSuite {
  const questions = validateQuestions({ questions: prepared.questions });
  const referenceSql: Record<string, string> = {};
  for (const q of questions) if (q.referenceSql) referenceSql[q.id] = q.referenceSql.trim();
  const categories = countByCategory(questions);
  const usedCategories = Object.values(categories).filter((n) => n > 0).length;
  const schemaDump = schemaDumpOf(prepared);
  const manifest: BenchmarkPackManifest = {
    key: prepared.key,
    version: prepared.version,
    title: prepared.title,
    description: prepared.description,
    schemaName: prepared.schemaName,
    counts: {
      questions: questions.length,
      categories: usedCategories,
      verifiedQueries: 0,
      valuePhrases: 0,
      tables: prepared.tables.length,
      rows: prepared.rows,
      datasets: 0,
      relationships: 0,
      metrics: 0,
    },
    changelog: [{ version: prepared.version, date: prepared.preparedAt.slice(0, 10), changes: `Downloaded public pack ${prepared.key} v${prepared.version}.` }],
    // Content is the publisher's: the file checksums stand for the fingerprint
    fingerprint: `files:${prepared.files.map((f) => `${f.id}=${f.sha256}`).join(',')}`,
    dir,
    files: {
      schema: 'prepared.json',
      questions: 'prepared.json',
      verifiedQueries: 'prepared.json',
      valuePhrases: 'prepared.json',
      schemaDump: 'prepared.json',
    },
    databaseSuffix,
    buildData: () => {
      throw new Error(`Public pack ${prepared.key}: its data is loaded from the publisher's files by the public pack install`);
    },
    tableOrder: prepared.tables,
    buildSemanticModel: () => {
      throw new Error(`Public pack ${prepared.key} has no gold semantic model: its semantics are generated`);
    },
    publicPack: {
      gradingRule: prepared.gradingRule,
      hintsAvailable: prepared.hintsAvailable && questions.some((q) => !!q.hint),
      publisher: prepared.source.publisher,
      homepage: prepared.source.homepage,
      licence: prepared.source.licence,
      sourceQuestions: prepared.sourceQuestions,
      sampleSize: prepared.sampleSize,
    },
  };
  return {
    manifest,
    questions,
    categories,
    referenceSql,
    verifiedQueries: [],
    valuePhrases: [],
    schemaSql: prepared.schemaSql,
    schemaDump,
  };
}
