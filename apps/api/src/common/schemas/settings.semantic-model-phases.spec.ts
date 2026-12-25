import { systemSettingsSchema, semanticModelAgentConfigSchema, agentPhasesSchema } from './settings.schema';
import { updateSystemSettingsSchema, patchSystemSettingsSchema } from '../../settings/dto/update-system-settings.dto';

/** SMQ.3 (#311): agentConfigs.semanticModel has its own phase list. */
describe('agentConfigs.semanticModel phases', () => {
  const base = { ui: { allowUserThemeOverride: true }, features: {} };

  it('accepts every semantic model phase', () => {
    const phases = {
      describe: { model: 'gpt-5.2', reasoningLevel: 'low', temperature: 0.1 },
      relationships: { model: 'gpt-5.5' },
      metrics: { reasoningLevel: 'high' },
      verifier: { temperature: 0 },
      repair: {},
    };
    const value = { ...base, agentConfigs: { semanticModel: { openai: { model: 'gpt-5.5', phases } } } };
    expect(systemSettingsSchema.parse(value).agentConfigs?.semanticModel?.openai?.phases).toEqual(phases);
    expect(updateSystemSettingsSchema.safeParse(value).success).toBe(true);
    expect(patchSystemSettingsSchema.safeParse({ agentConfigs: value.agentConfigs }).success).toBe(true);
  });

  it('refuses a Data Agent phase name under semanticModel', () => {
    const bad = { openai: { phases: { router: { model: 'x' } } } };
    expect(semanticModelAgentConfigSchema.safeParse(bad).success).toBe(false);
    expect(systemSettingsSchema.safeParse({ ...base, agentConfigs: { semanticModel: bad } }).success).toBe(false);
    expect(updateSystemSettingsSchema.safeParse({ ...base, agentConfigs: { semanticModel: bad } }).success).toBe(false);
  });

  it('pins the Data Agent phase list', () => {
    expect(Object.keys(agentPhasesSchema.shape).sort()).toEqual(
      ['chart', 'explainer', 'planner', 'repair', 'research_investigate', 'research_reflect', 'research_scope', 'router', 'sql', 'verifier'],
    );
    const ok = { ...base, agentConfigs: { dataAgent: { openai: { phases: { router: { model: 'x' } } } } } };
    expect(systemSettingsSchema.safeParse(ok).success).toBe(true);
  });

  it('refuses an out-of-range phase temperature', () => {
    const bad = { openai: { phases: { describe: { temperature: 3 } } } };
    expect(semanticModelAgentConfigSchema.safeParse(bad).success).toBe(false);
  });
});
