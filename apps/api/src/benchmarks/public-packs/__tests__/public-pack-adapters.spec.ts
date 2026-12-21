/**
 * Public pack adapters against small local stand-in archives (BM.21, #258).
 */
import * as fs from 'fs';
import * as path from 'path';
import { BIRD_MINIDEV_PACK, dedupeBirdQuestions, parseBirdDescriptions } from '../adapters/bird-minidev';
import { buildLiveSqlQuestions, livesqlPrefix, parseColumnMeanings, LIVESQLBENCH_PACK } from '../adapters/livesqlbench-base-lite';
import { parseCsv } from '../adapters/csv';
import { ZipReader } from '../zip-reader';
import { parsePgDump, type DumpItem } from '../pg-dump';
import { selectPackQuestions, toLoadedSuite, type PreparedPack } from '../prepared-pack';
import { PUBLIC_PACKS } from '../adapters';
import { STAND_IN_CSV, buildBirdStandIn, tempDir, writeZip } from './stand-in';

async function collect(items: AsyncIterable<DumpItem>): Promise<DumpItem[]> {
  const out: DumpItem[] = [];
  for await (const i of items) out.push(i);
  return out;
}

describe('ZipReader', () => {
  it('lists entries and streams deflated text, skipping macOS resource forks', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'a.zip');
    const big = 'x'.repeat(200_000) + '\né\n';
    writeZip(file, { 'a/one.txt': 'hello\r\nworld\n', 'a/big.txt': big, '__MACOSX/a/._one.txt': 'junk' });
    const zip = ZipReader.open(file);
    expect(zip.files().map((e) => e.name)).toEqual(['a/one.txt', 'a/big.txt']);
    expect(await zip.readText('a/big.txt')).toBe(big);
    const lines: string[] = [];
    for await (const l of zip.lines('a/one.txt')) lines.push(l);
    expect(lines).toEqual(['hello', 'world']);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a file that is not a ZIP', () => {
    const dir = tempDir();
    const file = path.join(dir, 'not.zip');
    fs.writeFileSync(file, '<html>virus scan warning</html>');
    expect(() => ZipReader.open(file)).toThrow(/not a ZIP archive/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('BIRD Mini-Dev adapter (stand-in archive)', () => {
  let dir: string;
  beforeAll(() => {
    dir = tempDir();
    buildBirdStandIn(dir);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('reads questions with gold SQL, evidence as hint and difficulty', async () => {
    const opened = await BIRD_MINIDEV_PACK.open({ archive: path.join(dir, 'minidev.zip') });
    expect(opened.questions).toHaveLength(3);
    expect(opened.questions[0]).toEqual({
      sourceId: '1471',
      database: 'debit_card_specializing',
      question: 'How many customers pay in EUR?',
      hint: "pay in EUR refers to Currency = 'EUR'",
      goldSql: "SELECT COUNT(*) FROM customers WHERE currency = 'EUR'",
      difficulty: 'simple',
    });
    expect(opened.questions[1].hint).toBeNull();
    expect(opened.questions.map((q) => q.difficulty)).toEqual(['simple', 'moderate', 'challenging']);
    await opened.close();
  });

  it('reads the column descriptions as source metadata', async () => {
    const opened = await BIRD_MINIDEV_PACK.open({ archive: path.join(dir, 'minidev.zip') });
    expect(opened.columnDescriptions).toEqual([
      { table: 'customers', column: 'CustomerID', description: 'identification of the customer' },
      { table: 'customers', column: 'Segment', description: 'Full name: client segment. client segment' },
      { table: 'customers', column: 'Currency', description: 'Currency Values: EUR: euro CZK: Czech koruna' },
    ]);
    await opened.close();
  });

  it('turns the dump into DDL in the pack schema and batched INSERTs', async () => {
    const opened = await BIRD_MINIDEV_PACK.open({ archive: path.join(dir, 'minidev.zip') });
    expect(opened.dumps).toHaveLength(1);
    const items = await collect(parsePgDump(opened.dumps[0].lines(), { schema: 'bird', prefix: '' }, 2));
    const ddl = items.filter((i) => i.kind === 'ddl').map((i) => i.sql);
    expect(ddl.some((s) => /OWNER TO|GRANT|set_config/.test(s))).toBe(false);
    expect(ddl.find((s) => s.startsWith('CREATE TABLE "bird"."customers"'))).toBeDefined();
    expect(ddl.find((s) => s.startsWith('CREATE TABLE "bird"."order"'))).toBeDefined();
    expect(ddl.find((s) => /REFERENCES "bird"\."customers"\(customerid\)/.test(s))).toBeDefined();
    const created = items.filter((i) => i.kind === 'ddl' && i.createsTable).map((i) => (i as any).createsTable);
    expect(created).toEqual(['customers', 'order']);
    const inserts = items.filter((i): i is Extract<DumpItem, { kind: 'insert' }> => i.kind === 'insert');
    // 4 customer rows in batches of 2, 3 order rows → 2 + 2 batches
    expect(inserts.map((i) => i.rows)).toEqual([2, 2, 2, 1]);
    expect(inserts[1].sql).toContain("('4', 'SME', NULL)");
    expect(inserts[2].sql).toContain(`INSERT INTO "bird"."order" (order_id, customerid, "Amount (EUR)", note)`);
    expect(inserts[2].sql).toContain("('10', '1', '12.5', 'it''s a tab:\there')");
    expect(inserts[2].sql).toContain("'line\nbreak'");
    await opened.close();
  });

  it('samples 150 by difficulty by default and installs all when asked', () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      sourceId: String(i),
      database: 'db',
      question: `question ${i}?`,
      hint: null,
      goldSql: 'SELECT 1 AS one',
      difficulty: (i < 148 ? 'simple' : i < 398 ? 'moderate' : 'challenging') as 'simple' | 'moderate' | 'challenging',
    }));
    const sampled = selectPackQuestions(BIRD_MINIDEV_PACK, many, BIRD_MINIDEV_PACK.sampling!.defaultSize);
    expect(sampled.sampled).toBe(true);
    expect(sampled.questions).toHaveLength(150);
    const byCat = (cat: string) => sampled.questions.filter((q) => q.category === cat).length;
    expect([byCat('difficulty_simple'), byCat('difficulty_moderate'), byCat('difficulty_challenging')]).toEqual([44, 75, 31]);
    // Same seed, same sample
    expect(selectPackQuestions(BIRD_MINIDEV_PACK, many, 150).questions.map((q) => q.id)).toEqual(sampled.questions.map((q) => q.id));
    const all = selectPackQuestions(BIRD_MINIDEV_PACK, many, null);
    expect(all.sampled).toBe(false);
    expect(all.questions).toHaveLength(500);
    expect(all.questions[0].id).toBe('bird_0');
  });

  it('drops an exact repeat of a question_id and renames a differing one (the real file repeats 137 and 138)', () => {
    const q = (sourceId: string, question: string) => ({ sourceId, database: 'financial', question, hint: null, goldSql: 'SELECT 1', difficulty: 'moderate' as const });
    const out = dedupeBirdQuestions([q('137', 'a?'), q('138', 'b?'), q('137', 'a?'), q('138', 'other?')]);
    expect(out.questions.map((x) => [x.sourceId, x.question])).toEqual([
      ['137', 'a?'],
      ['138', 'b?'],
      ['138_2', 'other?'],
    ]);
    expect(out.excluded).toEqual([{ sourceId: '137', reason: 'repeats an earlier entry with the same question_id' }]);
  });

  it('registers as a suite with no gold model, its grading rule and hints', async () => {
    const opened = await BIRD_MINIDEV_PACK.open({ archive: path.join(dir, 'minidev.zip') });
    const { questions } = selectPackQuestions(BIRD_MINIDEV_PACK, opened.questions, null);
    const prepared: PreparedPack = {
      format: 1,
      key: 'bird-minidev',
      version: 1,
      title: BIRD_MINIDEV_PACK.title,
      description: BIRD_MINIDEV_PACK.description,
      schemaName: 'bird',
      gradingRule: 'bird_ex',
      hintsAvailable: true,
      source: { publisher: 'BIRD', homepage: 'https://github.com/bird-bench/mini_dev', licence: 'CC-BY-SA-4.0' },
      files: [{ id: 'archive', fileName: 'minidev.zip', sha256: 'a'.repeat(64), checksum: 'pinned' }],
      sourceQuestions: 3,
      sampleSize: null,
      sampleSeed: null,
      questions,
      excluded: [],
      tables: ['customers', 'order'],
      rows: 7,
      databases: 1,
      schemaSql: 'CREATE TABLE "bird"."customers" (\n customerid bigint NOT NULL,\n segment text\n);',
      preparedAt: '2026-12-21T00:00:00.000Z',
    };
    const suite = toLoadedSuite(prepared, dir, 'bird');
    expect(suite.manifest.publicPack).toMatchObject({ gradingRule: 'bird_ex', hintsAvailable: true, licence: 'CC-BY-SA-4.0' });
    expect(() => suite.manifest.buildSemanticModel()).toThrow(/no gold semantic model/);
    expect(suite.questions[0]).toMatchObject({ id: 'bird_1471', category: 'difficulty_simple', hint: "pay in EUR refers to Currency = 'EUR'" });
    expect(suite.referenceSql.bird_1472).toContain('INNER JOIN "order"');
    expect(suite.schemaDump).toContain('TABLE bird.customers');
    await opened.close();
  });
});

describe('LiveSQLBench adapter', () => {
  const renames = new Map([['alien', new Map([['signals', 'alien__signals'], ['observatories', 'alien__observatories'], ['weather_enum', 'alien__weather_enum']])]]);
  const knowledge = new Map([['alien', new Map([['0', { id: 0, knowledge: 'SNQI', description: 'Signal quality.', definition: 'SnrRatio - 0.1 * |NoiseFloorDbm|' }]])]]);

  it('keeps read-only tasks with gold SQL, prefixes their tables and gives the named knowledge as hint', () => {
    const tasks = [
      { instance_id: 'alien_1', selected_database: 'alien', query: 'Average SNQI per weather?', category: 'Query', difficulty_tier: 'Moderate', conditions: { order: true }, preprocess_sql: [] },
      { instance_id: 'alien_2', selected_database: 'alien', query: 'Delete old signals', category: 'Management', difficulty_tier: 'Simple' },
      { instance_id: 'alien_3', selected_database: 'alien', query: 'No gold here', category: 'Query', difficulty_tier: 'Simple' },
      { instance_id: 'alien_4', selected_database: 'alien', query: 'Two statements', category: 'Query', difficulty_tier: 'Challenging' },
    ];
    const gold = new Map<string, any>([
      ['alien_1', { sol_sql: ['SELECT o.weathprofile, AVG(s.snr) FROM signals s JOIN observatories o ON o.id = s.obs WHERE o.kind = \'signals\'::weather_enum GROUP BY 1;'], external_knowledge: [0] }],
      ['alien_2', { sol_sql: ['DELETE FROM signals'] }],
      ['alien_4', { sol_sql: ['SELECT 1 AS a', 'SELECT 2 AS b'] }],
    ]);
    const { questions, excluded } = buildLiveSqlQuestions(tasks as any, gold, knowledge as any, renames);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ sourceId: 'alien_1', difficulty: 'moderate', orderMatters: true, hint: 'SNQI: Signal quality. SnrRatio - 0.1 * |NoiseFloorDbm|' });
    expect(questions[0].goldSql).toBe(
      'SELECT o.weathprofile, AVG(s.snr) FROM "alien__signals" s JOIN "alien__observatories" o ON o.id = s.obs WHERE o.kind = \'signals\'::"alien__weather_enum" GROUP BY 1',
    );
    expect(excluded).toEqual([
      { sourceId: 'alien_2', reason: 'write task (Management): only read-only tasks are used' },
      { sourceId: 'alien_3', reason: 'no gold SQL in the ground-truth file' },
      { sourceId: 'alien_4', reason: 'gold SQL is not one read-only statement' },
    ]);
  });

  it('writes column meanings on the prefixed tables', () => {
    const json = JSON.stringify({ 'alien|Observatories|ObservStation': 'Full name: Observatory Name.', 'alien|Signals|Meta': { a: 1 } });
    expect(parseColumnMeanings('alien', json)).toEqual([
      { table: 'alien__observatories', column: 'ObservStation', description: 'Full name: Observatory Name.' },
      { table: 'alien__signals', column: 'Meta', description: '{"a":1}' },
    ]);
  });

  it('prefixes constraint and index names so databases can share a schema', async () => {
    async function* lines() {
      yield* 'CREATE TYPE public.weather_enum AS ENUM (\n    \'Clear\'\n);\nCREATE TABLE public.users (\n    id integer NOT NULL,\n    w public.weather_enum\n);\nALTER TABLE ONLY public.users\n    ADD CONSTRAINT users_pkey PRIMARY KEY (id);\nCREATE UNIQUE INDEX users_idx ON public.users USING btree (id);\n'.split('\n');
    }
    const items = await collect(parsePgDump(lines(), { schema: 'livesql', prefix: livesqlPrefix('news') }));
    expect(items.map((i) => i.sql)).toEqual([
      'CREATE TYPE "livesql"."news__weather_enum" AS ENUM (\n    \'Clear\'\n);',
      'CREATE TABLE "livesql"."news__users" (\n    id integer NOT NULL,\n    w "livesql"."news__weather_enum"\n);',
      'ALTER TABLE ONLY "livesql"."news__users"\n    ADD CONSTRAINT "news__users_pkey" PRIMARY KEY (id);',
      'CREATE UNIQUE INDEX "news__users_idx" ON "livesql"."news__users" USING btree (id);',
    ]);
  });

  it('needs the administrator-supplied ground truth and pins every downloaded file', () => {
    expect(LIVESQLBENCH_PACK.suppliedFiles.map((f) => f.fileName)).toEqual(['livesqlbench-gt.jsonl']);
    expect(LIVESQLBENCH_PACK.artifacts).toHaveLength(2 + 18 * 2);
    for (const a of LIVESQLBENCH_PACK.artifacts) {
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.url).toMatch(/^https:\/\//);
    }
  });
});

describe('catalogue', () => {
  it('has two packs with source, licence, size and a pinned checksum for each file', () => {
    expect(PUBLIC_PACKS.map((p) => p.key)).toEqual(['bird-minidev', 'livesqlbench-base-lite']);
    for (const p of PUBLIC_PACKS) {
      expect(p.source.licence.name).toBeTruthy();
      expect(p.source.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const a of p.artifacts) expect(a.sizeBytes).toBeGreaterThan(0);
    }
  });

  it('parses CSV with quoted commas and line breaks', () => {
    expect(parseCsv('a,b\r\n"x, y","1\n2"\r\n')).toEqual([['a', 'b'], ['x, y', '1\n2']]);
    expect(parseBirdDescriptions('Customers', STAND_IN_CSV)).toHaveLength(3);
  });
});
