import type { CanSaveVerified } from './answers';
import type { DataGapItem, PartialGap } from './dataGaps';
import type { JobProgressView } from './jobProgress';
import type { McpSystemSettings } from './oauth';
import type { UserSignInMethod } from './account-security';
import type { RunProgress } from '../services/semanticModelRunProgress';
import type { ContextPartInput } from '../services/semanticModelSuggestions';

export interface Role {
  name: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string | null;
  profileImageUrl: string | null;
  roles: Role[];
  permissions: string[];
  isActive: boolean;
  createdAt: string;
  /**
   * The first administrator (`INITIAL_ADMIN_EMAIL` with the Admin role): the
   * only one who can switch password sign-in (#477). Absent on an older API.
   */
  isSuperAdmin?: boolean;
  /** The profile time zone (an IANA id or "UTC"); null while none is chosen. */
  timeZone: string | null;
}

export interface UserSettings {
  theme: 'light' | 'dark' | 'system';
  profile: {
    displayName?: string;
    useProviderImage: boolean;
    customImageUrl?: string | null;
  };
  /** IANA zone id or "UTC"; absent while not chosen. */
  timeZone?: string;
  /** The model new questions start with (#1394); absent or null while not chosen. */
  defaultModelId?: string | null;
  notifications?: {
    browser?: boolean;
    email?: boolean;
    sms?: boolean;
  };
  /** Data Agent display choices (DA5.2, #472). */
  dataAgent?: {
    /** The activity log under the line is open (default closed). */
    activityLogOpen?: boolean;
  };
  updatedAt: string;
  version: number;
}

/** Data Agent phases that can have their own model and effort (DA2.9). */
export type DataAgentModelPhase =
  | 'router'
  | 'planner'
  | 'sql'
  | 'repair'
  | 'verifier'
  | 'explainer'
  | 'chart'
  | 'research_scope'
  | 'research_reflect'
  | 'research_investigate';

export interface AgentPhaseConfig {
  model?: string;
  reasoningLevel?: string;
  temperature?: number;
}

/**
 * Semantic model phases that can have their own model and effort (SMQ.3), as
 * the API lists them (`apps/api/src/common/types/agent-phases.ts`).
 * `queryDraft` drafts the query of a dataset (QDS.5, #671).
 */
export type SemanticModelPhase = 'describe' | 'relationships' | 'metrics' | 'verifier' | 'repair' | 'domains' | 'suggest' | 'queryDraft';

export type AgentPhase = DataAgentModelPhase | SemanticModelPhase;

export type AgentPhasesConfig = Partial<Record<AgentPhase, AgentPhaseConfig>>;

export interface AgentProviderConfig {
  temperature?: number;
  model?: string;
  reasoningLevel?: string;
  customBudget?: number;  // Frontend-only for Anthropic UI
  /** Per-phase model and effort (Data Agent only). */
  phases?: AgentPhasesConfig;
}

export interface SystemSettings {
  ui: {
    allowUserThemeOverride: boolean;
  };
  features: Record<string, boolean>;
  agentConfigs?: {
    dataAgent?: Record<string, AgentProviderConfig>;
    semanticModel?: Record<string, AgentProviderConfig>;
  };
  notifications?: {
    email?: { enabled: boolean };
    sms?: { enabled: boolean };
  };
  /** MCP for hosted AI clients (epic #92); absent on rows saved before it. */
  mcp?: McpSystemSettings;
  /** Data Agent settings (epic #108); the API fills defaults. */
  dataAgent?: DataAgentSystemSettings;
  /** Benchmarks (epic #237); the API fills defaults. */
  benchmarks?: BenchmarksSystemSettings;
  /** Semantic model generation (epic #308); the API fills defaults. Only the blocks the web edits are typed. */
  semanticModel?: SemanticModelSystemSettings;
  /** Password sign-in settings (AUTH.8, epic #381); the API fills defaults. */
  auth?: AuthSystemSettings;
  /** Ontology Doctor (epic #565); the API fills defaults. */
  ontologyDoctor?: OntologyDoctorSystemSettings;
  /** The API reference (#808); the API fills defaults. */
  apiDocs?: ApiDocsSystemSettings;
  /** Token budgets and the retention of AI usage (epic #984); the API fills defaults. */
  aiUsage?: AiUsageSystemSettings;
  /** How long change history is kept (epic #1146); the API fills defaults. */
  changeHistory?: ChangeHistorySystemSettings;
  /** The access switches (epic #1372); the API fills defaults. */
  access?: AccessSystemSettings;
  /** How Knecta calls the providers (#1562); the API fills defaults. */
  llm?: LlmSystemSettings;
  updatedAt: string;
  updatedBy: { id: string; email: string } | null;
  version: number;
}

/** The API reference at `/api/docs` and `/api/openapi.json` (#808): both answer 404 while off. */
export interface ApiDocsSystemSettings {
  enabled: boolean;
}

/** How Knecta calls the providers (#1562, #1563). A PATCH holds only the key it changes; a key that is absent reads as its default. */
export interface LlmSystemSettings {
  /** Default on. Off: calls to OpenAI go through Chat Completions. Azure OpenAI and the others are not affected. */
  openaiResponsesApi?: { enabled: boolean };
  /** Default off: chat calls to Azure OpenAI go through Chat Completions with the saved API version. On: the v1 address of the endpoint. */
  azureOpenaiResponsesApi?: { enabled: boolean };
}

/** Token budgets and the retention of AI usage (epic #984). */
export interface AiUsageSystemSettings {
  /** Tokens a day for everyone without a cap of their own; null: no limit. */
  defaultDailyTokenCap: number | null;
  /** Percent of the cap at which a person is warned (50 to 95). */
  warnAtPercent: number;
  /** Days usage is kept; 0 keeps everything. */
  retentionDays: number;
}

/** The access switches (ACC.8, #1382). */
export interface AccessSystemSettings {
  /** Off: no new public link to a chat, and existing links do not open. */
  publicChatLinks: { enabled: boolean };
  /** Contributors create connections and test new settings, not only administrators. */
  contributorsCreateConnections: boolean;
}

/** Change history of semantic models and business ontologies (epic #1146). */
export interface ChangeHistorySystemSettings {
  /** Days a version is kept; 0 keeps everything. */
  retentionDays: number;
  /** A full copy every this many versions. */
  fullCopyEvery: number;
}

/** The value index (DA2.14): distinct values of low-cardinality text columns. */
export interface ValueIndexSettings {
  enabled: boolean;
  maxValuesPerField: number;
  maxFieldsPerOntology: number;
  denyPatterns: string[];
}

export interface BenchmarkPriceOverride {
  provider: string;
  model: string;
  /** USD per million tokens. */
  inputPerMTok: number;
  cachedInputPerMTok?: number;
  outputPerMTok: number;
  /** YYYY-MM-DD; the override applies from this date. */
  effectiveDate?: string;
}

/** Password policy and lockout (`auth.password`, AUTH.8). */
export interface PasswordSystemSettings {
  /** Integer 8-128, default 12. */
  minLength: number;
  /** Default true. */
  blockCommon: boolean;
  /** Integer 3-20, default 5. */
  lockoutThreshold: number;
  /** Integer 1-1440, default 15. */
  lockoutMinutes: number;
  /**
   * Password sign-in switch (#477, default false). Changed only through
   * `PUT /api/admin/auth/password-sign-in`; the settings routes refuse a
   * differing value (400 `USE_SIGN_IN_METHOD_ROUTE`), so never send it.
   */
  enabled?: boolean;
}

export interface AuthSystemSettings {
  password: PasswordSystemSettings;
}

/**
 * `ontologyDoctor` in the system settings (epic #565). Ranges and defaults
 * follow `ontologyDoctorSettingsSchema` in
 * apps/api/src/common/schemas/settings.schema.ts.
 */
export interface OntologyDoctorSystemSettings {
  enabled: boolean;
  /** Each time is `HH:mm` in its zone; `fullWeekday` 0 is Sunday, a weekday in `fullTimeZone`. */
  schedule: {
    enabled: boolean;
    quickTime: string;
    quickTimeZone: string;
    fullWeekday: number;
    fullTime: string;
    fullTimeZone: string;
  };
  quick: { timeoutSeconds: number; maxQueryDatasets: number };
  full: {
    timeoutSeconds: number;
    maxRelationships: number;
    maxMetrics: number;
    maxVerifiedQueries: number;
    concurrency: number;
    orphanWarnPercent: number;
  };
  retention: { runsPerOntology: number };
  renameSuggestion: { enabled: boolean };
}

/** What the settings PATCH takes: of the schedule, only the keys that changed. */
export type OntologyDoctorSettingsPatch = Omit<OntologyDoctorSystemSettings, 'schedule'> & {
  schedule?: Partial<OntologyDoctorSystemSettings['schedule']>;
};

export interface BenchmarksSystemSettings {
  enabled: boolean;
  defaultTrials: number;
  defaultBudgetUsd: number;
  trialTimeoutSeconds: number;
  healthMaxErrorRate: number;
  maxArms: number;
  prices?: BenchmarkPriceOverride[];
}

/**
 * Limits of a Deep research run (epic #333, DRD.1 #447): `dataAgent.research` in the
 * system settings. Ranges and defaults follow `researchSettingsSchema` in
 * apps/api/src/common/schemas/settings.schema.ts.
 */
export interface ResearchSettings {
  maxSubQuestions: number;
  maxQueries: number;
  maxLlmCalls: number;
  maxConceptToolCalls: number;
  maxDurationSeconds: number;
  maxParallel: number;
  budgetUsd: number;
  intermediateRowCap: number;
  /** Absent only in a response of an older API. */
  investigation?: ResearchInvestigationSettings;
}

/**
 * How a sub-question is investigated (#858): in one pass (`pipeline`), or with
 * the agent searching again and probing (`tools`, the default since #970), and its
 * limits per sub-question.
 */
export interface ResearchInvestigationSettings {
  mode: 'pipeline' | 'tools';
  maxToolCallsPerSubQuestion: number;
  maxProbesPerSubQuestion: number;
  probeRowCap: number;
}

/**
 * `semanticModel.domains` (SMQ.19, #482): whether a generation run suggests a
 * business domain per dataset, and the most domains a suggestion may hold
 * (2 to 30). Defaults in apps/api/src/common/schemas/settings.schema.ts.
 */
export interface SemanticModelDomainsSettings {
  enabled: boolean;
  max: number;
}

/**
 * `semanticModel.queryDatasets` (QDS.2, #668): datasets whose source is a
 * read-only query. Ranges and defaults follow
 * apps/api/src/common/schemas/settings.schema.ts.
 */
export interface SemanticModelQueryDatasetsSettings {
  enabled: boolean;
  /** Characters of a query, 1000 to 100000. */
  maxQueryLength: number;
  /** Rows a test shows, 1 to 200. */
  testRowLimit: number;
  /** Seconds a test may take, 5 to 300. */
  testTimeoutSeconds: number;
  ai: { enabled: boolean };
}

/**
 * `semanticModel.crossSource` (SMC.10, #645): relationships between tables of
 * different connections. `sampleKeys` (100 to 100,000) is the most distinct key
 * values read per check, `maxCandidates` (0 to 200) the most pairs checked per
 * run. Defaults in apps/api/src/common/schemas/settings.schema.ts.
 */
export interface SemanticModelCrossSourceSettings {
  enabled: boolean;
  sampleKeys: number;
  maxCandidates: number;
}

/** `semanticModel.traces` (#741): days the traces of AI suggestions and drafts are kept; 0 keeps everything, else 7 to 3650. */
export interface SemanticModelTracesSettings {
  retentionDays: number;
}

/**
 * `semanticModel.llm`: the limits of one model call; 0 is no limit for each. The time of a call of a
 * suggestion or draft (10-1800 s, #828), and the output tokens of every call (1,000-128,000, #845).
 */
export interface SemanticModelLlmSettings {
  callTimeoutSeconds: number;
  maxOutputTokens: number;
}

/** `semanticModel.context.files` (#1337): the largest PDF (1-50 MB) and the most pages (10-5000) that are read. */
export interface SemanticModelContextFilesSettings {
  maxPdfMb: number;
  maxPages: number;
}

/** `semanticModel.evidence.queryHistory` (#1349): query history for all connections; each has its own switch besides. */
export interface QueryHistorySystemSettings {
  enabled: boolean;
  /** 7-365: what a connection starts with. */
  defaultDays: number;
  /** 1,000-500,000: read per connection in a run. */
  maxStatements: number;
}

export interface SemanticModelSystemSettings {
  domains?: SemanticModelDomainsSettings;
  queryDatasets?: Partial<Omit<SemanticModelQueryDatasetsSettings, 'ai'>> & { ai?: { enabled?: boolean } };
  describe?: { columnsPerCall: number };
  crossSource?: SemanticModelCrossSourceSettings;
  traces?: SemanticModelTracesSettings;
  /** `randomSample` (#1345): random rows are profiled where the data source can give them; an older API does not know it. */
  profiling?: { randomSample?: boolean };
  /** A limit an older API does not know is absent. */
  llm?: Partial<SemanticModelLlmSettings>;
  /**
   * `wholeShare` and `callShare` (#1339): parts of the model's window. Up to the first, every step reads the whole
   * context; the second is the most of it one call reads. An older API does not know them.
   */
  context?: { files?: Partial<SemanticModelContextFilesSettings>; wholeShare?: number; callShare?: number };
  /** #1347, #1348: learning from view definitions and SQL files; an older API does not know it, or not every key. */
  evidence?: { enabled?: boolean; views?: { enabled?: boolean }; minFingerprints?: number; queryHistory?: Partial<QueryHistorySystemSettings> };
  [key: string]: unknown;
}

/**
 * Live activity (DA5.1, #471): `dataAgent.activity` in the system settings.
 * Ranges and defaults follow `activitySettingsSchema` in
 * apps/api/src/common/schemas/settings.schema.ts.
 */
export interface ActivitySettings {
  enabled: boolean;
  slowCallSeconds: number;
  reasoningSummary: { enabled: boolean };
}

/**
 * `dataAgent.llm`: the limits of one model call; 0 is no limit for each. The
 * time without a new part of the reply (10-1800 s), the time of the whole
 * reply (30-3600 s, #846), the blank characters in a row (500-100,000, #846)
 * and the output tokens (1,000-128,000, #845).
 */
export interface DataAgentLlmSettings {
  callTimeoutSeconds: number;
  callMaxSeconds: number;
  degenerateOutputChars: number;
  maxOutputTokens: number;
}

export interface DataAgentSystemSettings {
  grounding?: { maxDatasets: number; schemaTokenBudget: number };
  valueIndex?: ValueIndexSettings;
  research?: ResearchSettings;
  activity?: ActivitySettings;
  llm?: DataAgentLlmSettings;
  diagnostics?: DiagnosticsSettings;
  /** Rating answers in chats (ANS.4, #975); absent on an older API: on. */
  feedback?: { enabled: boolean };
  /** Question usage (QU.3, #1054); absent on an older API. `retentionDays` 0 keeps everything, else 30-3650. */
  usage?: { enabled: boolean; retentionDays: number };
  /** Answer-time guards; only those the web edits are typed. */
  guards?: { sourceChanges?: SourceChangesGuardSettings; datasetsOnly?: DatasetsOnlyGuardSettings; periodCoverage?: PeriodCoverageGuardSettings; competingMeasures?: CompetingMeasuresGuardSettings; partialAnswer?: PartialAnswerGuardSettings; [key: string]: unknown };
  [key: string]: unknown;
}

/** `dataAgent.guards.competingMeasures` (#853): ask which dataset to use when several hold the measure; default off. */
export interface CompetingMeasuresGuardSettings {
  enabled: boolean;
}

/** `metadata.periodCoverage` (#855). Dates are ISO days, both ends included; null is an open or unknown end. */
export interface PeriodCoverage {
  overlap: 'full' | 'partial' | 'none' | 'inconclusive';
  filters: Array<{
    dataset: string;
    field: string;
    requested: { from: string | null; to: string | null };
    covered: { min: string | null; max: string | null };
    overlap: 'full' | 'partial' | 'none' | 'inconclusive';
    reason?: string;
    /** The day the covered dates were read, when that was before the answer. */
    readOn?: string;
    subQuestionId?: string;
    /** The question states no period (#962): the filter is the agent's own, and no data for it is a caveat, never a refusal. */
    assumed?: true;
  }>;
  reason?: string;
}

/** `dataAgent.guards.datasetsOnly` (#736): a query that reads anything but a dataset is not run; default on. */
export interface DatasetsOnlyGuardSettings {
  enabled: boolean;
}

/** `dataAgent.guards.periodCoverage` (#855): compares the period of a question with the dates the data has; default on. */
export interface PeriodCoverageGuardSettings {
  enabled: boolean;
}

/** `dataAgent.guards.partialAnswer` (BF.6, #1233): what happens when an attribute a question needs has no data; default observe. */
export interface PartialAnswerGuardSettings {
  mode: 'off' | 'observe' | 'on';
}

/** `dataAgent.guards.sourceChanges` (OD.17): default off; a check-up older than `maxAgeHours` (1 to 720) is not used. */
export interface SourceChangesGuardSettings {
  enabled: boolean;
  maxAgeHours: number;
}

/**
 * `dataAgent.diagnostics` (epic #514): the downloads switch (DIAG.3) and how
 * long model traces are kept (DIAG.5). Defaults in
 * apps/api/src/common/schemas/settings.schema.ts.
 */
export interface DiagnosticsSettings {
  /** Answers for administrators and the diagnostics downloads; default true. */
  enabled: boolean;
  /** Days model traces are kept: 0 keeps everything, else 7 to 3650; default 90. */
  retentionDays: number;
}

export interface AuthProvider {
  name: string;
  authUrl?: string;
  enabled?: boolean;
}

/** GET /api/auth/providers: enabled OAuth providers and the password switch. */
export interface AuthProvidersResponse {
  providers: AuthProvider[];
  /** Absent on an API older than epic #381: treat as switched off. */
  password?: { enabled: boolean };
}

export interface AllowedEmailEntry {
  id: string;
  email: string;
  addedBy: { id: string; email: string } | null;
  addedAt: string;
  claimedBy: { id: string; email: string } | null;
  claimedAt: string | null;
  notes: string | null;
}

export interface AllowlistResponse {
  items: AllowedEmailEntry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UserListItem {
  id: string;
  email: string;
  displayName: string | null;
  providerDisplayName: string | null;
  profileImageUrl: string | null;
  providerProfileImageUrl?: string | null;
  isActive: boolean;
  roles: string[];
  createdAt: string;
  updatedAt: string;
  /** Epic #381: the ways into the account; empty for an invited person. Absent on an older API. */
  signInMethods?: UserSignInMethod[];
  /** Epic #381: the password credential's state. */
  passwordStatus?: 'none' | 'set' | 'must_change' | 'locked';
  /** Epic #381: `invited` rows (id `invite:<allowlistId>`) are allowlist entries not yet claimed. */
  status?: 'active' | 'disabled' | 'invited';
  /** Epic #381: when a locked password sign-in unlocks. */
  lockedUntil?: string | null;
  /** Epic #984: tokens a day; null: no cap of their own. Absent on an older API. */
  dailyTokenCap?: number | null;
  /** Connections, semantic models and ontologies they own (ACC.6). Absent on an older API and for an invited person. */
  ownedItemCount?: number;
}

export interface UsersResponse {
  items: UserListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DeviceActivationInfo {
  userCode: string;
  clientInfo: {
    deviceName?: string;
    userAgent?: string;
    ipAddress?: string;
  };
  expiresAt: string;
}

export interface DeviceAuthorizationResponse {
  success: boolean;
  message: string;
}

// =============================================================================
// Database Connections
// =============================================================================

/** The three things a person owns and shares (docs/specs/ACCESS-CONTROL.md). */
export type OwnedItemType = 'connection' | 'semantic_model' | 'ontology';
/** What can be shared: those, and an LLM model, which has no owner (administrators share it). */
export type SharedItemType = OwnedItemType | 'ai_model';
/** What an owner gives; a connection and an LLM model take `use` only. */
export type GrantLevel = 'use' | 'edit';
/** What the reader may do with an item, each level with the ones before it. */
export type AccessLevel = GrantLevel | 'owner';

export interface ItemOwner {
  id: string;
  displayName: string | null;
}

/** The reader's access to an item, on lists and details. */
export interface ItemAccess {
  level: AccessLevel;
  /** Null when nobody owns it any more. */
  owner: ItemOwner | null;
  /** Only with level `owner`. */
  shared?: 'private' | 'some' | 'everyone';
}

/** The detail of a semantic model says also what of its data the reader reaches. */
export interface SemanticModelAccess extends ItemAccess {
  /** False: the reader may not use every connection the model reads. */
  canReadWarehouse?: boolean;
  /** From level `edit`: the sources whose connection the reader may not use. */
  missingSources?: { sourceKey: string; connectionName: string; ownerName: string | null }[];
}

export type DatabaseType = 'postgresql' | 'mysql' | 'sqlserver' | 'databricks' | 'snowflake' | 's3' | 'azure_blob';

export interface DataConnection {
  id: string;
  name: string;
  description: string | null;
  dbType: DatabaseType;
  // The optional fields are there only with access level `owner`
  host?: string;
  port?: number;
  databaseName: string | null;
  username?: string | null;
  hasCredential?: boolean;
  useSsl?: boolean;
  options?: Record<string, unknown> | null;
  lastTestedAt?: string | null;
  lastTestResult?: boolean | null;
  lastTestMessage?: string | null;
  /** What Knecta can do with this connection type; `discovery` false: it cannot list databases and tables. */
  capabilities?: { discovery: boolean };
  createdByUserId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  access?: ItemAccess;
}

/** `details` of the 409 `CONNECTION_IN_USE` that refuses a delete. */
export interface ConnectionInUseDetails {
  /** Those the person has access to. */
  semanticModels: { id: string; name: string }[];
  /** Models that use the connection and that the person has no access to. */
  hidden?: number;
  /** Live generation runs on the connection that have no semantic model yet. */
  activeRuns: number;
}

export interface CreateConnectionPayload {
  name: string;
  description?: string;
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

/** `null` clears a stored value; an absent key keeps it. */
export interface UpdateConnectionPayload {
  name?: string;
  description?: string | null;
  dbType?: DatabaseType;
  host?: string;
  port?: number;
  databaseName?: string | null;
  username?: string | null;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

export interface TestConnectionPayload {
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

export interface ConnectionsResponse {
  /** Whether you can create a connection now (ACC.8, #1382). Absent: administrators only. */
  canCreate?: boolean;
  items: DataConnection[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  latencyMs: number;
}

// ==========================================
// Semantic Models
// ==========================================

export type SemanticModelStatus = 'draft' | 'generating' | 'ready' | 'failed' | 'deleting';

export type RunStatus = 'pending' | 'planning' | 'executing' | 'completed' | 'failed' | 'cancelled';

/** Where tables of a model are (#639): one database of one connection, or all of them. */
export interface SemanticModelSource {
  /** Stable within the model: a dataset, a drift entry and a request name the source by it. */
  key: string;
  connectionId: string;
  connectionName: string;
  dbType: DatabaseType;
  /** Null: every database of the connection. */
  databaseName: string | null;
}

/** One connection and database of a run, by name (#646). */
export interface RunSourceInfo {
  /** The model's source; null while the run has no model, or when the model has no such source. */
  key: string | null;
  connectionId: string;
  /** Null, like `dbType`, when the connection no longer exists or the reader has no access to it. */
  connectionName: string | null;
  dbType: DatabaseType | null;
  databaseName: string | null;
}

/** The size of the context a run read, never its text (#646). */
export interface RunContextSummary {
  /** Null, like `files`, when the run did not record how its text was put together. */
  parts: number | null;
  files: number | null;
  characters: number;
}

/** Where the table of a new dataset is, as the authoring routes take it. */
export type SourceChoice = { sourceKey: string } | { connectionId: string; database: string };

/** A table of a regeneration. `schema.table` alone is in the model's first source. */
export type TableRequest =
  | string
  | { sourceKey: string; schema: string; table: string }
  | { connectionId: string; database: string; schema: string; table: string };

/** An ontology whose graph was built from an earlier state of its semantic model. */
export interface OntologyOutOfDate {
  id: string;
  name: string;
  /** Null when the version was not recorded. */
  builtFromVersion: number | null;
}

export interface SemanticModel {
  id: string;
  name: string;
  description: string | null;
  connectionId: string;
  databaseName: string;
  status: SemanticModelStatus;
  model: Record<string, unknown> | null;
  modelVersion: number;
  tableCount: number;
  fieldCount: number;
  relationshipCount: number;
  metricCount: number;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  connection?: {
    name: string;
    dbType: DatabaseType;
  };
  /** Every source of the model; the first is `connectionId` with `databaseName`. */
  sources?: SemanticModelSource[];
  /** Ossie spec version of the stored document (SMQ.4); null before the first validation. */
  specVersion?: string | null;
  /** Result of the Ossie schema check; null before the first validation. */
  specValid?: boolean | null;
  specProblems?: OssieSchemaProblem[] | null;
  specValidatedAt?: string | null;
  /** Outcome and failed tables of the newest generation run (SMQ.2); null without a run. */
  lastRun?: SemanticModelLastRun | null;
  /** Failed tables of every completed run that no later run recovered (SMQ.16), newest first. */
  failedTables?: { table: string; sourceKey?: string; database?: string; reasonCode: string; message: string; runId: string; sourceKind?: 'query'; dataset?: string }[];
  /** SMS.1: the model has a saved generation context (the text is read from `GET .../context`). */
  hasGenerationContext?: boolean;
  /** The deletion that runs or stopped (#826), while `status` is `deleting`; else null. Absent on older APIs. */
  deletion?: JobProgressView | null;
  access?: SemanticModelAccess;
}

/** One Ossie JSON Schema problem: where (a JSON Pointer) and what. */
export interface OssieSchemaProblem {
  pointer: string;
  message: string;
}

export interface SemanticModelLastRun {
  id: string;
  outcome: 'completed' | 'completed_with_warnings' | 'failed' | 'interrupted' | 'abandoned' | null;
  failedTables: { table: string; sourceKey?: string; database?: string; reasonCode: string; message: string; sourceKind?: 'query'; dataset?: string }[];
}

/** `POST /semantic-models/validate`: structural checks and the Ossie schema; nothing is saved. */
export interface SemanticModelValidation {
  isValid: boolean;
  fatalIssues: string[];
  fixedIssues: string[];
  warnings: string[];
  specVersion?: string;
  specValid?: boolean;
  problems?: OssieSchemaProblem[];
  truncated?: boolean;
}

export interface SemanticModelsResponse {
  items: SemanticModel[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SemanticModelRun {
  id: string;
  semanticModelId: string | null;
  connectionId: string;
  databaseName: string;
  selectedSchemas: string[];
  selectedTables: string[];
  /** The tables of the run, over any number of connections (#638); null or absent on an older run and on a regeneration. */
  selection?: TableReference[] | null;
  /** The connections and databases of the run; absent from an older API. */
  sources?: RunSourceInfo[] | null;
  contextSummary?: RunContextSummary | null;
  name: string | null;
  /** What the person wrote for the model, if anything. */
  description?: string | null;
  /** The generation context as one text. */
  instructions: string | null;
  /** The generation context as its parts, when the API answers them. */
  contextParts?: ContextPartInput[] | null;
  status: RunStatus;
  plan: Record<string, unknown> | null;
  /** Null only from an API before #821. */
  progress: RunProgress | null;
  /** The run report once the run ended (SMQ.2); a regeneration adds `regeneration` (SMQ.16). */
  report?: Record<string, unknown> | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A table of any connection, its names as the catalog gives them (they may hold dots). */
export interface TableReference {
  connectionId: string;
  database: string;
  schema: string;
  table: string;
}

export interface CreateRunPayload {
  /** Its name, tables and context become those of the run; the draft is deleted when the run starts. */
  draftId: string;
}

// ==========================================
// Discovery
// ==========================================

export interface ColumnInfo {
  name: string;
  dataType: string;
  nativeType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
  defaultValue?: string;
  maxLength?: number;
  numericPrecision?: number;
  numericScale?: number;
  comment?: string;
}

// ==========================================
// LLM Providers
// ==========================================

/** A model the person may use (`GET /api/llm/models`, in the order to show). */
export interface AvailableModel {
  id: string;
  name: string;
  description: string | null;
  provider: { id: string; name: string };
  isDefault: boolean;
  /** Whether it can search the web. Absent from a server of the version before. */
  webSearch?: boolean;
}

/** The model that was in use was taken away: `to` answers from now on (#1394). Both are display names. */
export interface ModelNotice {
  code: 'model_unavailable';
  from: string;
  to: string;
}

/** The model that wrote an answer, by its display name. */
export interface AnswerModel {
  id: string | null;
  name: string;
  provider?: string;
}

export type LLMProviderType = 'openai' | 'anthropic' | 'azure_openai' | 'snowflake_cortex' | 'databricks' | 'openai_compatible';

export interface LLMProviderInfo {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  model?: string;
  lastTestedAt?: string | null;
  lastTestResult?: boolean | null;
  lastTestMessage?: string | null;
  /** Null when never tested, or last tested before the checks existed (#849). */
  lastTestChecks?: LlmProviderTestChecks | null;
}

export type LlmTestCheckStatus = 'passed' | 'failed' | 'skipped';

export interface LlmTestCheck {
  status: LlmTestCheckStatus;
  message?: string;
}

/** What a provider test checks: a plain call, a structured reply and a function tool call. */
export interface LlmProviderTestChecks {
  connection: LlmTestCheck;
  structuredOutput: LlmTestCheck;
  toolCalling: LlmTestCheck;
}

/** `success` is the result of the connection check alone. */
export interface LlmProviderTestResult {
  success: boolean;
  message: string;
  checks: LlmProviderTestChecks;
  /** `openai_compatible`: another way of structured output that works, when the configured one does not. */
  structuredOutputProposal?: LlmStructuredOutputWay;
}

export type LlmStructuredOutputWay = 'json_schema' | 'tool' | 'json_object';

export interface LLMProviderDetail extends LLMProviderInfo {
  config: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateLlmProviderRequest {
  type: LLMProviderType;
  name: string;
  enabled?: boolean;
  isDefault?: boolean;
  config: Record<string, any>;
}

export interface UpdateLlmProviderRequest {
  name?: string;
  enabled?: boolean;
  isDefault?: boolean;
  config?: Record<string, any>;
}

/** Model, effort and temperature of single steps of an answer; a step left out runs like the model itself. */
export type LlmModelSteps = Partial<Record<DataAgentModelPhase, LlmModelStep>>;

export interface LlmModelStep extends AgentPhaseConfig {
  /** Azure OpenAI: the model behind the deployment of the step. No screen shows it; a change sends it back. */
  lookupModel?: string;
}

/** US dollars for one million tokens. */
export interface LlmModelPrices {
  inputPerMTok: number;
  outputPerMTok: number;
  cachedInputPerMTok?: number;
}

/** Who a model is shared with, from its grants only. The default model can be used by everyone whatever this says (#1392). */
export type LlmModelSharedWith = 'administrators' | 'some' | 'everyone';

/** One registered model of a provider, as administrators see it (#1373). */
export interface AdminLlmModel {
  id: string;
  providerId: string;
  /** The exact name at the provider; for Azure OpenAI the deployment. */
  model: string;
  name: string;
  description: string | null;
  enabled: boolean;
  isDefault: boolean;
  sharedWith: LlmModelSharedWith;
  steps: LlmModelSteps | null;
  position: number;
  contextWindow: number | null;
  prices: LlmModelPrices | null;
  lastTestedAt: string | null;
  lastTestResult: boolean | null;
  lastTestMessage: string | null;
  lastTestChecks: LlmProviderTestChecks | null;
  /** No passed test is newer than the last change of the model, its steps or its provider. */
  needsTest: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A provider with its models: `GET /api/llm/providers?scope=all`. */
export interface AdminLlmProvider extends LLMProviderDetail {
  models: AdminLlmModel[];
}

export interface CreateLlmModelRequest {
  model: string;
  name: string;
  description?: string;
  steps?: LlmModelSteps;
  contextWindow?: number | null;
  prices?: LlmModelPrices | null;
  /** From a passed test of the same model and steps. */
  testToken?: string;
  /** Tests the model once it is saved. */
  test?: boolean;
}

export interface UpdateLlmModelRequest {
  name?: string;
  description?: string | null;
  /** All steps: the stored ones are replaced. */
  steps?: LlmModelSteps | null;
  contextWindow?: number | null;
  prices?: LlmModelPrices | null;
  enabled?: boolean;
  /** From a passed test of the model with these steps: the result is stored, without another test. */
  testToken?: string;
  test?: boolean;
}

/** `testToken` comes only with a passed test of a model that is not saved yet. */
export interface LlmModelTestResult extends LlmProviderTestResult {
  testToken?: string;
}

/** Tests an address and key that are not saved. */
export interface TestLlmProviderConfigRequest {
  type: LLMProviderType;
  config: Record<string, unknown>;
  /** A model to run all three checks with, when the config names none. */
  model?: string;
  /** On an edit: a masked value in `config` is the stored one of this provider. */
  providerId?: string;
}

// ==========================================
// Ontologies
// ==========================================

export type OntologyStatus = 'creating' | 'ready' | 'failed' | 'deleting';

/** The five steps of a build, in order (#690, D2). */
export type OntologyBuildStepKey = 'load_graph' | 'embed_graph' | 'seed_concepts' | 'project_concepts' | 'embed_concepts';
export type OntologyBuildStepState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';

export interface OntologyBuildStep {
  key: OntologyBuildStepKey;
  state: OntologyBuildStepState;
  done: number;
  total: number;
  /** Why the step failed or was skipped; its sentence is in `buildText.ts`. */
  errorCode: string | null;
}

/** The progress or outcome of an ontology's latest build (#694). */
export interface OntologyBuild {
  kind: 'create' | 'rebuild' | 'retry';
  status: 'running' | 'completed' | 'partial' | 'failed';
  /** A whole number, 0 to 100; 100 only when `completed`. */
  percent: number;
  /** The current step, counted from 1. */
  stepIndex: number;
  stepCount: number;
  startedAt: string;
  finishedAt: string | null;
  steps: OntologyBuildStep[];
  report?: OntologyBuildReport | null;
}

/** Result of a rebuild (#696): counts, ids and concept names only. Every part can be absent. */
export interface OntologyBuildReport {
  /**
   * `disabled`: ids of the verified queries that no longer ran and were disabled.
   * `notChecked`: ids of those still active but not checked, and not counted in
   * `checked`: their SQL does not tell which connection it reads (#648). Absent when there is none.
   */
  verifiedQueries?: { checked?: number; disabled?: string[]; notChecked?: string[] };
  /** `gaps`: names of the concepts mapped to a table or field the semantic model no longer has. */
  concepts?: { checked?: number; gaps?: string[] };
  /** `heldBack`: relationships left out of answers because their check could not tell (#1345). Absent when there is none. */
  relationships?: { heldBack?: number };
}

/** The five steps of a deletion, in order (#744). */
export type OntologyDeletionStepKey = 'take_out_of_use' | 'delete_graph' | 'delete_glossary' | 'delete_chats' | 'delete_rest';
/** Why a deletion stopped; its sentence is in `deletionText.ts`. */
export type OntologyDeletionErrorCode = 'graph_unavailable' | 'database_error' | 'internal';

export interface OntologyDeletionStep {
  key: OntologyDeletionStepKey;
  state: 'waiting' | 'running' | 'done' | 'failed';
  done: number;
  /** Null until the step has been counted. */
  total: number | null;
  errorCode: OntologyDeletionErrorCode | null;
}

/** The progress of an ontology's deletion (#747). There is no "completed": the ontology is gone then. */
export interface OntologyDeletion {
  status: 'running' | 'stopped';
  /** A whole number, 0 to 99. */
  percent: number;
  /** The step that runs or stopped, counted from 1. */
  stepIndex: number;
  stepCount: number;
  steps: OntologyDeletionStep[];
  errorCode: OntologyDeletionErrorCode | null;
  startedAt: string;
  startedBy: { id: string; displayName: string | null } | null;
  stoppedAt: string | null;
}

/** What a deletion would take away (#749): counts only. */
export interface OntologyDeletionPreview {
  chats: { count: number; people: number; yours: number; activeShares: number };
  concepts: { count: number; byPeople: number };
  verifiedQueries: number;
  /** Null when the graph could not be counted; that is not zero. */
  graph: { datasets: number; fields: number; metrics: number; relationships: number } | null;
  checkups: number;
  /** Null for a business-only ontology. */
  semanticModel: { id: string; name: string } | HiddenSemanticModel | null;
  /** Why the deletion would be refused now. */
  blockedBy: 'ONTOLOGY_BUILDING' | 'ONTOLOGY_DELETING' | null;
}

/** `details` of the 409 `SEMANTIC_MODEL_IN_USE` that refuses to delete a semantic model (#746). */
export interface SemanticModelInUseDetails {
  /** Those the person has access to. */
  ontologies: { id: string; name: string }[];
  /** How many more use it that the person has no access to. */
  hidden?: number;
}

/** Whether the graph of an ontology is the one of its stored semantic model. `unknown`: no model, or no hash recorded. */
export type GraphState = 'current' | 'out_of_date' | 'unknown';

/** `GET /ontologies/:id/data-link` (#1504): the semantic model of an ontology and where each table lives. */
export interface OntologyDataLink {
  semanticModel: null | HiddenSemanticModel | { hidden?: undefined; id: string; name: string; version: number; canEdit: boolean };
  graph: GraphState;
  /** Empty when the model is hidden. */
  sources: { key: string; connectionName: string | null; dbType: string; databaseName: string | null }[];
  /** `sourceKey` is null when it cannot be told, or the model is hidden (then these are the tables of the graph). */
  tables: { name: string; kind: 'table' | 'query'; sourceKey: string | null; fieldCount: number; inGraph: boolean }[];
  notInGraph: number;
  truncated: boolean;
}

/** `GET /semantic-models/:id/ontologies` (#1504). */
export interface SemanticModelOntologies {
  items: {
    id: string;
    name: string;
    status: OntologyStatus;
    graph: GraphState;
    canEdit: boolean;
    dataAgentEnabled: boolean;
    concepts: { total: number; withData: number };
  }[];
  /** Ontologies the person cannot reach: a count, never a name. */
  hidden: number;
  /** Every dataset of the stored model; empty without `ontologies:read`. */
  tables: { dataset: string; concepts: { ontologyId: string; name: string; displayName: string }[] }[];
}

/** A semantic model the reader has no access to: there is one, and nothing else is said (#1380). */
export interface HiddenSemanticModel {
  hidden: true;
  name?: undefined;
}

export interface Ontology {
  id: string;
  name: string;
  description: string | null;
  /** Null for a business-only ontology (#1229): it has concepts and no data. Absent when the reader has no access to the model (#1380). */
  semanticModelId?: string | null;
  semanticModel?: { id?: string; name: string; status: string } | HiddenSemanticModel | null;
  status: OntologyStatus;
  nodeCount: number;
  relationshipCount: number;
  errorMessage: string | null;
  /** Offered in the Data Agent (chat picker, new messages, MCP). Absent on older APIs: treat as on. */
  dataAgentEnabled?: boolean;
  /** Version of the semantic model the graph was last built from; null when not recorded. Absent on older APIs. */
  sourceModelVersion?: number | null;
  /**
   * Key of the benchmark suite that owns the ontology (its gold ontology or its
   * generated variant; BM.29, #300); null when none does. Absent on older APIs.
   */
  benchmarkSuiteKey?: string | null;
  /** The latest build; null for an ontology built before builds were recorded, absent on older APIs. */
  build?: OntologyBuild | null;
  /** The deletion that runs or stopped, while `status` is `deleting`; else null. Absent on older APIs. */
  deletion?: OntologyDeletion | null;
  access?: ItemAccess;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

// Verified queries (DA2.15)
export type VerifiedQueryStatus = 'active' | 'disabled';

export interface VerifiedQuery {
  id: string;
  ontologyId: string;
  question: string;
  sql: string;
  notes: string | null;
  /** The source of the model a person chose for it (#648); null or absent when its tables tell. */
  sourceKey?: string | null;
  sourceMessageId: string | null;
  createdByUserId: string | null;
  createdByUser?: { id: string; email: string; displayName: string | null } | null;
  status: VerifiedQueryStatus;
  lastValidatedAt: string | null;
  lastValidationError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerifiedQueriesResponse {
  items: VerifiedQuery[];
  total: number;
}

export interface VerifiedQueryPayload {
  question: string;
  sql: string;
  notes?: string | null;
  sourceMessageId?: string | null;
  status?: VerifiedQueryStatus;
  /** Sent only when a person chooses a connection (#648); null clears the stored choice. */
  sourceKey?: string | null;
}

export type VerifiedQueryValidation =
  | { ok: true; stage: 'dry_run'; skipped?: boolean; method: 'explain' }
  | { ok: false; stage: 'read_only' | 'dry_run' | 'connection' | 'source'; error: string };

/** `GET /api/ontologies/:id/values`: the value index's state, never its values (DA2.14). */
export interface OntologyValueIndexStatus {
  ontologyId: string;
  enabled: boolean;
  /** The last refresh, running or ended (#825); null when there was none. One step, counted in fields. */
  refresh: JobProgressView | null;
  lastRefreshedAt: string | null;
  fieldsIndexed: number;
  fieldsSkipped: number;
  valuesStored: number;
  fields: Array<{
    dataset: string;
    field: string;
    indexed: boolean;
    distinctCount: number | null;
    /** A code; `source_unavailable` and `source_unresolved` only for a model with several connections (#648), `input_too_large` and `input_type_not_supported` only for a dataset whose query reads several (#676). */
    reasonSkipped: string | null;
    refreshedAt: string;
  }>;
}

export interface OntologiesResponse {
  items: Ontology[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CreateOntologyPayload {
  name: string;
  description?: string;
  /** Left out for an ontology that starts from the business. */
  semanticModelId?: string;
}

export interface GraphNode {
  id: string;
  label: 'Dataset' | 'Field' | 'Metric';
  name: string;
  properties: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  properties: Record<string, unknown>;
}

export interface OntologyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * The dataset graph without fields or YAML (`GET /ontologies/:id/graph/overview`).
 * `from`, `to` and a metric's `datasets` are indices into `datasets`.
 */
export interface OntologyGraphOverview {
  ontologyId: string;
  /** `sourceKey`: the source of the model a dataset is in (#648); absent when unknown, or until a rebuild. */
  datasets: Array<{ name: string; label: string | null; fieldCount: number; sourceKey?: string }>;
  /** `crossSource`: its two datasets are on different connections. */
  relationships: Array<{ name: string; from: number; to: number; crossSource?: true }>;
  metrics: Array<{ name: string; label: string | null; datasets: number[] }>;
  totals: { datasets: number; fields: number; relationships: number; metrics: number };
  /** A limit was reached: the lists are shorter than `totals`. */
  truncated: boolean;
}

/** One dataset with its fields, YAML, relationships and metrics (`GET /ontologies/:id/graph/datasets/:name`). */
export interface OntologyGraphDataset {
  dataset: GraphNode;
  fields: GraphNode[];
  relationships: GraphEdge[];
  /** The datasets at the other end of `relationships`. */
  related: GraphNode[];
  metrics: GraphNode[];
  metricEdges: GraphEdge[];
  truncated: boolean;
}

export interface OntologyGraphSearchItem {
  type: 'dataset' | 'field' | 'metric';
  name: string;
  label: string | null;
  /** The dataset of a field; the dataset itself for a dataset. */
  dataset: string | null;
  /** The datasets a metric uses. */
  datasets?: string[];
}

export interface OntologyGraphSearchResponse {
  items: OntologyGraphSearchItem[];
  truncated: boolean;
}

// ==========================================
// Chart Specification Types
// ==========================================

export interface ChartSeries {
  label: string;
  data: number[];
  /** How this series is written (NF.3); set only when it differs from the chart's `valueFormat`. */
  format?: NumberFormat;
}

export interface ChartSlice {
  label: string;
  value: number;
}

export interface ChartPoint {
  x: number;
  y: number;
  label?: string | null;
}

export interface ChartSpec {
  type: 'bar' | 'line' | 'pie' | 'scatter';
  title: string;
  xAxisLabel?: string | null;
  yAxisLabel?: string | null;
  categories?: string[] | null;
  series?: ChartSeries[] | null;
  slices?: ChartSlice[] | null;
  points?: ChartPoint[] | null;
  layout?: 'vertical' | 'horizontal' | null;
  /** Chart types the same spec can be drawn as in the browser (DA4.21); absent on older messages. */
  alternatives?: Array<'bar' | 'line' | 'pie' | 'scatter'>;
  /** How the numbers of `series`, `slices` and a scatter's `y` are written (NF.3); absent on older messages. */
  valueFormat?: NumberFormat;
  /** A scatter's `x` only (NF.3). */
  xFormat?: NumberFormat;
}

/** What a number of a result column means (NF.1); the API's `common/format/number-format.ts`. */
export type NumberFormatKind = 'year' | 'code' | 'count' | 'amount' | 'percent' | 'unit' | 'number';

export interface NumberFormat {
  kind: NumberFormatKind;
  /** Digits after the point, 0-10, always shown in full. Absent for `year` and `code`. */
  decimals?: number;
  /** ISO 4217 code; `amount` only, and only when the semantic model states it. */
  currency?: string;
  /** `fraction`: 0.125 means 12.5%. `percent`: 12.5 means 12.5%. Always set for `percent`. */
  percentScale?: 'fraction' | 'percent';
  /** `unit` only. */
  unit?: string;
  /** Which rule decided. */
  source: 'model' | 'sql' | 'name' | 'default';
}

/** A step's result column with its business label (DA4.21, #355). */
export interface ResultColumn {
  name: string;
  /** Field label from the semantic model; the name when none matched. */
  label: string;
  type: 'number' | 'date' | 'boolean' | 'string';
  /** How its numbers are written (NF.1); absent for a column without one and on older messages. */
  format?: NumberFormat;
}

export type ResultCell = string | number | boolean | null;

/** One step of `metadata.stepResults`. */
/** How the keys of one relationship between two connections matched (#649): names and counts, never a key. */
export interface CombineLinkCounts {
  relationship: string;
  from: string;
  to: string;
  /** Distinct keys per side, and those on both. */
  fromKeys: number;
  toKeys: number;
  matchedKeys: number;
  /** Rows of the `from` side whose key is empty or on no row of the other. */
  unmatchedRows: number;
  /** The other side's query has a filter, so rows without a match are expected. */
  toFiltered?: boolean;
}

/** What a step that joined results of several connections in memory read and matched (#649). */
export interface StepCombineOutcome {
  inputs: Array<{ stepId: number; sourceKey: string; datasets: string[]; rowCount: number }>;
  links: CombineLinkCounts[];
}

/** Fields of a plan step, a grounded step or a step result in a model with several connections (#649). */
export interface StepSourceFields {
  /** The connection it read. */
  sourceKey?: string;
  /** The step it reads an input for: it is not an answer of its own. */
  partOf?: number;
}

export interface StepResultMetadata extends StepSourceFields {
  stepId: number;
  description: string;
  strategy: string;
  /** Set on a step that joined the results of its parts. */
  combine?: StepCombineOutcome;
  sqlResult?: {
    rowCount: number;
    columns: string[];
    data: string;
    truncated?: boolean;
    rowCap?: number;
    /** The first 100 rows (DA4.21); absent on older messages. */
    rows?: ResultCell[][];
  };
  /** Result columns with labels and types (DA4.21); absent on older messages. */
  columns?: ResultColumn[];
  pythonResult?: { stdout: string; charts: string[] };
  chartSpec?: ChartSpec;
  error?: string;
}

// ==========================================
// Data Agent
// ==========================================

export interface LlmTraceRecord {
  id: string;
  messageId: string;
  phase: string;
  callIndex: number;
  stepId: number | null;
  purpose: string;
  provider: string;
  model: string;
  temperature: number | null;
  /** Effort sent (OpenAI) or thinking setting (Anthropic); null when none. Absent on older traces. */
  reasoningEffort?: string | null;
  /** The provider's reasoning summary of the call (DA5.1, #471); null or absent when none. */
  reasoningSummary?: string | null;
  structuredOutput: boolean;
  promptMessages: Array<{ role: string; content: string }>;
  responseContent: string;
  toolCalls: Array<{ name: string; args: Record<string, unknown> }> | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  error: string | null;
}

export interface DataChat {
  id: string;
  name: string;
  ontologyId: string;
  llmProvider?: string | null;
  /** On one chat only: the model of the next question. */
  model?: { id: string; name: string } | null;
  modelNotice?: ModelNotice | null;
  webSearchEnabled?: boolean | null;
  ontology?: {
    id: string;
    name: string;
    status: string;
    datasetCount: number;
    semanticModelId: string | null;
    /** False when the ontology is switched off for the Data Agent: the chat is read-only. */
    dataAgentEnabled?: boolean;
  };
  /** Whether the owner can still ask its ontology. Absent on an older API: as `ok`. */
  ontologyAccess?: OntologyAccess;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  messages?: DataChatMessage[];
  /**
   * Outcome of the chat's last assistant message (HOME.8, #405); null when the
   * chat has no answer yet. Set on `GET /api/data-agent/chats` items only.
   */
  lastAnswer?: LastAnswer | null;
}

/** A kind of explicit requirement the question states (DA3.3). */
export type RequirementKind =
  | 'filter_value'
  | 'year'
  | 'date_range'
  | 'relative_window'
  | 'top_n'
  | 'order'
  | 'distinct'
  | 'ratio'
  | 'scale'
  | 'quantifier'
  | 'output';

export type RequirementOutcome = 'met' | 'unmet' | 'inconclusive' | 'not_checked';

/** The requirements check of one answer (DA3.3). Unmet ones are also in the message caveats. */
export interface RequirementsCheck {
  extracted: number;
  dropped: number;
  checked: Array<{ kind: RequirementKind; phrase: string; value?: string | null; outcome: RequirementOutcome }>;
  /** An unmet requirement sent the SQL back for one repair or regeneration. */
  sentBack: boolean;
}

// ─── Evidence receipt (DA4.4, #337): mirrors apps/api/src/data-agent/agent/evidence/types.ts ───

export type EvidenceMetricUsage = 'verbatim' | 'adapted';
/** `passed` and `not_checked` come from the checks of the model-written Python (#564). */
export type EvidenceCheckOutcome = 'ok' | 'passed' | 'finding' | 'failed' | 'inconclusive' | 'not_checked' | 'not_applicable';

/** One check of `metadata.verificationReport`. */
export interface VerificationCheck {
  name: string;
  /** False for `not_checked` too: read `outcome` before calling it a failure. */
  passed: boolean;
  message: string;
  /** Code checks: ok, finding, failed, not_applicable. Checks of the model's Python: passed, failed, not_checked (#564; absent on older messages). */
  outcome?: 'ok' | 'passed' | 'finding' | 'failed' | 'not_checked' | 'not_applicable';
  source?: 'code' | 'llm';
}

export interface EvidenceQuery {
  queryId: string;
  sql: string;
  engine: 'warehouse' | 'duckdb';
  rowCount: number;
  truncated: boolean;
  executedAt: string;
  /** The connection it ran on, in a model with several; absent on the statement that joined them (#649). */
  sourceKey?: string;
}

/** Built in code from the SQL that ran, never by a model. Data answers only. */
export interface Evidence {
  concepts: Array<{ name: string; definition: string | null; rulesApplied: string[] }>;
  path: string[];
  mappings: Array<{ concept: string; dataset: string; fields: string[] }>;
  metrics: Array<{ name: string; expression: string; fingerprint: string; usage: EvidenceMetricUsage }>;
  datasets: string[];
  columns: string[];
  joins: Array<{ relationship: string; from: string; to: string; on: string }>;
  filters: Array<{ column: string; operator: string; value: string; resolvedFrom?: 'value_index' | 'empty_result_repair' }>;
  timeWindow: string | null;
  grain: string | null;
  queries: EvidenceQuery[];
  verifiedQuery?: { id: string; question: string; verifiedBy: string | null; verifiedAt: string | null };
  checks: Array<{ name: string; outcome: EvidenceCheckOutcome; detail?: string }>;
  caveats: string[];
  source: 'parsed_sql' | 'declared';
}

/** The evidence of a shared message: no ids, timings or names of who verified a query. */
export type SharedEvidence = Omit<Evidence, 'queries' | 'verifiedQuery'> & {
  queries?: Array<Omit<EvidenceQuery, 'queryId' | 'executedAt'>>;
  verifiedQuery?: { question: string | null; verifiedAt: string | null };
};

// ─── Executed queries (DA4.20, #353): mirrors apps/api/src/data-agent/agent/executed-queries/types.ts ───

export type ExecutedQueryKind = 'answer' | 'reconcile' | 'probe' | 'corroboration' | 'combine' | 'exploration';
export type ExecutedQueryOrigin = 'model' | 'compiled' | 'repaired' | 'code';

/** One statement that ran for an answer, in run order (`metadata.executedQueries`). */
export interface ExecutedQuery {
  id: string;
  stepId: number | null;
  subQuestionId: string | null;
  findingId: string | null;
  kind: ExecutedQueryKind;
  origin: ExecutedQueryOrigin;
  engine: 'warehouse' | 'duckdb';
  dialect: string;
  /** Exactly the text sent to the engine, after any repair; with `queryDatasets`, the statement as it was written. */
  sql: string;
  /**
   * The query datasets the statement names (#674): Knecta put the query of each
   * in front of `sql` when it ran. Names only; the queries are in the semantic model.
   */
  queryDatasets?: string[];
  /** False for a DuckDB combine over finding tables. */
  runnableOnSource: boolean;
  /** One statement that runs on the warehouse, for a combine query; absent when that is not possible. */
  standaloneSql?: string;
  rowCount: number | null;
  truncated: boolean;
  durationMs: number;
  executedAt: string;
  error?: string;
  /** The connection it ran on, in a model with several; absent on a combine query (#649). */
  sourceKey?: string;
  /** What a probe of the investigation loop looked at (kind `exploration`, #860): text of a model, shown as plain text. */
  purpose?: string;
}

/** An executed query of a shared message: no ids or timings. */
export type SharedExecutedQuery = Pick<ExecutedQuery, 'sql' | 'kind' | 'origin' | 'rowCount' | 'queryDatasets' | 'purpose'> & {
  standaloneSql?: string;
  runnableOnSource?: boolean;
};

/** `metadata.guards.metricConformance` (DA4.4): `checked: false` is never a pass. */
export interface MetricConformanceOutcome {
  checked: boolean;
  verbatim: number;
  adapted: string[];
  reason?: string;
  repairRequested?: string[];
}

/** `metadata.guards.datasetsOnly` (#736): `checked: false` when a query was checked by name only, never a full pass. */
export interface DatasetsOnlyOutcome {
  checked: boolean;
  statements: number;
  refusedStatements: number;
  refused: string[];
  inconclusive: number;
}

/** `metadata.guards.sourceChanges` (OD.17): `checked: false` is never a pass. */
export interface SourceChangesOutcome {
  checked: boolean;
  matched: string[];
  findingCodes: string[];
  runId: string | null;
  ageHours: number | null;
  reason?: 'no_diagnosis' | 'diagnosis_too_old' | 'diagnosis_unavailable';
}

// ─── Suggested questions (DA4.22, #356): built in code, never by a model ───

/** A starter question of an ontology: `GET /api/data-agent/ontologies/:id/starter-questions`. */
export interface StarterQuestion {
  text: string;
  /** `verified_query`: an active verified query's question; `template`: "{metric} by {dimension}" from the semantic model. */
  source: 'verified_query' | 'template';
}

export interface StarterQuestionsResponse {
  ontologyId: string;
  questions: StarterQuestion[];
}

/** A next question offered under a data answer (`metadata.followUps`, at most 3). */
export interface FollowUp {
  text: string;
  /** `drill`: same measure by another dimension; `compare`: previous period; `detail`: the top row on its own. */
  kind: 'drill' | 'compare' | 'detail';
}

// ─── Deep research (DA4.15, #348): mirrors apps/api/src/data-agent/agent/research/types.ts ───

/** Data Agent mode of a message: absent on a message means `standard`. */
export type AgentMode = 'standard' | 'deep_research';

/** Whether a person can ask in their chat: `none`, no access to its ontology; `off`, the ontology is switched off for the Data Agent. */
export type OntologyAccess = 'ok' | 'none' | 'off';

/** `GET /api/data-agent/features`: switches the chat needs (any user with `data_agent:read`). */
export interface DataAgentFeatures {
  webSearch: { enabled: boolean };
  suggestions: { enabled: boolean };
  /** `dataAgent.diagnostics.enabled` (DIAG.3): hide the diagnostics downloads when false. Absent on an older API: off. */
  diagnostics?: { enabled: boolean };
  /** `dataAgent.feedback.enabled` (ANS.4): no feedback buttons when false. Absent on an older API: on. */
  feedback?: { enabled: boolean };
  /** `dataAgent.usage.enabled` and `dataAgent.diagnostics.enabled` both on (QU.3, #1054). Absent on an older API: off. */
  usage?: { enabled: boolean };
  /** Whether you can make a public link to your chats now (ACC.8, #1382): your role allows it and the switch is on. */
  publicLinks?: { enabled: boolean };
}

/** Phases of a research run (`phase_start` / `phase_complete` / `token_update`). */
export type ResearchPhase =
  | 'research_scope'
  | 'research_reflect'
  | 'research_investigate'
  | 'research_combine'
  | 'research_corroborate'
  | 'research_report'
  | 'research_outside_context';

export type ResearchConceptStatus = 'full' | 'partial' | 'none';

export interface ResearchBriefConcept {
  name: string;
  displayName: string;
  role: 'measure' | 'entity' | 'attribute' | 'filter';
  status: ResearchConceptStatus;
  definition: string | null;
  source: 'business_model' | 'semantic_model';
}

export interface ResearchSubQuestion {
  id: string;
  text: string;
  purpose: string;
  dependsOn: string[];
  concepts: string[];
}

/** One reading of an ambiguous question (research clarification). */
export interface ResearchAlternative {
  label: string;
  interpretation: string;
}

export interface ResearchBrief {
  interpretation: string;
  concepts: ResearchBriefConcept[];
  population: string | null;
  timeScope: string | null;
  /**
   * Where `timeScope` comes from, when not from the question (#962). `none`: the question names no period and all
   * the data is used. `data`: the question asks for what is recent, read as the last complete month the data covers.
   * Absent: the question states a period (also on older briefs).
   */
  periodSource?: 'none' | 'data';
  subQuestions: ResearchSubQuestion[];
  /** Concepts with no data mapped yet. */
  noData: string[];
  assumptions: string[];
  alternatives?: ResearchAlternative[];
  dropped: { concepts: number; subQuestions: number };
  toolCalls: number;
  /** The concept tools ran without a reasoning effort (#848). */
  toolsFallback?: 'no_reasoning';
}

/** Why data of several connections could not be brought together (#649): `cannotAnswer.reason`, or a sub-question's. */
export type SourceRefusalReason =
  | 'several_connections'
  | 'connections_not_related'
  | 'connection_link_not_checked'
  | 'connection_unknown'
  | 'cross_source_metric'
  | 'input_truncated'
  | 'combine_failed'
  // A query dataset the question needs cannot be read; `missingDatasets` names it (#674)
  | 'dataset_query_refused';

export interface ResearchLocatedSubQuestion {
  subQuestionId: string;
  concepts: string[];
  contextConcepts?: string[];
  mappings: Array<{ concept: string; dataset: string; fields: string[] }>;
  datasets: string[];
  metrics: string[];
  joinStatus: 'resolved' | 'none_needed' | 'no_path' | 'not_checked';
  warnings: string[];
  notAnswerable?: { reason: 'no_data_yet' | 'no_join_path' | SourceRefusalReason; detail: string };
}

export type FindingStatus = 'confirmed' | 'inconclusive' | 'not_answerable';

export type ResearchStopReason =
  | 'enough_evidence'
  | 'maxSubQuestions'
  | 'maxQueries'
  | 'maxLlmCalls'
  | 'maxConceptToolCalls'
  | 'maxDurationSeconds'
  | 'budgetUsd'
  | 'user'
  | 'refused';

export type ResearchCap = 'maxSubQuestions' | 'maxQueries' | 'maxLlmCalls' | 'maxDurationSeconds' | 'budgetUsd' | 'user';

export interface ResearchBudgetSnapshot {
  subQuestions: number;
  maxSubQuestions: number;
  queries: number;
  maxQueries: number;
  llmCalls: number;
  maxLlmCalls: number;
  elapsedSeconds: number;
  costUsd: number | null;
  costKnown: boolean;
  /** The spending limit of the run, when the stream sends it. */
  budgetUsd?: number;
}

/** One finding of a research report; every figure in `statement` was placed by code. */
export interface ResearchFinding {
  id: string;
  subQuestionId: string;
  statement: string;
  status: FindingStatus;
  reason?: string;
  /** The finding whose result answers the question. */
  primary: boolean;
  columns: string[];
  rowCount: number | null;
  truncated: boolean;
  chart?: ChartSpec;
  evidence: Evidence;
}

export interface ResearchUnanswered {
  what: string;
  reason: string;
}

export interface ResearchReport {
  /** Markdown: stopped-by line, direct answer, "What we found", "What we could not answer", "Assumptions", "Outside context". */
  answer: string;
  findings: ResearchFinding[];
  unanswered: ResearchUnanswered[];
  assumptions: string[];
  /** Null when the run ended on its own. */
  stoppedBy: ResearchStopReason | null;
  totals: {
    subQuestions: number;
    plannedSubQuestions: number;
    queries: number;
    llmCalls: number;
    durationMs: number;
    costUsd: number | null;
    costKnown: boolean;
  };
  writer: 'model' | 'rewritten' | 'rows' | 'code';
  answerCheck?: Record<string, unknown>;
  slots: { placed: number; unknown: number };
  outsideContext: string | null;
}

export interface ResearchCorroborationCheck {
  name: 'total_check' | 'second_route';
  outcome: EvidenceCheckOutcome;
  detail: string;
  ratio: number | null;
}

export interface ResearchReflection {
  afterSubQuestionIds: string[];
  decision: 'continue' | 'add' | 'drop' | 'stop';
  reason: string;
  added?: string[];
  dropped?: string[];
  refused?: string[];
  fallback?: boolean;
}

/** What the investigation loop did for one sub-question (docs/specs/DATA_AGENT_RESEARCH.md section 11). */
export interface ResearchInvestigation {
  mode: 'pipeline' | 'tools';
  toolCalls: number;
  retrieves: number;
  probes: number;
  submits: number;
  rejected: Array<{ code: string }>;
  /** The model could not call the tools: the sub-question was answered in one pass. */
  fallback?: 'pipeline';
  /** Its data is on several connections: it was answered in one pass. */
  crossSource?: 'pipeline';
}

/** `metadata.research` of a Deep research message. */
export interface MessageResearchMetadata {
  brief: ResearchBrief | null;
  located: ResearchLocatedSubQuestion[];
  report?: ResearchReport;
  reflections: ResearchReflection[];
  limits: {
    maxSubQuestions: number;
    maxQueries: number;
    maxLlmCalls: number;
    maxConceptToolCalls: number;
    maxDurationSeconds: number;
    budgetUsd: number;
    intermediateRowCap: number;
    /** Absent on messages stored before #858. */
    investigation?: ResearchInvestigationSettings;
  };
  corroboration?: Array<{
    findingId: string;
    subQuestionId: string;
    status: FindingStatus;
    reason?: string;
    totalCheck: ResearchCorroborationCheck;
    secondRoute: ResearchCorroborationCheck;
  }>;
  droppedSubQuestions?: Array<{ subQuestionId: string; reason: string }>;
  /** Per sub-question, what the investigation loop did (#859); absent on older messages. */
  subQuestions?: Array<{ subQuestionId: string; investigation?: ResearchInvestigation }>;
  scopeOutcome: 'brief' | 'clarification' | 'cannot_answer' | 'failed';
  /**
   * Details of the scope stage, when one applies: `toolsUnavailable` when the concept tools could not run (#848);
   * `clarificationResolved` when a clarification was settled without asking again (#961); `periodDropped` when code
   * removed a period the model added to a question that names none (#962).
   */
  scope?: {
    toolsUnavailable?: { code: 'tools_not_supported' | 'model_error' };
    clarificationResolved?: 'option' | 'ordinal' | 'proceed' | 'repeated';
    periodDropped?: true;
  };
  budget?: ResearchBudgetSnapshot;
}

/** `metadata.research` of a shared Deep research message: no ids, no corroboration detail. */
export interface SharedMessageResearch {
  brief?: {
    interpretation: string;
    concepts: Array<Pick<ResearchBriefConcept, 'name' | 'displayName' | 'role' | 'status' | 'definition' | 'source'>>;
    subQuestions: Array<{ text: string; purpose: string }>;
    noData: string[];
  };
  report?: {
    answer: string;
    findings: Array<Omit<ResearchFinding, 'id' | 'subQuestionId' | 'evidence'> & { evidence?: SharedEvidence }>;
    unanswered: ResearchUnanswered[];
    assumptions: string[];
    stoppedBy: ResearchStopReason | null;
    writer?: ResearchReport['writer'];
    outsideContext?: string | null;
  };
}

/** `POST /api/data-agent/chats/:chatId/messages/:messageId/answer-now` (202). */
export interface AnswerNowResponse {
  messageId: string;
  status: 'stopping';
}

/** `POST /api/data-agent/chats/:chatId/messages/:messageId/stop` (202, #817). */
export interface StopAnswerResponse {
  status: 'stopping';
}

export interface DataChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant';
  content: string;
  metadata?: {
    /** Absent on answers from before models could be chosen. */
    answerModel?: AnswerModel | null;
    /** The answer was written by another model than the one asked for. */
    modelNotice?: ModelNotice | null;
    toolCalls?: Array<{ phase?: string; stepId?: number; name: string; args: Record<string, unknown>; result?: string }>;
    tokensUsed?: { prompt: number; completion: number; total: number };
    datasetsUsed?: string[];
    error?: string;
    claimed?: boolean;
    plan?: {
      complexity: 'simple' | 'analytical' | 'conversational' | 'information';
      intent: string;
      steps: Array<{ id: number; description: string; strategy: string; datasets?: string[] } & StepSourceFields>;
    };
    verificationReport?: {
      status?: 'passed' | 'failed' | 'skipped' | 'inconclusive';
      passed: boolean;
      checks: VerificationCheck[];
    };
    dataLineage?: {
      datasets: string[];
      joins: Array<{ from: string; to: string; on: string }>;
      grain: string;
      rowCount?: number | null;
      filters?: string[];
      timeWindow?: string | null;
    };
    revisionsUsed?: number;
    durationMs?: number;
    startedAt?: number;
    stepResults?: StepResultMetadata[];
    joinPlan?: { relevantDatasets: Array<{ name: string; description: string; source: string; yaml?: string; sourceKind?: 'query'; sourceTables?: string[] }>; joinPaths: Array<{ datasets: string[]; edges: Array<{ fromDataset: string; toDataset: string; fromColumns: string[]; toColumns: string[]; relationshipName: string }> }>; notes: string; version?: 2; steps?: Array<Record<string, any>>; warnings?: string[]; timings?: { resolveMs: number; totalMs: number } };
    /** `options`: the readings of the question a Deep research clarification offers (DA4.15). */
    clarificationQuestions?: Array<{ question: string; assumption: string; options?: ResearchAlternative[] }>;
    /** Data Agent mode (DA4.15): `deep_research`; absent means standard. */
    mode?: AgentMode;
    /** What the agent did, for the activity log after a reload (DA5.1, #471); absent on older messages. */
    activity?: DataAgentActivityRecord[];
    /** The message replied to a clarification (#850): `isReply`, and the rounds of its chain. */
    resolvedQuestion?: { isReply: boolean; rounds: number };
    /** Deep research run (DA4.15): brief, located sub-questions, reflections, report, limits, budget. */
    research?: MessageResearchMetadata;
    /** The answer's SQL matched this verified query of the ontology (DA2.15). */
    verifiedQueryUsed?: { id: string; question: string };
    /** How the fast path routed the question (DA2.13); absent on older messages. */
    routing?: {
      fastPath: boolean;
      route: 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request' | null;
      tier: 'conversational' | 'clarify' | 'simple' | 'analytical' | 'information' | 'write_request';
      escalated: boolean;
      escalationReason?: string | null;
      repairs: number;
      violations?: string[];
      fanOut?: string;
      /** Question concepts the ontology has no match for (DA3.3); absent on older messages. */
      conceptCoverage?: {
        checked: boolean;
        missing: string[];
        /** Counts of the check (#852); absent when zero or on older messages. */
        unresolved?: number;
        unresolvedFilters?: number;
        reclassified?: number;
        /** The second look for the missing concepts; absent when there was none. */
        retried?: { phrases: number; recovered: number; failed?: true };
      };
    };
    /** Explicit requirements of the question checked against the SQL (DA3.3); absent when the guard is off. */
    requirements?: RequirementsCheck;
    /** The period asked for and the dates the data covers (#855); absent when no query has a period or the guard is off. */
    periodCoverage?: PeriodCoverage;
    /** Limitations of the answer, built in code (`utils/result-caveats.ts`); shown under the answer (DA4.5). */
    caveats?: string[];
    /** Evidence receipt of a data answer (DA4.4); absent on other messages and older ones. */
    evidence?: Evidence;
    /** Every statement that ran for the answer, in run order (DA4.20); absent on older messages. */
    executedQueries?: ExecutedQuery[];
    /** The connections the answer read (#649); absent for a model with one. */
    sourcesUsed?: Array<{ sourceKey: string; label: string }>;
    /** The answer read more than one connection (#649). */
    crossSource?: boolean;
    /** Guard outcomes (DA4.4); absent when no such guard ran. */
    guards?: { metricConformance?: MetricConformanceOutcome; sourceChanges?: SourceChangesOutcome; datasetsOnly?: DatasetsOnlyOutcome };
    /** Next questions built in code from the evidence and the context pack (DA4.22); absent when none or the setting is off. */
    followUps?: FollowUp[];
    /**
     * What the run used and what happened (DIAG.1, docs/specs/DATA_AGENT.md section 17).
     * `tracesPurgedAt` is set once the model traces were deleted after the retention period (DIAG.5);
     * such a message can lack `context` and `signals`, and its traces route returns what is left.
     */
    diagnostics?: {
      context?: unknown;
      signals?: Array<{ code: string; phase?: string; stepId?: number; count?: number; name?: string }>;
      tracesPurgedAt?: string;
      /** The retention period, in days, that deleted them. */
      tracesRetentionDays?: number;
    };
    /** Answered from the business model of an ontology without data (#1232). */
    businessOnly?: boolean;
    /** Items with no data the question needed, whatever was answered; absent when none and on older messages. */
    dataGaps?: DataGapItem[];
    /** The ones a partial answer left out. */
    partialGaps?: PartialGap[];
    cannotAnswer?: {
      /** A code (`no_matching_data`, a `SourceRefusalReason`, …) or a sentence. */
      reason: string;
      /** The reason in words, as the answer states it. */
      detail?: string;
      /** The connections the question needs (#649). */
      sourceKeys?: string[];
      /** Concepts of the question the ontology has no match for (reason 'no_matching_data'). */
      missingConcepts?: string[];
      /** Business items the question needs that have no data. */
      concepts?: Array<Omit<DataGapItem, 'kind'>>;
      /** Datasets the answer lacks; with reason 'dataset_query_refused', the query datasets that cannot be read (#674). */
      missingDatasets?: string[];
      missingJoins?: string[];
      availableDatasets?: string[];
      /** Elements the Ontology Doctor reports as broken (reason 'source_changed'). */
      changedElements?: Array<{ kind: string; name: string; findingCode: string }>;
    };
    discovery?: {
      embeddingDurationMs: number;
      vectorSearchDurationMs: number;
      yamlFetchDurationMs: number;
      matchedDatasets: Array<{ name: string; score: number }>;
      datasetsWithYaml: number;
      preferencesLoaded: number;
      timings?: { embeddingMs: number; retrievalMs: number; resolveMs: number; yamlFetchMs: number; totalMs: number };
      retrieval?: Array<{ node: string; type: string; score: number; source: string }>;
    };
  };
  /** `cancelled`: the person stopped it (#817); the content is what was written until then. */
  status: 'generating' | 'complete' | 'failed' | 'clarification_needed' | 'cancelled';
  /** Client only: the person pressed Stop while the answer was being written. */
  interrupted?: boolean;
  /**
   * The signed-in user's own feedback on this assistant message (DA4.18),
   * set by GET /api/data-agent/chats/:id; null when none, absent on user
   * messages and benchmark chats.
   */
  feedback?: MessageAnswerFeedback | null;
  createdAt: string;
}

// ─── Answer feedback (DA4.18, #351): mirrors apps/api/src/data-agent/feedback/answer-feedback.types.ts ───

export type AnswerFeedbackRating = 'up' | 'down';
export type AnswerFeedbackReason = 'wrong_number' | 'wrong_data' | 'misunderstood' | 'incomplete' | 'other';
export type AnswerFeedbackReviewStatus = 'none' | 'open' | 'resolved' | 'dismissed';

/** Body of PUT /api/data-agent/chats/:chatId/messages/:messageId/feedback. */
export interface AnswerFeedbackPayload {
  rating: AnswerFeedbackRating;
  /** Required for `down`; must be absent or null for `up`. */
  reason?: AnswerFeedbackReason | null;
  /** At most 1,000 characters; `down` only. */
  comment?: string | null;
  /** Ask a reviewer to look at it (review status `open`). */
  reviewRequested?: boolean;
}

/** The user's own feedback on a message (`message.feedback`). */
export interface MessageAnswerFeedback {
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  updatedAt: string;
}

/** Response of PUT .../feedback. */
export interface AnswerFeedback extends MessageAnswerFeedback {
  id: string;
  messageId: string;
  chatId: string;
  ontologyId: string;
  createdAt: string;
}

/** Built in code from the message's evidence receipt; null when the answer has none. */
export interface AnswerEvidenceSummary {
  datasets: string[];
  concepts: string[];
  metrics: string[];
  queryCount: number;
  /** Rows of the last query, null when unknown. */
  rowCount: number | null;
  timeWindow: string | null;
  grain: string | null;
  /** Verification status of the answer (`passed`, `failed`, `inconclusive`, `skipped`), null when none ran. */
  verification: string | null;
  /** Evidence checks that were not ok, by name. */
  findings: string[];
}

/** One item of GET /api/ontologies/:id/answer-feedback. */
export interface AnswerFeedbackQueueItem {
  id: string;
  chatId: string;
  messageId: string;
  ontologyId: string;
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  /** The user question the answer replied to; null when it cannot be found. */
  question: string | null;
  /** The final SQL that ran (the last query), null for an answer without SQL. */
  sql: string | null;
  /** Whether "Save as verified query" is offered, and the SQL it starts from: not always `sql` (#1017). */
  canSaveVerified: CanSaveVerified;
  evidenceSummary: AnswerEvidenceSummary | null;
  /** The assistant message's outcome. */
  outcome: 'answer' | 'clarification' | 'cannot_answer' | 'error' | 'stopped';
  user: { id: string; displayName: string | null } | null;
  resolvedBy: { id: string; displayName: string | null } | null;
  resolvedAt: string | null;
  messageCreatedAt: string;
  createdAt: string;
  updatedAt: string;
  /** The reviewers' record of the right answer (DIAG2.3); null when there is none. */
  review: AnswerReview | null;
  /** The answer's AI traces were already deleted by retention. */
  tracesPurged: boolean;
}

// ─── Answer reviews (DIAG2.3, #545): one per assistant message, shared by all reviewers ───

export type AnswerReviewCause =
  | 'wrong_dataset'
  | 'missing_concept'
  | 'wrong_concept_mapping'
  | 'missing_join'
  | 'wrong_join'
  | 'wrong_metric'
  | 'wrong_filter_or_date'
  | 'wrong_sql'
  | 'wrong_explanation'
  | 'should_have_refused'
  | 'should_have_asked'
  | 'data_problem'
  | 'other';

export type AnswerReviewOutcome = 'answer' | 'clarification' | 'cannot_answer';

/**
 * Body of PUT /api/ontologies/:id/answer-reviews/:messageId. The API replaces
 * the whole review and clears an absent field, so every field is required here.
 */
export interface AnswerReviewPayload {
  rootCause: AnswerReviewCause;
  expectedOutcome: AnswerReviewOutcome | null;
  /** Dataset names of the ontology, at most 20. */
  expectedDatasets: string[];
  /** Business concept names, at most 20. */
  expectedConcepts: string[];
  /** At most 20,000 characters. */
  correctedSql: string | null;
  /** At most 2,000 characters. */
  note: string | null;
  keepTraces: boolean;
}

export interface AnswerReview extends AnswerReviewPayload {
  messageId: string;
  chatId: string;
  ontologyId: string;
  correctedSqlCheckedAt: string | null;
  keepTracesSetAt: string | null;
  createdBy: { id: string; displayName: string | null } | null;
  updatedBy: { id: string; displayName: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

/** One entry of `details.problems` of a 422 `REVIEW_INVALID`. */
export interface AnswerReviewProblem {
  /** The body field the problem is about. */
  field: string;
  /** `UNKNOWN_DATASET`, `UNKNOWN_CONCEPT`, `SQL_NOT_READ_ONLY`, `SQL_CHECK_FAILED` or `SQL_CROSS_SOURCE`. */
  code: string;
  /** The name that is not known. */
  value?: string;
  /** Why the warehouse refused the SQL. */
  message?: string;
}

export interface AnswerFeedbackQueueResponse {
  items: AnswerFeedbackQueueItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DataChatsResponse {
  items: DataChat[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// ==========================================
// Chat Sharing
// ==========================================

export interface ChatShareInfo {
  id: string;
  shareToken: string;
  shareUrl: string;
  expiresAt: string | null;
  isActive: boolean;
  viewCount: number;
  createdAt: string;
}

export interface SharedChatData {
  chatName: string;
  ontologyName: string;
  messages: SharedChatMessage[];
  sharedAt: string;
}

/** One model call in a public share: what ran, how long and how many tokens. It has no prompt, reply or id. */
export interface SharedLlmTrace {
  callIndex: number;
  phase: string;
  stepId?: number | null;
  purpose?: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  timeToFirstTokenMs?: number | null;
}

export interface SharedChatMessage {
  role: 'user' | 'assistant';
  content: string;
  status: string;
  createdAt: string;
  metadata?: {
    /** The display name only. */
    answerModel?: { name: string } | null;
    plan?: {
      complexity?: string;
      intent?: string;
      steps?: Array<{ id: number; description: string; strategy: string; datasets?: string[] } & StepSourceFields>;
    };
    stepResults?: Array<{
      stepId: number;
      description?: string;
      strategy?: string;
      sqlResult?: { rowCount: number; columns: string[]; data: string };
      /** Labels, types and number formats of the result columns (DA4.21, NF.1). */
      columns?: ResultColumn[];
      pythonResult?: { stdout: string; charts?: string[] };
      chartSpec?: unknown;
      error?: string;
      /** Set on a step that joined results of several connections (#649); the share leaves its parts out. */
      combine?: StepCombineOutcome;
    } & StepSourceFields>;
    verificationReport?: {
      status?: 'passed' | 'failed' | 'skipped' | 'inconclusive';
      passed: boolean;
      checks: VerificationCheck[];
    };
    dataLineage?: {
      datasets: string[];
      joins: Array<{ from: string; to: string; on: string }>;
      grain: string;
      rowCount?: number | null;
      filters?: string[];
      timeWindow?: string | null;
    };
    joinPlan?: {
      relevantDatasets: Array<{ name: string; description: string }>;
      joinPaths: Array<{
        datasets: string[];
        edges: Array<{
          fromDataset: string;
          toDataset: string;
          fromColumns: string[];
          toColumns: string[];
          relationshipName: string;
        }>;
      }>;
    };
    /** The three marks of the missing-items card, as on a message of a chat (#1235). */
    businessOnly?: boolean;
    dataGaps?: DataGapItem[];
    partialGaps?: PartialGap[];
    cannotAnswer?: {
      /** A code (`no_matching_data`, a `SourceRefusalReason`, …) or a sentence. */
      reason: string;
      /** The reason in words, as the answer states it. */
      detail?: string;
      /** The connections the question needs (#649). */
      sourceKeys?: string[];
      /** Concepts of the question the ontology has no match for (reason 'no_matching_data'). */
      missingConcepts?: string[];
      /** Business items the question needs that have no data. */
      concepts?: Array<Omit<DataGapItem, 'kind'>>;
      missingDatasets?: string[];
      availableDatasets?: string[];
    };
    /** Limitations of the answer (DA4.5). */
    caveats?: string[];
    /** Evidence receipt (DA4.4), without ids, timings or names. */
    evidence?: SharedEvidence;
    /** Executed queries (DA4.20): sql, kind, origin and row count only. */
    executedQueries?: SharedExecutedQuery[];
    /** DA4.15: `deep_research`, absent for standard. */
    mode?: AgentMode;
    /** DA4.15: the shared research brief and report. */
    research?: SharedMessageResearch;
    durationMs?: number;
    revisionsUsed?: number;
  };
  traces?: SharedLlmTrace[];
}

/**
 * What an `activity` event says the agent is doing (DA5.1, #471). A closed
 * list: the web maps each kind to its own words (`progressFeed.ts`) and
 * renders free text from the server only for `llm_thinking.text` and
 * `llm_field.summary`.
 */
export type DataAgentActivityKind =
  | 'context_read'
  | 'datasets_found'
  | 'joins_resolved'
  | 'examples_matched'
  | 'llm_sent'
  | 'llm_first_token'
  | 'llm_thinking'
  | 'llm_field'
  | 'llm_slow'
  | 'llm_retry'
  | 'llm_timeout'
  // Deep research
  | 'concept_lookup'
  | 'data_located'
  | 'combine_started'
  | 'corroboration_checked'
  // Investigation loop of a sub-question (#859)
  | 'retrieve_done'
  | 'probe_done'
  | 'submit_checked';

/** Why a model call is asked for again: `llm_retry.reason` (#846). */
export type LlmRetryReason = 'timeout' | 'total_timeout' | 'degenerate_output' | 'output_limit' | 'error' | 'invalid_output';

/** Which limit stopped a model call: `llm_timeout.kind` (#846). */
export type LlmStopKind = 'idle' | 'total' | 'degenerate';

/** One stored activity event: `metadata.activity` of a finished answer (at most 200). */
export interface DataAgentActivityRecord {
  type?: 'activity';
  phase: string;
  kind: DataAgentActivityKind;
  detail: Record<string, unknown>;
  atMs: number;
  subQuestionId?: string | null;
}

export interface DataAgentStreamEvent {
  type:
    | 'message_start'
    | 'message_chunk'
    | 'step_result'
    | 'tool_call'
    | 'tool_result'
    | 'text'
    | 'token_update'
    | 'message_complete'
    | 'message_error'
    | 'phase_start'
    | 'phase_complete'
    | 'phase_artifact'
    | 'step_start'
    | 'step_complete'
    | 'tool_start'
    | 'tool_end'
    | 'tool_error'
    | 'llm_call_start'
    | 'llm_call_end'
    // What the agent is doing inside a phase (DA5.1, #471): `kind`, `detail`, `atMs`
    | 'activity'
    | 'clarification_requested'
    | 'preference_suggested'
    | 'preference_auto_saved'
    | 'discovery_start'
    | 'discovery_complete'
    // Deep research (DA4.15; docs/specs/DATA_AGENT_RESEARCH.md §9)
    | 'research_brief'
    | 'sub_question_start'
    | 'finding'
    | 'sub_question_complete'
    | 'research_stopped'
    | 'report';
  name?: string;
  args?: Record<string, unknown>;
  result?: string;
  content?: string;
  metadata?: Record<string, unknown>;
  message?: string;
  tokensUsed?: { prompt: number; completion: number; total: number };
  // New phase/step fields
  phase?: string;
  description?: string;
  artifact?: Record<string, unknown>;
  stepId?: number;
  strategy?: string;
  error?: string;
  startedAt?: number;
  // LLM trace fields
  callIndex?: number;
  purpose?: string;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  structuredOutput?: boolean;
  promptSummary?: { messageCount: number; totalChars: number };
  responsePreview?: string;
  toolCallCount?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  durationMs?: number;
  // Deep research fields (DA4.15). Events of a sub-question's own run carry `subQuestionId`;
  // scope, reflect, corroborate and report do not.
  subQuestionId?: string | null;
  brief?: ResearchBrief;
  text?: string;
  dependsOn?: string[];
  index?: number;
  total?: number;
  /** `sub_question_complete`: the provisional finding status is in `status`. */
  findingId?: string | null;
  queries?: number;
  budget?: ResearchBudgetSnapshot;
  finding?: ResearchFinding;
  report?: ResearchReport;
  cap?: ResearchCap;
  limit?: number | null;
  used?: number | null;
  // Clarification / preference fields
  questions?: Array<{ question: string; assumption: string; options?: ResearchAlternative[] }>;
  suggestions?: Array<{
    key: string;
    value: string;
    question: string;
    source?: 'auto_captured' | 'auto_assumed';
  }>;
  preferences?: Array<{ key: string; value: string; source?: 'auto_captured' | 'auto_assumed' }>;
  status?: string;
  // Executed query (DA4.20): tool_end of query_database carries the id and the record of the statement that ran
  queryId?: string;
  executedQuery?: ExecutedQuery;
  // Early result fields (step_result): first rows of a SQL step, max 50
  columns?: string[];
  rows?: Array<Array<string | number | boolean | null>>;
  rowCount?: number;
  truncated?: boolean;
  /** `step_result`: the number format of each column, by position (NF.1); absent when no column has one. */
  formats?: Array<NumberFormat | null>;
  // Streaming LLM call fields
  streaming?: boolean;
  timeToFirstTokenMs?: number;
  // Discovery fields
  embeddingDurationMs?: number;
  vectorSearchDurationMs?: number;
  yamlFetchDurationMs?: number;
  matchedDatasets?: Array<{ name: string; score: number }>;
  datasetsWithYaml?: number;
  preferencesLoaded?: number;
  // Context pack fields (DA2.6)
  timings?: { embeddingMs: number; retrievalMs: number; resolveMs: number; yamlFetchMs: number; totalMs: number };
  retrieval?: Array<{ node: string; type: 'dataset' | 'field' | 'metric'; score: number; source: string }>;
  // Activity fields (DA5.1, #471): `kind` is a closed list, `detail` its data,
  // `atMs` milliseconds since the run started; `subQuestionId` inside a research sub-run
  kind?: DataAgentActivityKind;
  detail?: Record<string, unknown>;
  atMs?: number;
  // Set by the web client when the event arrives (not sent by the API): the
  // progress feed times each step from them
  receivedAt?: number;
  clientMessageId?: string;
}

// ==========================================
// Notifications
// ==========================================

export type NotificationModule = 'semantic-models' | 'data-agent' | 'ontologies';
export type NotificationSeverity = 'success' | 'error' | 'info' | 'warning';
export type BrowserNotificationPermission = 'default' | 'granted' | 'denied';

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  module: NotificationModule;
  severity: NotificationSeverity;
  clickUrl?: string;
  timestamp: number;
}

// ==========================================
// Data Imports
// ==========================================

export type DataImportStatus = 'draft' | 'pending' | 'importing' | 'ready' | 'partial' | 'failed';
export type DataImportRunStatus = 'pending' | 'parsing' | 'converting' | 'uploading' | 'connecting' | 'completed' | 'failed' | 'cancelled';

export interface DataImport {
  id: string;
  name: string;
  sourceFileName: string;
  sourceFileType: string;
  sourceFileSizeBytes: number;
  sourceStoragePath: string;
  status: DataImportStatus;
  config: DataImportConfig | null;
  parseResult: CsvParseResult | ExcelParseResult | FailedParseResult | null;
  outputTables: OutputTableInfo[] | null;
  /** The tables a run would make now, with their final names; null while the sheets of the file are not known. */
  plannedTables: PlannedTable[] | null;
  totalRowCount: number | null;
  totalSizeBytes: number | null;
  errorMessage: string | null;
  connectionId: string | null;
  connection?: { id: string; name: string; dbType: string; options?: Record<string, unknown> } | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Its live run, or null; absent from the answer of a change. */
  liveRun?: DataImportRun | null;
}

export interface DataImportConfig {
  delimiter?: string;
  hasHeader?: boolean;
  encoding?: string;
  skipRows?: number;
  columns?: ColumnOverride[];
  sheets?: SheetConfig[];
}

export interface ColumnOverride {
  sourceName: string;
  outputName: string;
  outputType: string;
  include: boolean;
}

export interface SheetConfig {
  sheetName: string;
  tableName?: string;
  range?: { startRow: number; endRow?: number; startCol: number; endCol?: number };
  hasHeader?: boolean;
  columns?: ColumnOverride[];
}

export interface CsvParseResult {
  type: 'csv';
  detectedDelimiter: string;
  detectedEncoding: string;
  hasHeader: boolean;
  columns: Array<{ name: string; detectedType: string }>;
  sampleRows: unknown[][];
  rowCountEstimate: number;
}

export interface ExcelParseResult {
  type: 'excel';
  sheets: ExcelSheetInfo[];
}

/** A file that could not be read at upload. `errorCode` is absent on older imports. */
export interface FailedParseResult {
  type: 'csv' | 'excel';
  error: string;
  errorCode?: 'file_too_complex' | 'file_reader_stopped' | 'file_read_too_slow' | 'file_unreadable';
}

export interface ExcelSheetInfo {
  name: string;
  rowCount: number;
  colCount: number;
  hasMergedCells: boolean;
}

export interface SheetPreviewResult {
  columns: Array<{ name: string; detectedType: string }>;
  rows: unknown[][];
  totalRows: number;
  detectedTypes: Array<{ name: string; type: string }>;
}

export interface PlannedTable {
  tableName: string;
  /** Absent for a CSV file. */
  sheetName?: string;
}

export interface OutputTableInfo {
  tableName: string;
  sheetName?: string;
  s3Key: string;
  rowCount: number;
  sizeBytes: number;
  connectionId?: string;
  /** `unfitValues`: values the column's type could not hold, left empty. */
  columns: Array<{ name: string; type: string; unfitValues?: number }>;
}

export interface DataImportRun {
  id: string;
  importId: string;
  status: DataImportRunStatus;
  currentPhase: string | null;
  progress: DataImportProgress;
  config: DataImportConfig | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ImportStepKey = 'parsing' | 'converting' | 'uploading' | 'connecting';

/** The job view of an import run (#823). Its steps have the keys of `ImportStepKey`. */
export interface DataImportProgress extends JobProgressView {
  /** Rows converted so far, of all tables. */
  rowsDone: number;
  /** Sheets, or chosen ranges, left out because they have no data (#907): no failure. Absent means 0. */
  sheetsWithoutData?: number;
  /** Values left empty because their column's type cannot hold them (#1134). Absent means 0. */
  unfitValues?: number;
}

export interface DataImportsResponse {
  items: DataImport[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface DataImportRunsResponse {
  items: DataImportRun[];
  total: number;
  page: number;
  pageSize: number;
}


// About (GET /api/admin/about): which commit of the source code is deployed.
// The git commit is the version; any field may be null when not recorded.
export interface AboutApiProcess {
  commit: string | null;
  commitShort: string | null;
  ref: string | null;
  builtAt: string | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  nodeVersion: string | null;
  environment: string | null;
}

export interface AboutDatabase {
  status: 'up' | 'down' | null;
  latestMigration: string | null;
  appliedMigrations: number | null;
}

export interface AboutRepository {
  url: string | null;
  commitUrl: string | null;
}

export interface AboutInfo {
  api: AboutApiProcess | null;
  database: AboutDatabase | null;
  repository: AboutRepository | null;
}

// ─── Home summary (GET /api/home/summary, HOME.2) ───

/** `nothing_shared`: no ontology is shared with the person, and they may not create one (#1381). */
export type HomeState = 'new' | 'setup' | 'ready' | 'nothing_shared';

export type HomeSectionName = 'state' | 'ontologies' | 'recentChats' | 'attention' | 'counts' | 'setup';

export interface HomeOntology {
  id: string;
  name: string;
  description: string | null;
  /** Business concepts; null when the ontology has no business model */
  conceptCount: number | null;
  datasetCount: number;
  /** Verified queries with status active */
  verifiedAnswerCount: number;
  /** Newest value-index refresh; null when none or the index is off */
  valuesRefreshedAt: string | null;
  outOfDate: boolean;
}

export type LastAnswerStatus = 'running' | 'answered' | 'cannot_answer' | 'clarification' | 'failed' | 'stopped';

export interface LastAnswer {
  status: LastAnswerStatus;
  mode: 'standard' | 'deep_research';
  verified: boolean;
  caveatCount: number;
}

export interface HomeRecentChat {
  id: string;
  name: string;
  ontologyId: string;
  ontologyName: string;
  ontologyAccess?: OntologyAccess;
  updatedAt: string;
  lastAnswer: LastAnswer | null;
}

export type HomeAttentionKind =
  | 'no_llm_provider'
  | 'semantic_model_run_failed'
  | 'ontology_needs_treatment'
  | 'ontology_failed'
  | 'ontology_out_of_date'
  | 'draft_concepts';

export interface HomeAttentionItem {
  kind: HomeAttentionKind;
  severity: 'error' | 'warning' | 'info';
  entityId: string | null;
  entityName: string | null;
  at: string | null;
  count: number | null;
}

export interface HomeCounts {
  connections: number | null;
  semanticModels: number | null;
  ontologies: number | null;
  /** The person's own. */
  dataImports?: number | null;
}

export interface HomeSetup {
  step: 'connect' | 'model' | 'ontology';
  connection: { id: string; name: string } | null;
  run: {
    id: string;
    semanticModelName: string | null;
    status: 'pending' | 'planning' | 'executing';
    progress: { done: number; total: number } | null;
  } | null;
}

/** A section is null when the caller lacks its permission or it failed (then named in sectionErrors). */
export interface HomeSummary {
  state: HomeState;
  defaultOntologyId: string | null;
  ontologies: HomeOntology[] | null;
  recentChats: HomeRecentChat[] | null;
  attention: HomeAttentionItem[] | null;
  counts: HomeCounts | null;
  canCreateConnections?: boolean;
  setup: HomeSetup | null;
  sectionErrors: HomeSectionName[];
}
