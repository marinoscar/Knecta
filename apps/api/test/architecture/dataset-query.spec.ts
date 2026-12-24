import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * #668 (epic #666) invariant: `semantic-models/sources/dataset-query.ts` is
 * the only code that decides whether the query of a query dataset is
 * read-only, lists the tables it reads, or writes the relation of a dataset
 * (docs/research/datasets-from-a-query.md, sections 9 to 11).
 *
 * - No other file declares one of its functions, or a rule with its problem
 *   codes: a second decider would drift from the first.
 * - Under `semantic-models/`, only the files listed below reach the read-only
 *   validator of the drivers, each for SQL that is not a dataset's query. A
 *   new entry says what it validates.
 * - `sources/dataset-source.ts` tells a query from a table and never judges
 *   one: it does not import the validator or a SQL parser.
 */
const SRC = join(__dirname, '../../src');
const DECIDER = 'semantic-models/sources/dataset-query.ts';
const PARSER = 'semantic-models/sources/dataset-source.ts';

/** Files under `semantic-models/` that call the drivers' validator, and on what. */
const OTHER_VALIDATOR_USERS: Record<string, string> = {
  'semantic-models/elements/relationship-recheck.service.ts': 'the proof statement of a relationship, built in code',
  'semantic-models/sources/cross-source-relation.ts':
    'a query dataset over several sources (#676): the statement built in code that reads one table on its connection, and each statement that runs in the DuckDB session of the loaded tables, after the decider passed the query',
  'semantic-models/sources/dataset-statement-discovery.ts':
    'a statement over a query dataset over several sources (#676): the expanded statement that runs in DuckDB is validated before any connection of its tables is opened',
  'semantic-models/sources/statement-tokens.ts': 'the tokens of a statement (#736), under each lexical reading the validator tries; it judges nothing',
  'semantic-models/sources/dataset-relation-session.ts':
    'the final statement over the relation of a query dataset (drift, profile, value index: #673), after the decider passed the query',
};

const DECIDER_FUNCTIONS = ['checkDatasetQuery', 'analyzeDatasetQuery', 'datasetQueryReads', 'datasetRelationSql', 'datasetRelationRef', 'datasetCteSql', 'datasetQueryBody'];
/** The verdicts only the decider gives. `not_parsed`, `multiple_statements` and `unknown_table` are words other code uses too. */
const VERDICT_CODES = ['not_a_select', 'writes_data', 'locks_rows', 'query_too_long'];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const declares = (text: string, name: string) =>
  new RegExp(`\\b(function\\s+${name}\\b|(const|let|var)\\s+${name}\\s*=|${name}\\s*\\([^)]*\\)\\s*(:\\s*[^{=]+)?\\{)`).test(
    text.replace(new RegExp(`\\b(if|while|for|switch|return|await|new)\\s+${name}\\b`, 'g'), ''),
  ) && new RegExp(`\\b(function|const|let|var)\\s+${name}\\b`).test(text);
const mintsVerdict = (text: string, code: string) => new RegExp(`['"\`]${code}['"\`]`).test(text);
const usesValidator = (text: string) => /\bvalidateReadOnly\b|drivers\/read-only-sql['"]/.test(text);

describe('one decider for dataset queries (#668)', () => {
  const files = new Map(sourceFiles(SRC).map((path) => [relative(SRC, path).split('\\').join('/'), readFileSync(path, 'utf8')] as const));
  const others = [...files].filter(([file]) => file !== DECIDER);

  it('the decider exists and declares every function', () => {
    const text = files.get(DECIDER);
    expect(text).toBeDefined();
    for (const name of DECIDER_FUNCTIONS) expect([name, declares(text!, name)]).toEqual([name, true]);
    for (const code of VERDICT_CODES) expect([code, mintsVerdict(text!, code)]).toEqual([code, true]);
  });

  it('no other file declares one of its functions', () => {
    const found = others.flatMap(([file, text]) => DECIDER_FUNCTIONS.filter((name) => declares(text, name)).map((name) => `${file}: ${name}`));
    expect(found).toEqual([]);
  });

  it('no other file gives one of its verdicts', () => {
    const found = others.flatMap(([file, text]) => VERDICT_CODES.filter((code) => mintsVerdict(text, code)).map((code) => `${file}: ${code}`));
    expect(found).toEqual([]);
  });

  it('under semantic-models/, only the listed files reach the read-only validator', () => {
    const found = others.filter(([file, text]) => file.startsWith('semantic-models/') && usesValidator(text)).map(([file]) => file);
    expect(found.sort()).toEqual(Object.keys(OTHER_VALIDATOR_USERS).sort());
  });

  it('the source parser classifies and never judges', () => {
    const text = files.get(PARSER)!;
    expect(usesValidator(text)).toBe(false);
    expect(/from '[^']*(node-sql-parser|sql-analysis|dataset-query)'/.test(text)).toBe(false);
  });

  it('the decider ends at the validator of the drivers', () => {
    expect(/\bvalidateReadOnly\(sql, \{ dialect \}\)/.test(files.get(DECIDER)!)).toBe(true);
  });

  it('the check sees a second decider', () => {
    expect(declares('export function checkDatasetQuery(sql: string) {}', 'checkDatasetQuery')).toBe(true);
    expect(declares('const datasetRelationSql = (d: unknown) => 1;', 'datasetRelationSql')).toBe(true);
    expect(declares("import { checkDatasetQuery } from './dataset-query'; checkDatasetQuery(sql, 'postgresql');", 'checkDatasetQuery')).toBe(false);
    expect(mintsVerdict("return { code: 'writes_data' };", 'writes_data')).toBe(true);
    expect(mintsVerdict('// writes_data is decided elsewhere', 'writes_data')).toBe(false);
    expect(usesValidator("import { validateReadOnly } from '../../connections/drivers/read-only-sql';")).toBe(true);
  });
});
