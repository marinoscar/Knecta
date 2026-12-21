import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * SMQ.8 (#316) invariant: a metric expression is model output, so the SQL
 * built from it reaches the warehouse only through the read-only validated
 * path (`runValidatedQuery`: read-only validator, EXPLAIN dry run, then the
 * query with a one-row cap), never by calling the discovery service directly.
 *
 * - Every file of the semantic model agent that builds metric SQL
 *   (`buildMetricSql`) runs it through `runValidatedQuery` and calls neither
 *   `executeQuery` nor `validateQuery` itself.
 * - The metrics code (`agent/metrics/`, `propose_metrics`, `check_metrics`)
 *   calls neither directly.
 * - `check_metrics` gets its dry runner only from `createValidatedMetricDryRunner`.
 */
const SRC = join(__dirname, '..', '..', 'src');
const AGENT = join(SRC, 'semantic-models');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = new Map(sourceFiles(AGENT).map((abs) => [relative(SRC, abs).replace(/\\/g, '/'), readFileSync(abs, 'utf8')]));
const DIRECT_CALL = /\.\s*(executeQuery|validateQuery)\s*\(/;

describe('metric SQL reaches the warehouse only through the read-only validated path (SMQ.8)', () => {
  it('finds the metric code', () => {
    expect(files.has('semantic-models/agent/metrics/metric-checks.ts')).toBe(true);
    expect(files.has('semantic-models/agent/nodes/check-metrics.ts')).toBe(true);
  });

  it('every file that builds metric SQL runs it through runValidatedQuery only', () => {
    const builders = [...files].filter(([, text]) => /\bbuildMetricSql\b/.test(text));
    expect(builders.map(([p]) => p)).toEqual(['semantic-models/agent/metrics/metric-checks.ts']);
    for (const [path, text] of builders) {
      expect({ path, usesValidatedPath: /\brunValidatedQuery\s*\(/.test(text) }).toEqual({ path, usesValidatedPath: true });
      expect({ path, direct: DIRECT_CALL.test(text) }).toEqual({ path, direct: false });
    }
  });

  it('the metrics code never calls the discovery service directly', () => {
    const metricFiles = [...files].filter(
      ([p]) =>
        p.startsWith('semantic-models/agent/metrics/') ||
        p === 'semantic-models/agent/nodes/propose-metrics.ts' ||
        p === 'semantic-models/agent/nodes/check-metrics.ts',
    );
    expect(metricFiles.length).toBeGreaterThanOrEqual(4);
    for (const [path, text] of metricFiles) expect({ path, direct: DIRECT_CALL.test(text) }).toEqual({ path, direct: false });
  });

  it('check_metrics dry-runs with the validated runner only', () => {
    const node = files.get('semantic-models/agent/nodes/check-metrics.ts')!;
    expect(node).toMatch(/createValidatedMetricDryRunner\(/);
    expect(node).not.toMatch(/dryRun:\s*async/);
  });
});
