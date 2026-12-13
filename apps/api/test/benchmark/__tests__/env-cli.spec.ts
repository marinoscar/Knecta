import { benchmarkProvider, checkEnvironment } from '../lib/env';
import { parseArgs } from '../lib/cli';

const full = {
  POSTGRES_HOST: 'db',
  NEO4J_HOST: 'neo',
  NEO4J_PASSWORD: 'pw',
  ENCRYPTION_KEY: 'k'.repeat(32),
  JWT_SECRET: 's'.repeat(32),
  OPENAI_API_KEY: 'sk-test',
} as NodeJS.ProcessEnv;

describe('checkEnvironment', () => {
  it('passes with a complete OpenAI environment', () => {
    expect(checkEnvironment(full)).toEqual({ ok: true, missing: [], messages: [] });
  });

  it('names every missing variable', () => {
    const result = checkEnvironment({} as NodeJS.ProcessEnv);
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(
      expect.arrayContaining(['POSTGRES_HOST', 'NEO4J_HOST', 'NEO4J_PASSWORD', 'ENCRYPTION_KEY', 'JWT_SECRET', 'OPENAI_API_KEY']),
    );
    expect(result.messages.join('\n')).toContain('POSTGRES_HOST is not set');
  });

  it('requires the key of the chosen provider and OpenAI for embeddings', () => {
    const env = { ...full, BENCHMARK_LLM_PROVIDER: 'anthropic', OPENAI_API_KEY: undefined } as NodeJS.ProcessEnv;
    const result = checkEnvironment(env);
    expect(result.missing).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']));
  });

  it('rejects a provider that has no env configuration', () => {
    const result = checkEnvironment({ ...full, BENCHMARK_LLM_PROVIDER: 'snowflake' } as NodeJS.ProcessEnv);
    expect(result.ok).toBe(false);
    expect(result.messages.join('\n')).toContain('snowflake');
  });

  it('reads the provider from BENCHMARK_LLM_PROVIDER, then LLM_DEFAULT_PROVIDER', () => {
    expect(benchmarkProvider({ LLM_DEFAULT_PROVIDER: 'azure' } as NodeJS.ProcessEnv)).toBe('azure');
    expect(benchmarkProvider({ BENCHMARK_LLM_PROVIDER: 'anthropic', LLM_DEFAULT_PROVIDER: 'azure' } as NodeJS.ProcessEnv)).toBe('anthropic');
    expect(benchmarkProvider({} as NodeJS.ProcessEnv)).toBe('openai');
  });
});

describe('parseArgs', () => {
  it('has defaults', () => {
    expect(parseArgs([])).toMatchObject({ runs: 3, category: null, ids: [], compare: null, skipFixture: false });
  });

  it('parses flags in both forms', () => {
    const o = parseArgs(['--runs', '5', '--category=join_2', '--id', 'a,b', '--limit', '4', '--out', 'x', '--compare', 'old.json', '--skip-fixture']);
    expect(o).toMatchObject({ runs: 5, category: 'join_2', ids: ['a', 'b'], limit: 4, outDir: 'x', compare: 'old.json', skipFixture: true });
  });

  it('rejects bad values and unknown flags', () => {
    expect(() => parseArgs(['--runs', '0'])).toThrow(/positive integer/);
    expect(() => parseArgs(['--runs'])).toThrow(/positive integer/);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/);
    expect(() => parseArgs(['--current', 'a.json'])).toThrow(/--compare/);
  });
});
