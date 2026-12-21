/** The start body's arm `agentMode` (DA4.15): optional, ontology arms only. */
import { benchmarkArmBodySchema } from '../benchmarks.dto';

describe('benchmarkArmBodySchema agentMode', () => {
  it('accepts deep_research and standard on an ontology arm, and leaves it absent by default', () => {
    expect(benchmarkArmBodySchema.parse({ provider: 'openai', agentMode: 'deep_research' }).agentMode).toBe('deep_research');
    expect(benchmarkArmBodySchema.parse({ provider: 'openai', agentMode: 'standard' }).agentMode).toBe('standard');
    expect(benchmarkArmBodySchema.parse({ provider: 'openai' })).not.toHaveProperty('agentMode');
  });

  it('refuses deep_research on a schema_only arm and an unknown mode', () => {
    const control = benchmarkArmBodySchema.safeParse({ provider: 'openai', mode: 'schema_only', agentMode: 'deep_research' });
    expect(control.success).toBe(false);
    expect(control.success ? [] : control.error.issues.map((i) => i.path.join('.'))).toContain('agentMode');
    expect(benchmarkArmBodySchema.safeParse({ provider: 'openai', agentMode: 'fast' }).success).toBe(false);
  });
});
