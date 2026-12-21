import { armTrialTimeoutSeconds, RESEARCH_REPORT_GRACE_SECONDS, snapshotResearchMaxDuration } from '../trial-timeout';

describe('armTrialTimeoutSeconds (DRD.2, #448)', () => {
  it('a standard or schema-only arm keeps trialTimeoutSeconds', () => {
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology' }, 300)).toBe(180);
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology', agentMode: 'standard' }, 300)).toBe(180);
    expect(armTrialTimeoutSeconds(180, { mode: 'schema_only', agentMode: 'deep_research' }, 300)).toBe(180);
  });

  it('a deep_research arm gets max(trialTimeoutSeconds, maxDurationSeconds + grace)', () => {
    expect(RESEARCH_REPORT_GRACE_SECONDS).toBe(60);
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology', agentMode: 'deep_research' }, 300)).toBe(360);
    expect(armTrialTimeoutSeconds(900, { mode: 'ontology', agentMode: 'deep_research' }, 300)).toBe(900);
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology', agentMode: 'deep_research' }, 1800)).toBe(1860);
  });

  it('without a research duration a deep_research arm keeps trialTimeoutSeconds', () => {
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology', agentMode: 'deep_research' }, null)).toBe(180);
    expect(armTrialTimeoutSeconds(180, { mode: 'ontology', agentMode: 'deep_research' }, undefined)).toBe(180);
  });
});

describe('snapshotResearchMaxDuration', () => {
  it('reads dataAgent.research.maxDurationSeconds of a settings snapshot, else null', () => {
    expect(snapshotResearchMaxDuration({ dataAgent: { research: { maxDurationSeconds: 120 } } })).toBe(120);
    expect(snapshotResearchMaxDuration({ dataAgent: { research: {} } })).toBeNull();
    expect(snapshotResearchMaxDuration({ dataAgent: null })).toBeNull();
    expect(snapshotResearchMaxDuration(null)).toBeNull();
  });
});
