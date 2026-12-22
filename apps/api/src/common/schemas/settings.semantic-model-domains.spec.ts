import {
  mergeSemanticModelSettings,
  resolveSemanticModelSettings,
  semanticModelSettingsPatchSchema,
  semanticModelSettingsSchema,
} from './settings.schema';

describe('semanticModel.domains settings (SMQ.19)', () => {
  it('defaults to enabled with at most 12 domains', () => {
    expect(semanticModelSettingsSchema.parse({}).domains).toEqual({ enabled: true, max: 12 });
    expect(resolveSemanticModelSettings(undefined).domains).toEqual({ enabled: true, max: 12 });
  });

  it.each([
    [1, false],
    [2, true],
    [30, true],
    [31, false],
    [2.5, false],
  ])('max %p is valid: %p', (max, valid) => {
    expect(semanticModelSettingsSchema.safeParse({ domains: { max } }).success).toBe(valid);
    expect(semanticModelSettingsPatchSchema.safeParse({ domains: { max } }).success).toBe(valid);
  });

  it('rejects a non-boolean enabled and falls back to defaults for an invalid stored block', () => {
    expect(semanticModelSettingsSchema.safeParse({ domains: { enabled: 'yes' } }).success).toBe(false);
    expect(resolveSemanticModelSettings({ domains: { max: 99 } }).domains).toEqual({ enabled: true, max: 12 });
  });

  it('merges a patch without touching the other sub-blocks', () => {
    const current = resolveSemanticModelSettings({ profiling: { sampleRows: 500 } });
    const next = mergeSemanticModelSettings(current, semanticModelSettingsPatchSchema.parse({ domains: { enabled: false } }));
    expect(next.domains).toEqual({ enabled: false, max: 12 });
    expect(next.profiling.sampleRows).toBe(500);
    expect(mergeSemanticModelSettings(next, semanticModelSettingsPatchSchema.parse({ domains: { max: 5 } })).domains).toEqual({ enabled: false, max: 5 });
  });
});
