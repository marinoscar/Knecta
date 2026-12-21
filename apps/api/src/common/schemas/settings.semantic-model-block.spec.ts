import {
  mergeSemanticModelSettings,
  resolveSemanticModelSettings,
  semanticModelSettingsPatchSchema,
  semanticModelSettingsSchema,
  systemSettingsSchema,
} from './settings.schema';

describe('semanticModel settings block (SMQ.6)', () => {
  it('defaults profiling and describe settings', () => {
    expect(resolveSemanticModelSettings(undefined)).toEqual({
      profiling: { sampleRows: 1000, maxSampleValues: 5 },
      describe: { columnsPerCall: 40 },
      proveRelationships: { enabled: true },
    });
    expect(resolveSemanticModelSettings({ profiling: { sampleRows: 200 } }).profiling).toEqual({ sampleRows: 200, maxSampleValues: 5 });
  });

  it('falls back to the defaults for an invalid stored block', () => {
    expect(resolveSemanticModelSettings({ profiling: { sampleRows: -1 } })).toEqual(semanticModelSettingsSchema.parse({}));
  });

  it('validates bounds', () => {
    expect(semanticModelSettingsSchema.safeParse({ profiling: { sampleRows: 5 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ profiling: { maxSampleValues: 21 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ describe: { columnsPerCall: 4 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ profiling: { maxSampleValues: 0 } }).success).toBe(true);
  });

  it('merges a patch per sub-block', () => {
    const current = resolveSemanticModelSettings({ profiling: { sampleRows: 500, maxSampleValues: 3 } });
    const patch = semanticModelSettingsPatchSchema.parse({ profiling: { maxSampleValues: 0 } });
    expect(mergeSemanticModelSettings(current, patch)).toEqual({
      profiling: { sampleRows: 500, maxSampleValues: 0 },
      describe: { columnsPerCall: 40 },
      proveRelationships: { enabled: true },
    });
  });

  it('is an optional block of the system settings', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.safeParse(base).success).toBe(true);
    const parsed = systemSettingsSchema.parse({ ...base, semanticModel: { describe: { columnsPerCall: 20 } } });
    expect(parsed.semanticModel).toEqual({ profiling: { sampleRows: 1000, maxSampleValues: 5 }, describe: { columnsPerCall: 20 }, proveRelationships: { enabled: true } });
  });

  it('switches the relationship proof (SMQ.7): default on, patchable', () => {
    const current = resolveSemanticModelSettings(undefined);
    expect(current.proveRelationships.enabled).toBe(true);
    const patch = semanticModelSettingsPatchSchema.parse({ proveRelationships: { enabled: false } });
    expect(mergeSemanticModelSettings(current, patch).proveRelationships).toEqual({ enabled: false });
    expect(semanticModelSettingsSchema.safeParse({ proveRelationships: { enabled: 'yes' } }).success).toBe(false);
  });
});
