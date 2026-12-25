import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * BM.2 (#239) invariant: an ontology switched off for the Data Agent is used
 * only by the benchmark runner. The bypass (`allowDisabled`) is declared in
 * `data-agent/ontology-availability.ts` and may be passed only from code
 * under `src/benchmarks/`. Every other file must not mention it: the Data
 * Agent service forwards the options object untouched.
 */
const SRC = join(__dirname, '..', '..', 'src');
const DECLARATION = 'data-agent/ontology-availability.ts';
const ALLOWED_DIR = 'benchmarks/';
const EXECUTOR = 'benchmarks/trials/trial-executor.service.ts';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

describe('ontology availability: only the benchmark runner bypasses it (architecture)', () => {
  it('the bypass is declared once, in the availability module', () => {
    const declaration = files.find((f) => f.path === DECLARATION);
    expect(declaration).toBeDefined();
    expect(declaration!.text).toMatch(/allowDisabled\?:\s*boolean/);
  });

  it('no file outside src/benchmarks/ passes allowDisabled', () => {
    const offenders = files
      .filter((f) => f.path !== DECLARATION && !f.path.startsWith(ALLOWED_DIR))
      .filter((f) => /\ballowDisabled\b/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('within src/benchmarks/, only the trial executor passes allowDisabled (BM.8)', () => {
    const users = files
      .filter((f) => f.path.startsWith(ALLOWED_DIR))
      .filter((f) => /\ballowDisabled\b/.test(f.text))
      .map((f) => f.path);
    expect(users).toEqual([EXECUTOR]);
    const executor = files.find((f) => f.path === EXECUTOR)!.text;
    // Every chat it creates on a switched-off ontology is a benchmark chat
    expect(executor).toMatch(/allowDisabled:\s*true,\s*benchmarkId:/);
  });

  it('the availability module itself never turns the bypass on', () => {
    const text = files.find((f) => f.path === DECLARATION)!.text;
    expect(text).not.toMatch(/allowDisabled\s*:\s*true/);
    expect(text).not.toMatch(/allowDisabled\s*=\s*true/);
  });

  it('every Data Agent entry point calls the guard', () => {
    const service = files.find((f) => f.path === 'data-agent/data-agent.service.ts')!.text;
    const body = (from: string, to: string) =>
      service.slice(service.indexOf(from), service.indexOf(to, service.indexOf(from) + 1));
    expect(body('async createChat(', '\n  async ')).toContain('assertOntologyAvailableForAgent(');
    expect(body('async createMessagePair(', '\n  async ')).toContain(
      'assertOntologyAvailableForAgent(',
    );

    const stream = files.find((f) => f.path === 'data-agent/agent-stream.controller.ts')!.text;
    expect(stream).toContain('assertOntologyAvailableForAgent(');
    // The guard runs before the SSE stream opens, so the client gets a 409
    expect(stream.indexOf('assertOntologyAvailableForAgent(')).toBeLessThan(
      stream.indexOf('openSseStream(res)'),
    );

    const mcp = files.find((f) => f.path === 'mcp/mcp-tools.service.ts')!.text;
    expect(mcp).toContain('isOntologyAvailableForAgent(');
    expect(mcp).toMatch(/dataAgentEnabled:\s*true/);
  });
});
