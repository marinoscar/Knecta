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
  it('MCP, OAuth and the Data Agent reach none of the workbook code', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path));
    expect(outside.length).toBeGreaterThan(0);
    const reached = outside.flatMap((f) =>
      [...f.text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|^import\s+)['"]([^'"]+)['"]/gm)]
        .map((match) => match[1])
        .filter((target) => /(^|\/)(excel-jobs|excel)(\/|$)/.test(target))
        .map((target) => `${f.path} -> ${target.replace(/^(\.\.?\/)+/, '')}`),
    );
    // The one exception: the answers download cuts a long text as a cell takes it. A pure function that reads no file
    expect(reached).toEqual(['data-agent/answers/answers-export.ts -> common/excel/cell-text']);
    expect(files.find((f) => f.path === 'common/excel/cell-text.ts')!.text).not.toMatch(/^import /m);
  });

  it('only the module and the business controller reach the check and the import', () => {
    expect(naming(/\bOntologyExcelImportService\b/)).toEqual([
      'ontologies/business/business-ontology.controller.ts',
      'ontologies/business/excel/ontology-excel-import.service.ts',
      'ontologies/ontologies.module.ts',
    ]);
    expect(naming(/\bservice\.importWorkbook\(/)).toEqual(['ontologies/business/business-ontology.controller.ts']);
  });

  it('only the module and the business controller reach the check and the import of a document (OSL.8)', () => {
    expect(naming(/\bOntologyDocumentImportService\b/)).toEqual([
      'ontologies/business/business-ontology.controller.ts',
      'ontologies/business/document/ontology-document-import.service.ts',
      'ontologies/ontologies.module.ts',
    ]);
    expect(naming(/\bservice\.importDocuments\(/)).toEqual(['ontologies/business/business-ontology.controller.ts']);
    const code = files.filter((f) => f.path.startsWith('ontologies/business/document/') || f.path.startsWith('common/structured-files/'));
    expect(code.length).toBeGreaterThan(4);
    expect(code.filter((f) => /\bLogger\b|console\.|process\.(stdout|stderr)/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('only the module and its controller reach the ontology package (OSL.10)', () => {
    expect(naming(/\bOntologyPackageService\b/)).toEqual([
      'ontologies/ontologies.module.ts',
      'ontologies/package/ontology-package.controller.ts',
      'ontologies/package/ontology-package.service.ts',
    ]);
  });

  it('the Excel jobs know neither subject, so no job reaches a write by itself', () => {
    const jobs = files.filter((f) => f.path.startsWith('excel-jobs/'));
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.filter((f) => /from '\.\.\/(ontologies|semantic-models)\//.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('exceljs is imported in common/excel/ only', () => {
    const imports = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|^import\s+)['"]exceljs(\/[^'"]*)?['"]/m;
    expect(naming(imports).filter((p) => !p.startsWith('common/excel/'))).toEqual([]);
    expect(naming(imports).length).toBeGreaterThan(0);
  });

  /** Every file of the workbook code. */
  const excel = files.filter((f) => /(^|\/)(excel-jobs|excel)\//.test(f.path));
  /** The files that may log, and the only values a line of theirs may hold: codes, kinds and ids. */
  const LOGS: Record<string, string[]> = {
    'common/excel/workbook-process.ts': ['how', 'code'],
    'excel-jobs/excel-job-retention.task.ts': ['errorKind(error)'],
    'excel-jobs/excel-jobs.service.ts': ['id', 'errorKind(error)', 'count', 'what', 'code'],
  };

  it('no file of the workbook code logs a cell or a file name', () => {
    expect(excel.length).toBeGreaterThan(20);
    expect(excel.filter((f) => /console\.|process\.(stdout|stderr)/.test(f.text)).map((f) => f.path)).toEqual([]);
    expect(excel.filter((f) => /\bLogger\b/.test(f.text)).map((f) => f.path).sort()).toEqual(Object.keys(LOGS).sort());

    for (const [path, allowed] of Object.entries(LOGS)) {
      const { text } = excel.find((f) => f.path === path)!;
      const calls = [...text.matchAll(/logger\.(?:log|warn|error|debug|verbose)\((.*)/g)].map((match) => match[1]);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        // One literal, so that no value can be passed beside it
        expect([path, call]).toEqual([path, expect.stringMatching(/^(['`])(?:(?!\1).)*\1\)[\s,;})]*(\/\/.*)?$/)]);
        const values = [...call.matchAll(/\$\{([^}]*)\}/g)].map((match) => match[1]);
        expect(values.filter((value) => !allowed.includes(value))).toEqual([]);
      }
    }
    const jobs = excel.find((f) => f.path === 'excel-jobs/excel-jobs.service.ts')!.text;
    expect(jobs).toContain('const what = `Excel ${job.info.kind} job ${job.id}`;');
  });
});
