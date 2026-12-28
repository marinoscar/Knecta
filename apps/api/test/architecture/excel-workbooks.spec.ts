import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * XL (#1257; `docs/specs/EXCEL-WORKBOOKS.md`): a workbook of an ontology is
 * checked and imported by a person, through the business controller. No MCP
 * tool, no OAuth route and no Data Agent code reaches it, and the jobs never
 * reach the write service themselves.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();

describe('Ontology workbooks (architecture)', () => {
  it('MCP, OAuth and the Data Agent import none of the workbook code', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path));
    expect(outside.filter((f) => /from '[^']*(business\/excel|semantic-models\/excel|excel-jobs)\//.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('only the module and the business controller reach the check and the import', () => {
    expect(naming(/\bOntologyExcelImportService\b/)).toEqual([
      'ontologies/business/business-ontology.controller.ts',
      'ontologies/business/excel/ontology-excel-import.service.ts',
      'ontologies/ontologies.module.ts',
    ]);
    expect(naming(/\bservice\.importWorkbook\(/)).toEqual(['ontologies/business/business-ontology.controller.ts']);
  });

  it('the Excel jobs know neither subject, so no job reaches a write by itself', () => {
    const jobs = files.filter((f) => f.path.startsWith('excel-jobs/'));
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.filter((f) => /from '\.\.\/(ontologies|semantic-models)\//.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('exceljs is imported in common/excel/ only', () => {
    expect(naming(/from 'exceljs'|require\('exceljs'\)/).filter((p) => !p.startsWith('common/excel/'))).toEqual([]);
  });

  it('the report, the overlay and the jobs log nothing', () => {
    const quiet = files.filter((f) => /^ontologies\/business\/excel\/ontology-(overlay|report|excel-import\.service)\.ts$/.test(f.path));
    expect(quiet).toHaveLength(3);
    expect(quiet.filter((f) => /\bLogger\b|console\./.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
