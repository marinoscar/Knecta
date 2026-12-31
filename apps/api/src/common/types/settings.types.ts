import type {
  AccessSettings,
  AiUsageSettings,
  ApiDocsSettings,
  AuthSettings,
  BenchmarksSettings,
  ChangeHistorySettings,
  DataAgentSettings,
  LlmSettings,
  McpSettings,
  OntologyDoctorSettings,
  SemanticModelSettings,
} from '../schemas/settings.schema';
import { AgentPhasesConfig, SemanticModelPhasesConfig } from './agent-phases';

// =============================================================================
// Settings Type Definitions
// =============================================================================

/**
 * User settings schema - stored in user_settings.value JSONB
 */
export interface UserSettingsValue {
  theme: 'light' | 'dark' | 'system';
  profile: {
    displayName?: string;
    useProviderImage: boolean;
    customImageUrl?: string | null;
  };
  /** Read only, see `userSettingsSchema`. */
  defaultProvider?: string;
  notifications?: {
    browser?: boolean;
    email?: boolean;
    sms?: boolean;
  };
  /** Data Agent display choices (DA5.2, #472). */
  dataAgent?: {
    activityLogOpen?: boolean;
  };
  /** IANA zone id or `UTC` (TZ.1); no default. */
  timeZone?: string;
}

/**
 * Per-provider LLM tuning configuration for an agent
 */
export interface AgentProviderConfig {
  temperature?: number;
  model?: string;
  reasoningLevel?: string;
  /** Per-phase model and effort (Data Agent, DA2.9) */
  phases?: AgentPhasesConfig;
}

/** Provider-level values plus the semantic model phases (SMQ.3, #311). */
export interface SemanticModelProviderConfig extends Omit<AgentProviderConfig, 'phases'> {
  phases?: SemanticModelPhasesConfig;
}

/**
 * Agent-level configs: maps provider key → tuning config
 * Supports any agent type (dataAgent, semanticModel, etc.)
 */
export interface AgentConfigs {
  dataAgent?: Record<string, AgentProviderConfig | undefined>;
  semanticModel?: Record<string, SemanticModelProviderConfig | undefined>;
}

/**
 * System settings schema - stored in system_settings.value JSONB
 */
export interface SystemSettingsValue {
  ui: {
    allowUserThemeOverride: boolean;
  };
  features: {
    [key: string]: boolean;
  };
  agentConfigs?: AgentConfigs;
  notifications?: {
    email?: { enabled: boolean };
    sms?: { enabled: boolean };
  };
  mcp?: McpSettings;
  dataAgent?: DataAgentSettings;
  benchmarks?: BenchmarksSettings;
  auth?: AuthSettings;
  semanticModel?: SemanticModelSettings;
  ontologyDoctor?: OntologyDoctorSettings;
  apiDocs?: ApiDocsSettings;
  aiUsage?: AiUsageSettings;
  changeHistory?: ChangeHistorySettings;
  access?: AccessSettings;
  llm?: LlmSettings;
}

/**
 * Default user settings
 */
export const DEFAULT_USER_SETTINGS: UserSettingsValue = {
  theme: 'system',
  profile: {
    useProviderImage: true,
  },
};

/**
 * Default system settings
 */
export const DEFAULT_SYSTEM_SETTINGS: SystemSettingsValue = {
  ui: {
    allowUserThemeOverride: true,
  },
  features: {},
};
