/**
 * The LLM configuration an arm answers with (BM.8, #245; docs/specs/BENCHMARKS.md §8.1).
 *
 * Base: `agentConfigs.dataAgent[arm.provider]` of the benchmark's settings
 * snapshot (the live settings when no snapshot was taken), per-phase entries
 * included (the command-line runner ignores them). On top: the arm's model
 * and its per-phase overrides.
 *
 * When the arm names a model, it replaces the provider-level model and the
 * model of every snapshot phase entry (their effort and temperature stay):
 * an arm "on model X" answers on X unless the arm itself says otherwise for
 * a phase. The arm's own phase entries win over everything.
 */
import type { LlmModelConfig } from '../../llm/llm.service';
import type { BenchmarkArm } from '../benchmarks.schemas';

type PhaseEntry = { model?: string; reasoningLevel?: string; temperature?: number };

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `agentConfigs.dataAgent[provider]` of a settings document (snapshot or live), or null. */
export function providerConfigFromSettings(settings: unknown, provider: string): LlmModelConfig | null {
  if (!isObject(settings)) return null;
  const agentConfigs = isObject(settings.agentConfigs) ? settings.agentConfigs : null;
  const dataAgent = agentConfigs && isObject(agentConfigs.dataAgent) ? agentConfigs.dataAgent : null;
  const entry = dataAgent && isObject(dataAgent[provider]) ? dataAgent[provider] : null;
  return entry ? (JSON.parse(JSON.stringify(entry)) as LlmModelConfig) : null;
}

/** True when the snapshot carries an `agentConfigs` block (it was taken). */
export function snapshotHasAgentConfigs(snapshot: unknown): boolean {
  return isObject(snapshot) && isObject(snapshot.agentConfigs);
}

export function buildArmProviderConfig(base: LlmModelConfig | null, arm: Pick<BenchmarkArm, 'model' | 'phases'>): LlmModelConfig {
  const config: LlmModelConfig = { ...(base ?? {}) };
  const phases: Record<string, PhaseEntry> = {};
  for (const [phase, entry] of Object.entries((base?.phases ?? {}) as Record<string, PhaseEntry | undefined>)) {
    if (!entry) continue;
    const copy = { ...entry };
    if (arm.model) delete copy.model;
    phases[phase] = copy;
  }
  if (arm.model) config.model = arm.model;
  for (const [phase, entry] of Object.entries((arm.phases ?? {}) as Record<string, PhaseEntry | undefined>)) {
    if (!entry) continue;
    phases[phase] = { ...(phases[phase] ?? {}), ...entry };
  }
  if (Object.keys(phases).length > 0) config.phases = phases as LlmModelConfig['phases'];
  else delete config.phases;
  return config;
}
