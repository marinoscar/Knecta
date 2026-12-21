/**
 * LiveSQLBench Base-Lite, read-only tasks only (BM.21, #258;
 * docs/specs/BENCHMARKS.md §4.6).
 *
 * The publisher splits the set three ways (verified 2026-12-21):
 *
 * - the task file `livesqlbench_data.jsonl` and, per database, the column
 *   meanings and the hierarchical knowledge base, on Hugging Face (pinned to
 *   one dataset revision, so the bytes cannot change under a version);
 * - the PostgreSQL dumps (`livesqlbench-base-lite-dumps.zip`) on Google Drive;
 * - the gold SQL (`sol_sql`) and the knowledge ids each task needs
 *   (`external_knowledge`), withheld against crawling: the publisher sends
 *   them by e-mail on request. The administrator places that file in the
 *   pack folder as `livesqlbench-gt.jsonl`; it cannot be downloaded, so its
 *   checksum is recorded, not pinned.
 *
 * Only the 180 `Query` (SELECT-only) tasks are used; the 90 `Management`
 * tasks write to the database and are excluded with that reason. The 18
 * databases share table names (`users`, `enum_definitions`, ...), so they
 * load into one schema with a `<database>__` prefix on every object, and each
 * task's gold SQL is rewritten to its database's prefixed names. The column
 * meanings become column comments (source metadata for generation); the
 * knowledge entries a task names are its hint.
 */
import * as fs from 'fs';
import type {
  ColumnDescription,
  DumpSource,
  ExcludedQuestion,
  OpenedPublicPack,
  PublicPackAdapter,
  PublicPackArtifact,
  PublicPackDifficulty,
  PublicPackQuestion,
} from '../public-pack.types';
import { ZipReader } from '../zip-reader';
import { renameObjectsInSql } from '../gold-sql-rewrite';
import { prefixedName } from '../pg-dump';

const HF_REVISION = '507d7d98f477b9d6a990628ea021bd2501cfd6e2';
const HF_BASE = `https://huggingface.co/datasets/birdsql/livesqlbench-base-lite/resolve/${HF_REVISION}`;
const DUMPS_ROOT = 'livesqlbench-base-lite-dumps';

/** Per database: [column meanings sha256, size, knowledge base sha256, size], verified 2026-12-21. */
const DATABASE_FILES: Record<string, [string, number, string, number]> = {
  alien: ['75b578cec2d43fd0f61f622c5301946a58aa20de7007a8957f17a8bf935e520a', 26120, '3e7980042fd8f6967af782c6ad2a298eea7837dee59c814f0acf0c8e74aca00e', 25366],
  archeology: ['a2b818d1b40c62be6cae28a7c008b8efd3470f6df08c2a16f8e35387da1a5e7d', 26827, 'b64c434aee78fc682d3db8017c8614a3d6f47bd11181dfdbf6c4c38b343262c5', 27888],
  credit: ['70be7a3967e21e948bf7510b8c0536e9fd88f6043c40c9b8b45da777642f69e8', 15799, '82344a5a9d963493eb83a2ea86bdcfec86acb1fa30e2e96e4c9e81a0e3a51afe', 19867],
  cross_db: ['f1401b14f70c692f20a1df423aa8539c8a083015dac26771d7ed6273f8c71c2b', 18301, '6dd80fad129c03d83ca1e57097b12b41efddcd5937603b4f6d052d1a04995c7a', 23124],
  crypto: ['cf0573b3ec6a39719e1088678fcd1583f92f1b254fa69f66505ceebc99d31b70', 15511, '9e44290dc8903a04f048b0e44daafddd854753253a6813d582c27003ead87e84', 23165],
  cybermarket: ['f5fae02b8c2d610cb0417138755cfb6ec9632cd5067c3bf1243f9015cd64df43', 19175, 'b4a5dc174b6abc19ef0e5efdc0c55a8aad46d57efef2c987a1f7ec7c43f06f18', 27442],
  disaster: ['85db12fa405ba3b97784518092d90612476f2874f5aad9dcc24e836f782bd7e9', 20558, 'a6d26857dd67678d0c7a552f8ebe57738ac40f4eda1bb426e20f6b2be329f4bf', 22815],
  fake: ['3376e7207b8aaeb9445558ad9ac93ad9c720b07d62bf3830af036bcb755337dc', 16911, '94bc895e90ebf949a52e91bb09c39b4cd5cc67a400d8cddd3c109c6ca79d441f', 26260],
  gaming: ['2c81d6cc2570161b0fcb35df5b6342a3f2d4ede72c08322ec19619c4fc0440d8', 20155, '3edc78653d8cc14711c89fd0bea1e4099cf23c9ac2033976170e0cdc48315482', 26812],
  insider: ['59e2f7fd0c2dbaf3fa149bf8a1fd76b42b6daec67050b59df37b3566493d56b4', 15364, 'eeb7821a7eb2ad405cb3ce360b159a26fcc8886ac509855d62a33d213fdb8b97', 30663],
  mental: ['f5382adb48eab389bedb2774816f986d4d605a3b6ad424f7c7343ff24abf3ebd', 16069, '27bc07ca16587061aaa72a8d3607353ea11a78e05d11ec632756a8c2a85a3c2f', 27374],
  museum: ['19037b28cc6a982f5fba0ba3b5a9b40f1d4faa067b9de9f0ea5a263e3add8f04', 26515, 'd1d9b4c3a5522c59cc57463dd1e92fb52c71112b4054ea4b8dcd9cbed021cbeb', 22491],
  news: ['37484aa45d659fcc3c7e73ec89816fb72ee9e13f19af739d070fba31915d22ef', 14813, 'f40ebb30a9ad3b044d09d791eb497d9a7a014030e6ac5438f28f4f0a65267988', 23700],
  polar: ['0fec5b0fc5b6aef05a6288a30c5ca1fc4bc11ab7da6edc826dd9bd8ea2d312a0', 27200, 'd980e657893f43c3e622add7c21ad5dc56ab485c3987b8531fa5508db8c9abbc', 26594],
  robot: ['902a04bec3ef195b74754e6eab04b7ba5ae1f350b45f206ed2ff0801eab7f69c', 17256, 'e7eb914cb32dff87117bf1d8182631986c387954f6a1059f747ddacdbeaa6579', 21938],
  solar: ['02ac182f79550cc0047165a080fe35bde0e9bf32264ac49a98d8ebe419d96fbf', 12626, 'df5aa052c51b74bcde21ea1935ee7c432abd893077c5b6f00220ea1ba1eee995', 22181],
  vaccine: ['46de27c703c754f2cfb8c83598e381ebd21ae40d3e1882f30de12084067de4b9', 16876, 'f843e9b10de2c5c2b63963b7c1e65087b6512006536d86e4c6b20b3ea1c2bf97', 18713],
  virtual: ['d2ff435c893e031b67a9f608a08b3fa376bf6363a0c7ac6bb6e356c35b6367a0', 20557, 'f4967a884d1130cbc7da4d7de8e108a8498d2f8eb6d91e94cae7df820b6afec9', 26954],
};
export const LIVESQLBENCH_DATABASES = Object.keys(DATABASE_FILES);

/** Object-name prefix of a database (`alien__`). */
export const livesqlPrefix = (db: string) => `${db}__`;

function databaseArtifacts(): PublicPackArtifact[] {
  return Object.entries(DATABASE_FILES).flatMap(([db, [meaningSha, meaningSize, kbSha, kbSize]]) => [
    {
      id: `${db}-columns`,
      fileName: `${db}_column_meaning_base.json`,
      url: `${HF_BASE}/${db}/${db}_column_meaning_base.json`,
      sizeBytes: meaningSize,
      sha256: meaningSha,
      description: `Column meanings of ${db}`,
    },
    {
      id: `${db}-kb`,
      fileName: `${db}_kb.jsonl`,
      url: `${HF_BASE}/${db}/${db}_kb.jsonl`,
      sizeBytes: kbSize,
      sha256: kbSha,
      description: `Knowledge base of ${db}`,
    },
  ]);
}

interface TaskRow {
  instance_id: string;
  selected_database: string;
  query: string;
  category: string;
  difficulty_tier?: string;
  preprocess_sql?: unknown[];
  conditions?: { order?: boolean };
  sol_sql?: string[] | string;
  external_knowledge?: Array<number | string>;
}

interface KnowledgeEntry {
  id: number;
  knowledge: string;
  description?: string;
  definition?: string;
}

function parseJsonl<T>(text: string, source: string): T[] {
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) return JSON.parse(trimmed) as T[];
  return trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as T;
      } catch {
        throw new Error(`${source}: line ${i + 1} is not JSON`);
      }
    });
}

const READ_ONLY_SQL = /^\s*(?:with|select)\b/i;

/**
 * Tasks → questions. `gold` maps instance ids to the publisher's withheld
 * fields. Management tasks, tasks without gold SQL, tasks with setup SQL and
 * gold SQL that is not one read-only statement are excluded with the reason.
 */
export function buildLiveSqlQuestions(
  tasks: TaskRow[],
  gold: Map<string, Pick<TaskRow, 'sol_sql' | 'external_knowledge'>>,
  knowledge: Map<string, Map<string, KnowledgeEntry>>,
  renames: Map<string, Map<string, string>>,
): { questions: PublicPackQuestion[]; excluded: ExcludedQuestion[] } {
  const questions: PublicPackQuestion[] = [];
  const excluded: ExcludedQuestion[] = [];
  for (const t of tasks) {
    const sourceId = String(t.instance_id);
    if (t.category !== 'Query') {
      excluded.push({ sourceId, reason: `write task (${t.category}): only read-only tasks are used` });
      continue;
    }
    if (Array.isArray(t.preprocess_sql) && t.preprocess_sql.length > 0) {
      excluded.push({ sourceId, reason: 'needs setup SQL before it runs' });
      continue;
    }
    const g = gold.get(sourceId);
    const sol = g?.sol_sql;
    const statements = (Array.isArray(sol) ? sol : sol ? [sol] : []).map((s) => String(s).trim().replace(/;\s*$/, '')).filter(Boolean);
    if (statements.length === 0) {
      excluded.push({ sourceId, reason: 'no gold SQL in the ground-truth file' });
      continue;
    }
    if (statements.length > 1 || !READ_ONLY_SQL.test(statements[0])) {
      excluded.push({ sourceId, reason: 'gold SQL is not one read-only statement' });
      continue;
    }
    const db = t.selected_database;
    const kb = knowledge.get(db);
    const hint =
      (g?.external_knowledge ?? [])
        .map((id) => kb?.get(String(id)))
        .filter((k): k is KnowledgeEntry => !!k)
        .map((k) => `${k.knowledge}: ${[k.description, k.definition].filter(Boolean).join(' ')}`.trim())
        .join('\n') || null;
    const tier = String(t.difficulty_tier ?? '').toLowerCase();
    const difficulty: PublicPackDifficulty = tier === 'simple' || tier === 'challenging' ? tier : 'moderate';
    questions.push({
      sourceId,
      database: db,
      question: t.query.trim(),
      hint,
      goldSql: renameObjectsInSql(statements[0], renames.get(db) ?? new Map()),
      difficulty,
      orderMatters: t.conditions?.order === true,
    });
  }
  return { questions, excluded };
}

/** `"db|Table|Column": meaning` → column comments on the prefixed table. */
export function parseColumnMeanings(db: string, json: string): ColumnDescription[] {
  const map = JSON.parse(json) as Record<string, unknown>;
  const out: ColumnDescription[] = [];
  for (const [k, v] of Object.entries(map)) {
    const [, table, column] = k.split('|');
    if (!table || !column) continue;
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    out.push({ table: prefixedName(livesqlPrefix(db), table), column, description: text.replace(/\s+/g, ' ').trim().slice(0, 2000) });
  }
  return out;
}

export const LIVESQLBENCH_GT_FILE = 'livesqlbench-gt.jsonl';

export const LIVESQLBENCH_PACK: PublicPackAdapter = {
  key: 'livesqlbench-base-lite',
  version: 1,
  title: 'LiveSQLBench Base-Lite (read-only tasks)',
  description:
    'The BIRD team\'s LiveSQLBench Base-Lite: 18 end-user databases with a knowledge base each. Knecta uses the 180 SELECT-only tasks and leaves out the 90 that write. ' +
    'The gold SQL is withheld by the publisher and sent by e-mail on request; place it in the pack folder before installing.',
  source: {
    publisher: 'BIRD team (HKU) and Google Cloud',
    homepage: 'https://huggingface.co/datasets/birdsql/livesqlbench-base-lite',
    licence: {
      name: 'CC-BY-SA-4.0 (stated inconsistently)',
      url: 'https://creativecommons.org/licenses/by-sa/4.0/',
      note: 'The Hugging Face metadata says CC BY 4.0, the dataset page and the GitHub repository show CC BY-SA 4.0; treated as share-alike, so Knecta does not ship it.',
    },
    verifiedOn: '2026-12-21',
  },
  artifacts: [
    {
      id: 'tasks',
      fileName: 'livesqlbench_data.jsonl',
      url: `${HF_BASE}/livesqlbench_data.jsonl`,
      sizeBytes: 177_458,
      sha256: 'f2b2cd4402450f3bde1961e8f92f24100cc2ac6e908ef9a80b996d265c3a7884',
      description: 'Task file: 270 tasks, gold SQL withheld',
    },
    {
      id: 'dumps',
      fileName: 'livesqlbench-base-lite-dumps.zip',
      url: 'https://drive.usercontent.google.com/download?id=1QIGQlRKbkqApAOrQXPqFJgUg8rQ7HRRZ&export=download&confirm=t',
      sizeBytes: 29_986_540,
      sha256: 'fb1aa1f4108284e5d3af8d72b8e25c36b028832d3c525d500f9a4299e6370b44',
      description: 'PostgreSQL dumps of the 18 databases (Google Drive)',
    },
    ...databaseArtifacts(),
  ],
  suppliedFiles: [
    {
      id: 'gold',
      fileName: LIVESQLBENCH_GT_FILE,
      description: 'Ground truth: sol_sql and external_knowledge per instance_id (JSON lines)',
      howToObtain:
        'E-mail bird.bench25@gmail.com with the subject "[livesqlbench-base-lite GT&Test Cases]"; an automatic reply sends the file. Save it in the pack folder under this name.',
    },
  ],
  schemaName: 'livesql',
  databaseSuffix: 'livesql',
  questionIdPrefix: 'livesql',
  gradingRule: 'livesqlbench_soft_ex',
  hints: { available: true, description: 'The knowledge-base entries each task names (its external_knowledge).' },
  sampling: null,
  expected: { questions: 270, usableQuestions: 180, databases: 18, tables: 175 },

  async open(files: Record<string, string>): Promise<OpenedPublicPack> {
    const tasks = parseJsonl<TaskRow>(fs.readFileSync(files.tasks, 'utf8'), 'livesqlbench_data.jsonl');
    const goldRows = parseJsonl<TaskRow>(fs.readFileSync(files.gold, 'utf8'), LIVESQLBENCH_GT_FILE);
    const gold = new Map(goldRows.map((r) => [String(r.instance_id), r]));

    const zip = ZipReader.open(files.dumps);
    const knowledge = new Map<string, Map<string, KnowledgeEntry>>();
    const renames = new Map<string, Map<string, string>>();
    const columnDescriptions: ColumnDescription[] = [];
    const dumps: DumpSource[] = [];

    for (const db of LIVESQLBENCH_DATABASES) {
      const prefix = livesqlPrefix(db);
      const kb = parseJsonl<KnowledgeEntry>(fs.readFileSync(files[`${db}-kb`], 'utf8'), `${db}_kb.jsonl`);
      knowledge.set(db, new Map(kb.map((k) => [String(k.id), k])));
      columnDescriptions.push(...parseColumnMeanings(db, fs.readFileSync(files[`${db}-columns`], 'utf8')));

      const order = (await zip.readText(`${DUMPS_ROOT}/${db}_table_orders.txt`)).split(/\s+/).filter(Boolean);
      const full = `${DUMPS_ROOT}/${db}_template/${db}_full.sql`;
      const files_ = zip.find(full) ? [full] : order.map((t) => `${DUMPS_ROOT}/${db}_template/${t}.sql`);
      const rename = new Map<string, string>();
      for (const t of order) rename.set(t.toLowerCase(), prefixedName(prefix, t));
      for (const f of files_) {
        const text = await zip.readText(f);
        for (const m of text.matchAll(/^CREATE TYPE public\.("(?:[^"]|"")+"|\w+)/gm)) {
          const name = m[1].startsWith('"') ? m[1].slice(1, -1) : m[1].toLowerCase();
          rename.set(name, prefixedName(prefix, m[1]));
        }
        dumps.push({ label: f.split('/').pop()!, namePrefix: prefix, lines: () => zip.lines(f) });
      }
      renames.set(db, rename);
    }
    const { questions, excluded } = buildLiveSqlQuestions(tasks, gold, knowledge, renames);
    return { questions, excluded, columnDescriptions, dumps, close: async () => undefined };
  },
};
