import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * #673 (epic #666; docs/research/datasets-from-a-query.md, sections 4 and 11)
 * invariant: SQL built in code reads a dataset through the helpers of
 * `semantic-models/sources/` only. A dataset is a table or a query; code that
 * writes its own table reference from a dataset's `source` reads the wrong
 * thing for a query dataset (its text as a table name, or its name as a table
 * of the warehouse), and skips the rules a dataset query is held to.
 *
 * Under `semantic-models/` and `ontologies/`, outside `semantic-models/sources/`:
 *
 * - No file writes what stands after FROM or JOIN itself, except the files in
 *   RELATION_WRITERS, each of which is given the relation by a helper and says
 *   which. A new entry names the helper.
 * - No file quotes a dotted table name, except the files in NAME_QUOTERS,
 *   whose text is never run on a warehouse.
 * - No file puts a query in brackets or in a CTE itself: `datasetQueryBody` is
 *   called only by the query test of #669, on the text a person is typing.
 * - The metric dry run hands `buildMetricSql` the relation of each dataset.
 * - The discovery service writes the query of a dataset only through
 *   `relationRefs`, which checks its rules first.
 *
 * `sources/dataset-source.ts` being the one reader of a `source` is the
 * invariant of `dataset-source.spec.ts`; the one decider of a dataset query is
 * that of `dataset-query.spec.ts`.
 */
const SRC = join(__dirname, '../../src');
const HELPERS = 'semantic-models/sources/';
const SCOPE = /^(semantic-models|ontologies)\//;

/** Files that write `FROM ${...}` or `JOIN ${...}`, and where the relation comes from. */
const RELATION_WRITERS: Record<string, { from: string; names: RegExp }> = {
  'semantic-models/dataset-queries/dataset-query-check.ts': {
    from: 'the `relation` its caller writes with datasetRelationSql',
    names: /^relation$/,
  },
  'ontologies/value-index/value-index.service.ts': {
    from: 'session.relation() of sources/dataset-relation-session.ts',
    names: /^session\.relation\(\)$/,
  },
};

/** Files that quote a dotted name, and why that is no table reference of a statement that runs. */
const NAME_QUOTERS: Record<string, string> = {
  'ontologies/doctor/grant-statements.ts': 'GRANT statements shown to an administrator; never run by Knecta',
};

/** The only caller of `datasetQueryBody` outside the helpers. */
const BODY_USERS: Record<string, string> = {
  'semantic-models/dataset-queries/dataset-query-test.service.ts': 'the query a person tests (#669), after the decider passed it',
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** Comments say what code does in words such as "FROM ${relation}"; they are not code. */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** What a template puts after FROM or JOIN: `FROM ${x}` gives `x`. */
function relationsWritten(text: string): string[] {
  const out: string[] = [];
  // SQL keywords are written in capitals here; "from ${n} rows" in a log line is prose
  const pattern = /\b(?:FROM|JOIN)\s+\$\{/g;
  const code = withoutComments(text);
  for (let m = pattern.exec(code); m; m = pattern.exec(code)) {
    let depth = 1;
    let i = pattern.lastIndex;
    while (i < code.length && depth > 0) {
      if (code[i] === '{') depth++;
      if (code[i] === '}') depth--;
      i++;
    }
    out.push(code.slice(pattern.lastIndex, i - 1).trim());
  }
  return out;
}

/** `[schema, table].map(quoteIdent).join('.')`, `${quoteIdent(a)}.${quoteIdent(b)}` and `profileTableRef(...)`. */
const quotesDottedName = (text: string) => {
  const code = withoutComments(text);
  return /\bprofileTableRef\s*\(/.test(code) || /\.map\(\s*quote\w*\s*\)\s*\.join\(\s*['"`]\.['"`]\s*\)/.test(code) || /\bquote\w*\([^)]*\)\}?\s*\.\s*\$?\{?\s*quote\w*\(/.test(code);
};

describe('SQL built in code reads a dataset through the helpers of sources/ (#673)', () => {
  const all = new Map(sourceFiles(SRC).map((path) => [relative(SRC, path).split('\\').join('/'), readFileSync(path, 'utf8')] as const));
  const scoped = [...all].filter(([file]) => SCOPE.test(file) && !file.startsWith(HELPERS));

  it('finds the code', () => {
    expect(scoped.length).toBeGreaterThan(100);
    for (const file of ['dataset-query.ts', 'dataset-relation.ts', 'dataset-source.ts']) expect(all.has(`${HELPERS}${file}`)).toBe(true);
  });

  it('only the listed files write what stands after FROM or JOIN, and only the relation a helper gave them', () => {
    const writers = scoped.map(([file, text]) => [file, relationsWritten(text)] as const).filter(([, written]) => written.length > 0);
    expect(writers.map(([file]) => file).sort()).toEqual(Object.keys(RELATION_WRITERS).sort());
    for (const [file, written] of writers) {
      const other = written.filter((name) => !RELATION_WRITERS[file].names.test(name));
      expect([file, other]).toEqual([file, []]);
    }
  });

  it('the listed writers get their relation from a helper', () => {
    const check = all.get('semantic-models/dataset-queries/dataset-query-check.service.ts')!;
    expect(check).toMatch(/keyStatements\(\s*datasetRelationSql\(/);
    const valueIndex = all.get('ontologies/value-index/value-index.service.ts')!;
    expect(valueIndex).toMatch(/from '\.\.\/\.\.\/semantic-models\/sources\/dataset-relation-session'/);
  });

  it('no file quotes a dotted table name of its own', () => {
    const found = scoped.filter(([, text]) => quotesDottedName(text)).map(([file]) => file);
    expect(found.sort()).toEqual(Object.keys(NAME_QUOTERS).sort());
  });

  it('no file puts a query in brackets or in a CTE itself', () => {
    const bodyUsers = scoped.filter(([, text]) => /\bdatasetQueryBody\s*\(/.test(withoutComments(text))).map(([file]) => file);
    expect(bodyUsers.sort()).toEqual(Object.keys(BODY_USERS).sort());
    // `(\n${query}\n)` and `AS (${query})` over the source of a dataset
    const wraps = scoped
      .filter(([, text]) => /\(\s*(\\n)?\s*\$\{[^}]*\b(source|sql|query)\b[^}]*\}\s*(\\n)?\s*\)\s*(AS\b|\w)/i.test(withoutComments(text)))
      .map(([file]) => file)
      .filter((file) => !(file in BODY_USERS));
    expect(wraps).toEqual([]);
  });

  it('the metric dry run gives buildMetricSql the relation of each dataset', () => {
    const callers = scoped.filter(([, text]) => /\bbuildMetricSql\s*\(/.test(withoutComments(text)));
    expect(callers.map(([file]) => file)).toEqual(['semantic-models/agent/metrics/metric-checks.ts']);
    for (const [, text] of callers) {
      const calls = withoutComments(text).match(/\bbuildMetricSql\s*\([^;]*;/g) ?? [];
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call).toMatch(/\{\s*relationOf\s*\}/);
      expect(text).toMatch(/checkedDatasetRef\(/);
    }
    // And the builder never names a query dataset as a table
    const builder = all.get('benchmarks/generated/semantic-model-score.ts')!;
    expect(builder).toMatch(/relation === null && isQueryDataset\(d\)\) return \{ error:/);
  });

  it('the discovery service writes the query of a dataset only through relationRefs', () => {
    const discovery = [...all].filter(([file]) => file.startsWith('discovery/'));
    const users = discovery.filter(([, text]) => /\b(checkedDatasetCte|checkedDatasetRef|datasetCteSql|datasetRelationSql|datasetRelationRef|datasetQueryBody)\s*\(/.test(withoutComments(text)));
    expect(users.map(([file]) => file)).toEqual(['discovery/discovery.service.ts']);
    const text = withoutComments(all.get('discovery/discovery.service.ts')!);
    expect(text.match(/\bcheckedDatasetCte\s*\(/g)).toHaveLength(1);
    expect(text).toMatch(/export function relationRefs\([\s\S]*?checkedDatasetCte\(/);
    // Every statement of a proof or a key read goes through the validator and the read-only path of the driver
    expect(text).toMatch(/private async runProfileQuery\([\s\S]*?validateReadOnly\(sql[\s\S]*?executeReadOnlyQuery\(/);
  });

  it('the check sees a writer', () => {
    expect(relationsWritten('const sql = `SELECT 1 FROM ${quote(table)} t JOIN ${other.ref} o ON 1 = 1`;')).toEqual(['quote(table)', 'other.ref']);
    expect(relationsWritten('const sql = `SELECT 1 FROM ${session.relation()}`;')).toEqual(['session.relation()']);
    expect(relationsWritten('// FROM ${relation}\nconst n = `count from ${n} rows`;')).toEqual([]);
    expect(quotesDottedName("const ref = [schema, table].map(quoteIdent).join('.');")).toBe(true);
    expect(quotesDottedName('const ref = `${quoteIdent(schema)}.${quoteIdent(table)}`;')).toBe(true);
    expect(quotesDottedName('const ref = profileTableRef(dialect, db, schema, table);')).toBe(true);
    expect(quotesDottedName('const c = quoteColumn(column);')).toBe(false);
  });
});
