// =============================================================================
// Role Constants
// =============================================================================

export const ROLES = {
  ADMIN: 'admin',
  CONTRIBUTOR: 'contributor',
  VIEWER: 'viewer',
} as const;

export type RoleName = (typeof ROLES)[keyof typeof ROLES];

// =============================================================================
// Permission Constants
// =============================================================================

export const PERMISSIONS = {
  // System settings
  SYSTEM_SETTINGS_READ: 'system_settings:read',
  SYSTEM_SETTINGS_WRITE: 'system_settings:write',

  // User settings
  USER_SETTINGS_READ: 'user_settings:read',
  USER_SETTINGS_WRITE: 'user_settings:write',

  // Users
  USERS_READ: 'users:read',
  USERS_WRITE: 'users:write',

  // RBAC
  RBAC_MANAGE: 'rbac:manage',

  // Allowlist
  ALLOWLIST_READ: 'allowlist:read',
  ALLOWLIST_WRITE: 'allowlist:write',

  // Storage
  STORAGE_READ: 'storage:read',
  STORAGE_WRITE: 'storage:write',
  STORAGE_DELETE_ANY: 'storage:delete_any',

  // Connections
  CONNECTIONS_READ: 'connections:read',
  CONNECTIONS_WRITE: 'connections:write',
  CONNECTIONS_DELETE: 'connections:delete',
  CONNECTIONS_TEST: 'connections:test',

  // Semantic Models
  SEMANTIC_MODELS_READ: 'semantic_models:read',
  SEMANTIC_MODELS_WRITE: 'semantic_models:write',
  SEMANTIC_MODELS_DELETE: 'semantic_models:delete',
  SEMANTIC_MODELS_GENERATE: 'semantic_models:generate',

  // Ontologies
  ONTOLOGIES_READ: 'ontologies:read',
  ONTOLOGIES_WRITE: 'ontologies:write',
  ONTOLOGIES_DELETE: 'ontologies:delete',

  // Data Agent
  DATA_AGENT_READ: 'data_agent:read',
  DATA_AGENT_WRITE: 'data_agent:write',
  DATA_AGENT_DELETE: 'data_agent:delete',
  // Public links to own chats (Admin and Contributor)
  DATA_AGENT_SHARE: 'data_agent:share',
  // Admin only: diagnostics of all users' answers
  DATA_AGENT_DIAGNOSTICS: 'data_agent:diagnostics',

  // AI usage of all users (Admin only)
  AI_USAGE_READ: 'ai_usage:read',

  // Data Imports
  DATA_IMPORTS_READ: 'data_imports:read',
  DATA_IMPORTS_WRITE: 'data_imports:write',
  DATA_IMPORTS_DELETE: 'data_imports:delete',

  // LLM Providers
  LLM_PROVIDERS_READ: 'llm_providers:read',
  LLM_PROVIDERS_WRITE: 'llm_providers:write',
  LLM_PROVIDERS_DELETE: 'llm_providers:delete',

  // OAuth clients (MCP hosted clients)
  OAUTH_CLIENTS_READ: 'oauth_clients:read',
  OAUTH_CLIENTS_WRITE: 'oauth_clients:write',

  // Benchmarks (Admin only; running one spends LLM budget)
  BENCHMARKS_READ: 'benchmarks:read',
  BENCHMARKS_RUN: 'benchmarks:run',
} as const;

export type PermissionName = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

// =============================================================================
// Default Role
// =============================================================================

export const DEFAULT_ROLE = ROLES.CONTRIBUTOR;
