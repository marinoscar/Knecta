import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * #830 invariant: the list of a person's work is for the web app. No MCP tool,
 * no OAuth code and no Data Agent code reaches it, or the reads behind it.
 */
const SRC = join(__dirname, '..', '..', 'src');
const REACHES = /['"][^'"]*\/my-jobs(\.\w+)?['"]|\bMyJobs\w*\b|\.registered\(\)|jobs\/mine/;

const files = (dir: string) =>
  (readdirSync(join(SRC, dir), { recursive: true }) as string[])
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts'))
    .map((path) => ({ path: `${dir}/${path}`, text: readFileSync(join(SRC, dir, path), 'utf8') }));

describe('Work in progress (architecture)', () => {
  it.each(['mcp', 'oauth', 'data-agent'])('nothing under %s reaches it', (dir) => {
    const found = files(dir);
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ text }) => REACHES.test(text)).map(({ path }) => path)).toEqual([]);
  });

  it('only its service asks the runner for the job types', () => {
    const asks = files('.').filter(({ text }) => /\.registered\(\)/.test(text));
    expect(asks.map(({ path }) => path)).toEqual(['./jobs/my-jobs.service.ts']);
  });

  it('the rule finds a reader (self-test)', () => {
    expect(REACHES.test("import { MyJobsService } from '../jobs/my-jobs.service';")).toBe(true);
    expect(REACHES.test("import { LIVE_FIRST } from '../common/jobs/my-jobs';")).toBe(true);
    expect(REACHES.test("import { JobRunner } from '../common/jobs/job-runner';")).toBe(false);
  });
});
