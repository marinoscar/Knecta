import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * SCE.3 (#1337): an uploaded document is read in common/documents/ only, and a
 * context file is added and removed by a person, through its controller. No
 * MCP tool, no OAuth route and no Data Agent code reaches either.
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
const importsOf = (text: string) => [...text.matchAll(/(?:from\s+|import\s*\(\s*|require(?:\.resolve)?\s*\(\s*|^import\s+)['"`]([^'"`]+)['"`]/gm)].map((match) => match[1]);

describe('Context files (architecture)', () => {
  it('only common/documents/ imports the PDF library', () => {
    const importing = files.filter((f) => importsOf(f.text).some((target) => /^pdfjs-dist(\/|$)/.test(target))).map((f) => f.path);
    expect(importing).toEqual(['common/documents/document-reader.ts']);
  });

  it('a document is parsed only in the forked process', () => {
    expect(naming(/from '\.\/document-reader'/)).toEqual(['common/documents/document.worker.ts']);
    expect(naming(/\bdocument-reader['"]/).filter((p) => !p.startsWith('common/documents/'))).toEqual([]);
    // The worker is started as a process, never imported for its code
    expect(files.flatMap((f) => (/^import (?!type ).*'\.\/document\.worker'/m.test(f.text) ? [f.path] : []))).toEqual([]);
  });

  it('MCP, OAuth and the Data Agent reach none of it', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path));
    expect(outside.length).toBeGreaterThan(0);
    const reached = outside.flatMap((f) =>
      importsOf(f.text)
        .filter((target) => /(^|\/)(documents|context-file[^/]*|context-files[^/]*)(\/|$)/.test(target))
        .map((target) => `${f.path} -> ${target}`),
    );
    expect(reached).toEqual([]);
  });

  it('MCP, OAuth and the Data Agent reach no section of a context (#1338)', () => {
    const outside = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path));
    const reached = outside.filter(
      (f) => importsOf(f.text).some((target) => /context\/sections|context-sections/.test(target)) || /semanticModelContextSection|semantic_model_context_sections/.test(f.text),
    );
    expect(reached.map((f) => f.path)).toEqual([]);
  });

  it('only the module, the controller and the daily tasks reach the service', () => {
    expect(naming(/\bContextFilesService\b/)).toEqual([
      'semantic-models/context/context-file-retention.task.ts',
      'semantic-models/context/context-files.controller.ts',
      'semantic-models/context/context-files.service.ts',
      'semantic-models/semantic-models.module.ts',
    ]);
    expect(naming(/\.(addReadFile|removeFile)\(/)).toEqual(['semantic-models/context/context-files.service.ts']);
  });

  it('the logs of the file code hold no file name and no text', () => {
    const code = files.filter((f) => /^common\/documents\/|^semantic-models\/context\/(context-file|sections\/)/.test(f.path));
    const calls = code.flatMap((f) => [...f.text.matchAll(/logger\.(?:log|warn|error|debug|verbose)\(([\s\S]*?)\);/g)].map((m) => m[1]));
    expect(calls.length).toBeGreaterThan(5);
    const values = calls.flatMap((call) => [...call.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]));
    expect(values.filter((value) => /name|title|\btext\b|path|content/i.test(value))).toEqual([]);
    expect(code.filter((f) => /console\./.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
