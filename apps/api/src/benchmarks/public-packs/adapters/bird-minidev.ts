/**
 * BIRD Mini-Dev, PostgreSQL version (BM.21, #258; docs/specs/BENCHMARKS.md §4.4).
 *
 * One archive from the BIRD team's official location (`minidev.zip`): 500
 * questions over 11 databases with gold SQL for PostgreSQL
 * (`mini_dev_postgresql.json`), a plain `pg_dump` of all 75 tables in one
 * database (`MINIDEV_postgresql/BIRD_dev.sql`, about 1 GB unpacked) and a
 * `database_description` CSV per table, written as column comments so the
 * semantic-model agent reads them as source metadata. The per-question
 * `evidence` is the hint. Graded with BIRD's own EX rule.
 *
 * Facts below were verified on 2026-12-21 (see BENCHMARKS.md §4.4).
 */
import type { ColumnDescription, ExcludedQuestion, OpenedPublicPack, PublicPackAdapter, PublicPackDifficulty, PublicPackQuestion } from '../public-pack.types';
import { ZipReader } from '../zip-reader';
import { parseCsv } from './csv';

const ROOT = 'minidev/MINIDEV';
export const BIRD_QUESTIONS_FILE = `${ROOT}/mini_dev_postgresql.json`;
export const BIRD_DUMP_FILE = 'minidev/MINIDEV_postgresql/BIRD_dev.sql';
const DESCRIPTION = /^minidev\/MINIDEV\/dev_databases\/([^/]+)\/database_description\/([^/]+)\.csv$/;

interface BirdRow {
  question_id: number | string;
  db_id: string;
  question: string;
  evidence?: string | null;
  SQL: string;
  difficulty: string;
}

const DIFFICULTIES: readonly PublicPackDifficulty[] = ['simple', 'moderate', 'challenging'];

export function parseBirdQuestions(text: string): PublicPackQuestion[] {
  const rows = JSON.parse(text) as BirdRow[];
  if (!Array.isArray(rows)) throw new Error(`${BIRD_QUESTIONS_FILE} is not a JSON array`);
  return rows.map((r, i) => {
    const difficulty = String(r.difficulty ?? '').toLowerCase() as PublicPackDifficulty;
    if (r.question_id === undefined || !r.db_id || !r.question || !r.SQL || !DIFFICULTIES.includes(difficulty)) {
      throw new Error(`${BIRD_QUESTIONS_FILE}: entry ${i} lacks question_id, db_id, question, SQL or a known difficulty`);
    }
    const evidence = (r.evidence ?? '').trim();
    return {
      sourceId: String(r.question_id),
      database: r.db_id,
      question: r.question.trim(),
      hint: evidence || null,
      goldSql: r.SQL.trim(),
      difficulty,
    };
  });
}

/**
 * BIRD Mini-Dev repeats some entries: on 2026-12-21 the PostgreSQL file had
 * 500 entries but 498 distinct `question_id`s (137 and 138 appear twice,
 * identical). An exact repeat is dropped and recorded as excluded; a repeat
 * that differs keeps its question under the id `<id>_<n>`.
 */
export function dedupeBirdQuestions(questions: readonly PublicPackQuestion[]): { questions: PublicPackQuestion[]; excluded: ExcludedQuestion[] } {
  const seen = new Map<string, PublicPackQuestion[]>();
  const kept: PublicPackQuestion[] = [];
  const excluded: ExcludedQuestion[] = [];
  for (const q of questions) {
    const earlier = seen.get(q.sourceId) ?? [];
    if (earlier.some((e) => JSON.stringify(e) === JSON.stringify(q))) {
      excluded.push({ sourceId: q.sourceId, reason: 'repeats an earlier entry with the same question_id' });
      continue;
    }
    const sourceId = earlier.length === 0 ? q.sourceId : `${q.sourceId}_${earlier.length + 1}`;
    earlier.push(q);
    seen.set(q.sourceId, earlier);
    kept.push({ ...q, sourceId });
  }
  return { questions: kept, excluded };
}

/** `database_description/<table>.csv` → one description per column (column names as BIRD writes them). */
export function parseBirdDescriptions(table: string, csv: string): ColumnDescription[] {
  const rows = parseCsv(csv);
  const header = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
  const col = (row: string[], name: string) => (row[header.indexOf(name)] ?? '').trim();
  const out: ColumnDescription[] = [];
  for (const row of rows) {
    const column = col(row, 'original_column_name');
    if (!column) continue;
    const parts = [
      col(row, 'column_name') && col(row, 'column_name') !== column ? `Full name: ${col(row, 'column_name')}.` : '',
      col(row, 'column_description'),
      col(row, 'value_description') ? `Values: ${col(row, 'value_description')}` : '',
    ].filter(Boolean);
    const description = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (description) out.push({ table: table.toLowerCase(), column, description: description.slice(0, 2000) });
  }
  return out;
}

export const BIRD_MINIDEV_PACK: PublicPackAdapter = {
  key: 'bird-minidev',
  version: 1,
  title: 'BIRD Mini-Dev (PostgreSQL)',
  description:
    'The BIRD team\'s 500-question development subset over 11 databases (finance, sports, medicine, schools and more), in its PostgreSQL version. ' +
    'Questions are written by crowd workers with expert hints and gold SQL; graded with BIRD\'s execution accuracy. Public and known to have annotation errors: a reference point, not the headline.',
  source: {
    publisher: 'BIRD team (HKU and Alibaba DAMO)',
    homepage: 'https://github.com/bird-bench/mini_dev',
    licence: {
      name: 'CC-BY-SA-4.0',
      url: 'https://creativecommons.org/licenses/by-sa/4.0/',
      note: 'The repository shows a CC BY-SA 4.0 badge; share-alike, so Knecta does not ship the data.',
    },
    verifiedOn: '2026-12-21',
  },
  artifacts: [
    {
      id: 'archive',
      fileName: 'minidev.zip',
      url: 'https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip',
      sizeBytes: 800_943_648,
      sha256: 'cc48ba16838204e4e214512030cb572eeb5f7bcdd999bae4b9b6ff12ec13b92f',
      description: 'Mini-Dev archive (SQLite, MySQL and PostgreSQL versions; the PostgreSQL dump and questions are used)',
    },
  ],
  suppliedFiles: [],
  schemaName: 'bird',
  databaseSuffix: 'bird',
  questionIdPrefix: 'bird',
  gradingRule: 'bird_ex',
  hints: { available: true, description: "BIRD's per-question evidence (expert-written external knowledge)." },
  sampling: { defaultSize: 150, strata: 'difficulty' },
  expected: { questions: 500, usableQuestions: 498, databases: 11, tables: 75 },

  async open(files: Record<string, string>): Promise<OpenedPublicPack> {
    const zip = ZipReader.open(files.archive);
    const { questions, excluded } = dedupeBirdQuestions(parseBirdQuestions(await zip.readText(BIRD_QUESTIONS_FILE)));
    if (!zip.find(BIRD_DUMP_FILE)) throw new Error(`The archive has no ${BIRD_DUMP_FILE}`);
    const columnDescriptions: ColumnDescription[] = [];
    for (const entry of zip.files()) {
      const m = DESCRIPTION.exec(entry.name);
      if (m) columnDescriptions.push(...parseBirdDescriptions(m[2], await zip.readText(entry.name)));
    }
    return {
      questions,
      excluded,
      columnDescriptions,
      dumps: [{ label: 'BIRD_dev.sql', namePrefix: '', lines: () => zip.lines(BIRD_DUMP_FILE) }],
      close: async () => undefined,
    };
  },
};
