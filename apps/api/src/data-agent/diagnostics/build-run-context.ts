import {
  DIAGNOSTICS_SCHEMA_VERSION,
  type AnswerVersions,
  type DiagnosticPhaseModel,
  type DiagnosticRunContext,
  type DiagnosticSettingsValue,
} from './types';

/** Plain inputs of `buildRunContext`: no service, no database. */
export interface RunContextInput {
  /** The deployed commit, already normalised (`parseCommit` of the About page); null or absent when not recorded. */
  commit?: string | null;
  /** The run's mode; absent means `standard`. */
  mode?: string | null;
  /** The type of the provider in use. */
  provider?: string | null;
  /** Model, effort and temperature per phase key (`LlmService.getPhaseModels().info`). */
  phaseInfo?: Record<string, unknown> | null;
  /** The effective `dataAgent` settings block. */
  dataAgentSettings?: unknown;
  /** The configuration the run used: that of its model, or the `agentConfigs.dataAgent` entry of the provider. */
  agentConfig?: unknown;
  /** Versions the answer was grounded on (DIAG2.1); every value is null when absent. */
  versions?: Partial<AnswerVersions> | null;
}

/** A settings string longer than this is not a switch or a name: it is left out. */
const MAX_SETTING_STRING = 100;
/** Nesting kept in a snapshot (the `dataAgent` block is three levels deep). */
const MAX_SETTING_DEPTH = 6;
/** A key that could hold a secret is never copied, whatever its value. */
const SECRET_KEY = /secret|password|passwd|credential|api[_-]?key|access[_-]?key|private[_-]?key|authorization|bearer|cookie|dsn/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A snapshot of a settings object that is safe to store with a message:
 * booleans, finite numbers, null and strings of at most 100 characters are
 * kept; a list is replaced by `<key>Count` (so `valueIndex.denyPatterns`
 * becomes `denyPatternsCount`, never the patterns); a key that could name a
 * secret is dropped; anything else (functions, dates, long text) is dropped.
 */
export function snapshotSettings(value: unknown, depth = 0): { [key: string]: DiagnosticSettingsValue } {
  const out: { [key: string]: DiagnosticSettingsValue } = {};
  if (!isPlainObject(value) || depth >= MAX_SETTING_DEPTH) return out;
  for (const key of Object.keys(value).sort()) {
    if (SECRET_KEY.test(key)) continue;
    const v = value[key];
    if (v === null || typeof v === 'boolean') {
      out[key] = v;
    } else if (typeof v === 'number') {
      if (Number.isFinite(v)) out[key] = v;
    } else if (typeof v === 'string') {
      if (v.length <= MAX_SETTING_STRING) out[key] = v;
    } else if (Array.isArray(v)) {
      out[`${key}Count`] = v.length;
    } else if (isPlainObject(v)) {
      out[key] = snapshotSettings(v, depth + 1);
    }
  }
  return out;
}

function phaseModels(phaseInfo: Record<string, unknown> | null | undefined): Record<string, DiagnosticPhaseModel> {
  const out: Record<string, DiagnosticPhaseModel> = {};
  if (!isPlainObject(phaseInfo)) return out;
  for (const phase of Object.keys(phaseInfo).sort()) {
    const info = phaseInfo[phase];
    if (!isPlainObject(info) || typeof info.model !== 'string' || !info.model) continue;
    out[phase] = {
      model: info.model.slice(0, MAX_SETTING_STRING),
      reasoningEffort: typeof info.reasoningEffort === 'string' ? info.reasoningEffort.slice(0, MAX_SETTING_STRING) : null,
      ...(typeof info.temperature === 'number' && Number.isFinite(info.temperature) ? { temperature: info.temperature } : {}),
    };
  }
  return out;
}

function versionsOf(v: Partial<AnswerVersions> | null | undefined): AnswerVersions {
  const text = (x: unknown) => (typeof x === 'string' && x ? x.slice(0, MAX_SETTING_STRING) : null);
  const number = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  return {
    semanticModelId: text(v?.semanticModelId),
    semanticModelVersion: number(v?.semanticModelVersion),
    ontologySourceModelHash: text(v?.ontologySourceModelHash),
    ontologyOutOfDate: typeof v?.ontologyOutOfDate === 'boolean' ? v.ontologyOutOfDate : null,
    businessLayerVersion: number(v?.businessLayerVersion),
    graphVersion: number(v?.graphVersion),
  };
}

/**
 * `metadata.diagnostics.context` (DIAG.1, #515): the commit, mode, provider,
 * model of each phase and the effective settings of one run. Pure: the same
 * input gives the same object. Holds no secret, no credential and no deny
 * pattern (only their count).
 */
export function buildRunContext(input: RunContextInput): DiagnosticRunContext {
  const agentConfig = isPlainObject(input.agentConfig) ? snapshotSettings(input.agentConfig) : null;
  return {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    commit: typeof input.commit === 'string' && input.commit ? input.commit : null,
    mode: input.mode === 'deep_research' ? 'deep_research' : 'standard',
    provider: typeof input.provider === 'string' && input.provider ? input.provider.slice(0, MAX_SETTING_STRING) : null,
    modelsByPhase: phaseModels(input.phaseInfo),
    versions: versionsOf(input.versions),
    settings: {
      dataAgent: snapshotSettings(input.dataAgentSettings),
      agentConfig,
    },
  };
}
