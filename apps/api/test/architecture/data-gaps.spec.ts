import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * BF.7 (#1234): an element an answer missed is stored beside those it used, in
 * one table. So every file that reads the table is known here: a new reader
 * must say whether it leaves `missing` out. And the list of data gaps is for
 * the web only: no MCP, OAuth or agent code reaches it.
 */
const SRC = join(__dirname, '..', '..', 'src');
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
const textOf = (path: string) => code(files.find((f) => f.path === path)!.text);

const TABLE = /\bdataAgentAnswerUsageElement\b|data_agent_answer_usage_elements/;
const GAPS = /\b(DataGapsListService|DataGapsController|BusinessItemsReader|askedItemsSql|gapTotalsSql|missingElements)\b|\/(data-gaps|business-items|missing-elements)(\.\w+)?['"]/;

describe('data gaps (architecture)', () => {
  it('the table of elements is touched by these files only', () => {
    expect(files.filter((f) => TABLE.test(code(f.text))).map((f) => f.path).sort()).toEqual([
      'data-agent/usage/answer-usage.sql.ts', // what was used: without `missing`
      'data-agent/usage/answer-usage.store.ts', // the writer
      'data-agent/usage/data-gaps.sql.ts', // `missing` only
      'ontologies/deletion/deletion-rows.ts', // deletes both
    ]);
    // Nor through the relation of the record, in a select, an include or a filter
    const relation = files.filter((f) => /dataAgentAnswerUsage\s*\.[\s\S]{0,400}?\belements\s*:/.test(code(f.text))).map((f) => f.path);
    expect(relation).toEqual([]);
  });

  it('every read of what was used takes the condition that leaves `missing` out', () => {
    const sql = textOf('data-agent/usage/answer-usage.sql.ts');
    expect(sql).toMatch(/elementsInScope = [\s\S]*?e\.role <> \$\{MISSING_ROLE\}/);
    const reads = sql.match(/data_agent_answer_usage_elements e\b[\s\S]*?WHERE[^`]*/g) ?? [];
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(reads.length).toBe((sql.match(/data_agent_answer_usage_elements/g) ?? []).length);
    for (const read of reads) expect(read).toContain('elementsInScope(');
  });

  it('no MCP, OAuth or agent code reaches the data gaps', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent\/agent)\//.test(f.path));
    expect(outside.length).toBeGreaterThan(50);
    expect(outside.filter((f) => GAPS.test(f.text)).map((f) => f.path)).toEqual([]);
    expect(outside.filter((f) => /\b\w*data_gaps?\b/.test(code(f.text))).map((f) => f.path)).toEqual([]);
    expect(GAPS.test("import { x } from '../usage/data-gaps.sql';")).toBe(true);
  });

  it('the status comes from the one rule, and reading writes nothing but the audit of a download', () => {
    expect(textOf('ontologies/business/business-items.ts')).toMatch(/import \{ deriveStatus \} from '.\/mapping-status'/);
    // The whole layer is read for the list only; after an answer, the concepts it names
    expect(files.filter((f) => /\bbusinessItems\.itemsOf\(/.test(code(f.text))).map((f) => f.path)).toEqual(['data-agent/usage/data-gaps.service.ts']);
    const service = textOf('data-agent/usage/data-gaps.service.ts');
    expect(service.match(/\.(create|update|upsert|delete)\w*\(/g)).toEqual(['.create(']);
  });
});
