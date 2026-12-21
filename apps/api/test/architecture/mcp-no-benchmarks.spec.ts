import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * BM.11 (#248) invariant (docs/specs/BENCHMARKS.md §13): no MCP tool starts,
 * reads or changes a benchmark. A benchmark spends money and is an
 * administrator's feature, so nothing under `src/mcp/` imports the benchmarks
 * module or any file under `src/benchmarks/`, and no MCP tool is named after it.
 */
const SRC = join(__dirname, '..', '..', 'src');
const MCP_DIR = join(SRC, 'mcp');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const mcpFiles = sourceFiles(MCP_DIR).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

/** Module specifiers of every import, export-from, require and dynamic import. */
function specifiers(text: string): string[] {
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

describe('MCP never reaches benchmarks (architecture)', () => {
  it('finds the MCP sources', () => {
    expect(mcpFiles.length).toBeGreaterThan(0);
  });

  it('no file under src/mcp/ imports from src/benchmarks/', () => {
    const offenders = mcpFiles.flatMap((f) =>
      specifiers(f.text)
        .filter((s) => /(^|\/)benchmarks(\/|$)/.test(s) || /benchmark/i.test(s))
        .map((s) => `${f.path} -> ${s}`),
    );
    expect(offenders).toEqual([]);
  });

  it('no MCP file names the benchmark services, controller or module', () => {
    const names = /\b(BenchmarksModule|BenchmarksService|BenchmarksApiService|BenchmarksController|TrialExecutor|SuiteInstallService|ComponentChecksService)\b/;
    expect(mcpFiles.filter((f) => names.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('the MCP tool scopes include no benchmarks permission', () => {
    const scoped = mcpFiles.filter((f) => /benchmarks:(read|run)/.test(f.text)).map((f) => f.path);
    expect(scoped).toEqual([]);
  });
});
