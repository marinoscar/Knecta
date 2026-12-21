import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';

/**
 * BM.18 (#255) invariant: the schema-only control arm
 * (`src/benchmarks/control/`) is a benchmark-only path
 * (docs/specs/BENCHMARKS.md §14). It answers from a raw schema dump, without
 * the ontology, so it must never answer a chat, the SSE stream or MCP.
 *
 * - Nothing outside `src/benchmarks/` imports it.
 * - Inside `src/benchmarks/`, only the trial executor (dispatch on the arm's
 *   mode) and the module (provider registration) import it, and the module
 *   does not export it. One exception: a generated suite pack
 *   (`benchmarks/packs/`, BM.22) builds its stored dump with the pure
 *   `control/schema-dump.ts` (DDL in, text out; no model call, no import).
 * - No controller outside `src/benchmarks/`, the Data Agent SSE route and no
 *   MCP file reaches it, even through other files (module files, which only
 *   wire providers, aside); no controller or MCP file names it.
 */
const SRC = join(__dirname, '..', '..', 'src');
const CONTROL_DIR = 'benchmarks/control/';
const ALLOWED_IMPORTERS = ['benchmarks/trials/trial-executor.service.ts', 'benchmarks/benchmarks.module.ts'];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const rel = (abs: string) => relative(SRC, abs).replace(/\\/g, '/');

const files = new Map(sourceFiles(SRC).map((abs) => [rel(abs), readFileSync(abs, 'utf8')]));

/** Relative imports of a file (static, dynamic and re-exports), resolved to source paths. */
function importsOf(path: string): string[] {
  const text = files.get(path) ?? '';
  const specs = [
    ...text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g),
    ...text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g),
    ...text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((m) => m[1]);
  const out: string[] = [];
  for (const spec of specs) {
    if (!spec.startsWith('.')) continue;
    const base = resolve(dirname(join(SRC, path)), spec);
    for (const candidate of [`${base}.ts`, join(base, 'index.ts'), base]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        out.push(rel(candidate));
        break;
      }
    }
  }
  return out;
}

const inControl = (p: string) => p.startsWith(CONTROL_DIR);
/** The pure dump builder a generated pack may import (BM.22); nothing else of the control path. */
const PURE_DUMP = 'benchmarks/control/schema-dump.ts';
// Generated packs (BM.22) and public packs (BM.21, #258) build their frozen
// schema dump with the pure builder; they reach nothing else of the control path.
const packImport = (importer: string, imported: string) =>
  (importer.startsWith('benchmarks/packs/') || importer.startsWith('benchmarks/public-packs/')) && imported === PURE_DUMP;

/** Files reachable from `root` through imports, not walking through Nest module files. */
function reachable(root: string): Set<string> {
  const seen = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const next of importsOf(current)) {
      if (seen.has(next) || next.endsWith('.module.ts')) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return seen;
}

describe('benchmark control arm: benchmark-only (architecture, BM.18)', () => {
  it('exists where the spec puts it', () => {
    expect(files.has('benchmarks/control/control-arm.service.ts')).toBe(true);
    expect(files.has('benchmarks/control/schema-dump.ts')).toBe(true);
  });

  it('nothing outside src/benchmarks/ imports the control path', () => {
    const offenders = [...files.keys()]
      .filter((p) => !p.startsWith('benchmarks/'))
      .filter((p) => importsOf(p).some(inControl));
    expect(offenders).toEqual([]);
  });

  it('inside src/benchmarks/, only the trial executor and the module import it', () => {
    const importers = [...files.keys()]
      .filter((p) => p.startsWith('benchmarks/') && !inControl(p))
      .filter((p) => importsOf(p).some((x) => inControl(x) && !packImport(p, x)))
      .sort();
    expect(importers).toEqual([...ALLOWED_IMPORTERS].sort());
  });

  it('the dump builder a generated pack imports stays pure: it imports nothing', () => {
    expect(importsOf(PURE_DUMP)).toEqual([]);
    expect(files.get(PURE_DUMP)).not.toMatch(/^import /m);
  });

  it('the benchmarks module does not export the control service', () => {
    const mod = files.get('benchmarks/benchmarks.module.ts')!;
    const exportsList = mod.match(/exports:\s*\[([^\]]*)\]/)?.[1] ?? '';
    expect(exportsList).not.toMatch(/ControlArm/);
  });

  // Benchmark admin controllers (src/benchmarks/) start benchmarks through the
  // runner, which runs trials through the executor: that is the one intended
  // way in. Every other controller, the SSE route and MCP never reach it.
  it('no controller outside src/benchmarks/, SSE route or MCP file reaches it', () => {
    const roots = [...files.keys()].filter(
      (p) =>
        !p.startsWith('benchmarks/') &&
        (/@Controller\(/.test(files.get(p)!) || p.startsWith('mcp/') || p === 'data-agent/agent-stream.controller.ts'),
    );
    expect(roots).toContain('data-agent/agent-stream.controller.ts');
    expect(roots.some((p) => p.startsWith('mcp/'))).toBe(true);
    const offenders = roots.filter((root) => [...reachable(root)].some(inControl));
    expect(offenders).toEqual([]);
  });

  it('no controller or MCP file names the control service', () => {
    const offenders = [...files.entries()]
      .filter(([p, text]) => (/@Controller\(/.test(text) || p.startsWith('mcp/')) && /ControlArmService|controlArm\b/.test(text))
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });
});
