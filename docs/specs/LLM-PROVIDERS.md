# LLM Providers Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Database Schema](#database-schema)
4. [Security](#security)
5. [RBAC Permissions](#rbac-permissions)
6. [API Endpoints](#api-endpoints)
7. [Provider Integration](#provider-integration)
8. [Prices and cost](#prices-and-cost)
9. [Agent Configuration (agentConfigs)](#agent-configuration-agentconfigs)
10. [Frontend Components](#frontend-components)
11. [Caching](#caching)
12. [File Inventory](#file-inventory)
13. [Testing](#testing)
14. [Configuration](#configuration)

---

## Feature Overview

The LLM Providers feature replaces the env-var-only approach to LLM configuration with a DB-backed provider management system. Admins create and manage provider records through the UI; credentials are encrypted at rest. A two-layer architecture separates credential management (Layer 1: DB records) from per-agent runtime tuning (Layer 2: system settings `agentConfigs`).

### Core Capabilities

- **DB-backed provider records**: Each provider is a row in `llm_providers` with AES-256-GCM encrypted credentials. Several providers may share a type.
- **Registered models**: `llm_models` holds the models of each provider. An administrator adds, tests, switches and deletes them, and chooses the one default. The Data Agent answers with them.
- **Six provider types**: OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex, Databricks, and a server of your own that follows the OpenAI API format ([OpenAI-compatible server](#openai-compatible-server)).
- **Env var fallback**: When no DB provider is configured for a given type, `LlmService` falls back to legacy env vars (OpenAI, Anthropic, Azure only).
- **Default provider**: One provider can be flagged as the system default; switching default is atomic (transaction clears existing default before setting new one).
- **Test**: Admins can test a provider: the connection, a structured reply and a function tool call, the last two with the model and effort the Data Agent would use.
- **Per-agent tuning**: System settings store per-agent, per-provider overrides for model, temperature, and reasoning level (`agentConfigs`).
- **Config masking**: Sensitive fields (API keys, tokens) are replaced with `********` in all API responses.
- **In-memory caching**: Decrypted configs and the enabled-providers list are cached for 60 seconds; invalidated on any mutation.

### Use Cases

1. Admins configure one or more LLM providers without redeploying the application.
2. Agents and features call `LlmService.getChatModel(provider?, config?)` to obtain a ready-to-use LangChain chat model.
3. Admins tune per-agent behavior (temperature, model override, reasoning level) without touching provider credentials.
4. Each person sees the registered models they may use and picks one for a question.

### Current Limitations

- Only Data Agent answers and benchmark arms that name one use the registered models. Semantic model generation, suggestions and benchmark arms that name a provider use the provider's config and `agentConfigs`. Of a registered model they read only the [stated context window and prices](#stated-context-window-and-prices).
- The default model and its provider cannot be switched off or deleted, so the last one stays until another model takes the default.
- A provider that is on can have no model that is on: one added while there is a default, or one whose last model was switched off or deleted. No Data Agent question runs on it; everything else that names it still uses its own config.
- A request that names a type reaches one provider of it: the default one, else the oldest enabled one. A benchmark arm that gives a `providerId` is run by the provider's type, so it reaches that same one.
- `GET /api/llm/providers` lists every enabled provider, so two entries can have the same `type`.
- Snowflake Cortex, Databricks and OpenAI-compatible servers have no env var fallback; they require a DB record to function.
- `GET /api/llm/providers` lists database providers only; providers configured through env vars are not in it (other callers of `LlmService.getEnabledProviders()` do see them, with the legacy type string `azure`).

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                       Request Path                              │
│                                                                 │
│  Agent / Feature code                                           │
│       │                                                         │
│       ▼                                                         │
│  LlmService.getChatModel(provider?, runtimeConfig?)             │
│       │                                                         │
│       ├── Resolve the reference (id, type or alias; or default)│
│       │                                                         │
│       ├── Layer 1: DB lookup (LlmProviderService)               │
│       │     LlmProviderService.getDecryptedConfig(ref)          │
│       │     Hit: decrypt + cache (60s TTL)                      │
│       │     Miss: fall through to Layer 2                       │
│       │                                                         │
│       └── Layer 2: Env var fallback (legacy)                    │
│             OPENAI_API_KEY / ANTHROPIC_API_KEY / AZURE_*        │
│                                                                 │
│  ─────────────────────────────────────────────────────────────  │
│                                                                 │
│  Model Resolution Order (for runtimeConfig.model)              │
│                                                                 │
│    0. a registered model: its own name; 1 is not read (#1388)   │
│    1. agentConfig.model  (from system settings agentConfigs)    │
│    2. provider.defaultModel  (config.model stored in DB)        │
│    3. DEFAULT_MODELS[type]  (hardcoded per provider type)       │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│              Admin Configuration Layers                         │
│                                                                 │
│  Layer 1 — llm_providers table                                  │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  type │ name (unique) │ enabled │ isDefault │ encryptedConfig │
│  │  openai        │ ...  │ true    │ false     │ AES-256-GCM...  │
│  │  anthropic     │ ...  │ true    │ true      │ AES-256-GCM...  │
│  └───────────────────────────────────────────────────────────┘  │
│                                                                 │
│  Layer 2 — system_settings.value.agentConfigs  (JSONB)          │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  {                                                        │  │
│  │    "dataAgent": {                                         │  │
│  │      "openai":    { temperature, model, reasoningLevel }, │  │
│  │      "anthropic": { temperature, model, reasoningLevel }  │  │
│  │    },                                                     │  │
│  │    "semanticModel": { ... }                               │  │
│  │  }                                                        │  │
│  └───────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

### Key Design Decisions

**A provider is named by its id**: several providers may share a type (two accounts or two addresses), so the type is no longer a name. What names a provider in a request (`ProviderRef`, `provider-ref.ts`) is its id or, as before, a type or its alias (`azure`). `LlmProviderService.resolveProvider` is the only place that turns one into a provider; see [Provider references](#provider-references). Provider names are unique without case.

**One default, held twice**: the provider of the default model is the provider with `isDefault`. Every write of a provider or a model settles both in the same transaction; see [Default provider and default model](#default-provider-and-default-model).

**Encryption in service, not controller**: `LlmProviderService` holds the encryption key (`getEncryptionKey()`) and encrypts/decrypts in private methods. The controller never sees plaintext credentials.

**In-memory cache over Redis**: The 60-second TTL in-memory cache avoids repeated DB decryption calls for high-frequency agent invocations without introducing a Redis dependency. Invalidated synchronously on every write.

**DB-first, env-fallback**: Production deployments use the DB. The env var path exists purely for backward compatibility during migration. Snowflake Cortex and Databricks never had env var support.

**agentConfigs decoupled from llm_providers**: Per-agent tuning (temperature, model override, reasoning level) lives in `system_settings`, not in `llm_providers`. This allows the same credential to be used with different parameters by different agents without creating additional provider records.

---

## Database Schema

### LlmProvider Model

```prisma
model LlmProvider {
  id              String    @id @default(uuid()) @db.Uuid
  type            String    @db.VarChar(50)
  name            String    @db.VarChar(100)
  enabled         Boolean   @default(true)
  isDefault       Boolean   @default(false) @map("is_default")
  encryptedConfig String    @map("encrypted_config") @db.Text
  lastTestedAt    DateTime? @map("last_tested_at") @db.Timestamptz
  lastTestResult  Boolean?  @map("last_test_result")
  lastTestMessage String?   @map("last_test_message")
  lastTestChecks  Json?     @map("last_test_checks")
  modelsUpgradePending Boolean @default(false) @map("models_upgrade_pending")
  createdByUserId String?   @map("created_by_user_id") @db.Uuid
  updatedByUserId String?   @map("updated_by_user_id") @db.Uuid
  createdAt       DateTime  @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime  @updatedAt @map("updated_at") @db.Timestamptz

  models        LlmModel[]
  createdByUser User? @relation("UserLlmProvidersCreated", ...)
  updatedByUser User? @relation("UserLlmProvidersUpdated", ...)

  @@index([enabled])
  @@index([type])
  @@map("llm_providers")
}
```

### Field Reference

| Field | Type | Description |
|---|---|---|
| `id` | UUID | Primary key |
| `type` | VARCHAR(50) | Provider type identifier (see valid values below); several providers may share it |
| `name` | VARCHAR(100) | Human-readable display name, unique without case (`llm_providers_name_lower_key`) |
| `enabled` | BOOLEAN | Whether this provider is available for use |
| `isDefault` | BOOLEAN | Whether this is the system default provider |
| `encryptedConfig` | TEXT | AES-256-GCM encrypted JSON config blob |
| `lastTestedAt` | TIMESTAMPTZ | Timestamp of most recent test |
| `lastTestResult` | BOOLEAN | Result of the last test's `connection` check: `true` = passed, `false` = failed, `null` = never tested |
| `lastTestMessage` | TEXT | Message from the last test (success string or error excerpt, max 500 chars) |
| `lastTestChecks` | JSONB | The three checks of the last test (see [the test endpoint](#post-apillmprovidersidtest)); `null` = never tested, or last tested before the checks existed |
| `modelsUpgradePending` | BOOLEAN | Set by the migration on the providers that existed then; cleared when their model is made |
| `createdByUserId` | UUID | User who created this record (nullable, SetNull on user delete) |
| `updatedByUserId` | UUID | User who last updated this record |
| `createdAt` | TIMESTAMPTZ | Record creation timestamp |
| `updatedAt` | TIMESTAMPTZ | Last update timestamp (auto-updated) |

### LlmModel Model

A model of a provider (`llm_models`). Deleting the provider deletes its models.

| Field | Type | Description |
|---|---|---|
| `id` | UUID | Primary key |
| `providerId` | UUID | The provider (cascade) |
| `model` | VARCHAR(200) | The exact name at the provider: the deployment for Azure OpenAI, the endpoint for Databricks. Unique per provider |
| `name` | VARCHAR(100) | Shown to people |
| `description` | VARCHAR(200) | Optional |
| `enabled` | BOOLEAN | Default `false` |
| `isDefault` | BOOLEAN | At most one row (`llm_models_one_default`), and it is enabled (check `llm_models_default_enabled`) |
| `contextWindow` | INTEGER | Optional, in tokens (see [Stated context window and prices](#stated-context-window-and-prices)) |
| `prices` | JSONB | Optional, USD per million tokens, as an entry of [`benchmarks.prices`](#overrides-benchmarksprices) without provider, model and date |
| `steps` | JSONB | Optional settings per Data Agent phase: `{ <phase>: { model?, reasoningLevel?, temperature?, lookupModel? } }`; `lookupModel` is for Azure OpenAI only (see [the upgrade](#upgrade-of-existing-providers)) |
| `lastTestedAt`, `lastTestResult`, `lastTestMessage`, `lastTestChecks` | | The last test, as on the provider |
| `testedFor` | VARCHAR(64) | Keyed hash of what that test ran on (see [Tested models](#tested-models)); never returned |
| `position` | INTEGER | Order among the models of a provider |
| `createdByUserId`, `updatedByUserId` | UUID | Nullable, SetNull on user delete |
| `createdAt`, `updatedAt` | TIMESTAMPTZ | |

A new provider gets one model: `firstModel` of the request, else the one its config names (for Azure OpenAI the `deployment`, for Databricks the `endpoint`), else none. It is on, and the default, at once when no model is the default yet and the environment variables do not answer; otherwise it is off until it is tested. A changed model name in the provider's config is carried over to the model that had the old name; a shown name an administrator changed is kept. Switching a provider on or off leaves the switches of its models alone, but a model of a provider that is off cannot be used.

### Default provider and default model

**While a provider that is on has a model that is on, exactly one such model is the default**, and its provider is the default provider. Every write of a provider or a model takes the same table lock first (`lockProviders`), decides on what it reads under it and commits both flags together, so this holds with concurrent requests and several API processes.

- The default changes with `PUT /api/llm/default-model`, or with `isDefault: true` on a provider, which takes the first of its models that is on and tested. Both refuse a model that is off or [needs a test](#tested-models) with 409 `MODEL_NOT_TESTED`.
- The default model cannot be switched off or deleted, and its provider cannot be switched off, deleted or lose the flag: 409 `MODEL_IS_DEFAULT`. Choose another default first.
- With no default yet, the first model that passes its test when it is added, or is switched on, becomes it.

After a write of a provider the default is settled in this order (`chooseDefaultProvider`), among the providers that have a model that is on:

1. The enabled provider with `isDefault`.
2. The oldest enabled provider of the type `LLM_DEFAULT_PROVIDER` names (else `openai`).
3. When the environment variables can answer for that type: none, and the environment goes on answering. This is the one exception to the rule above; it ends when an administrator chooses a default model.
4. Else the oldest enabled provider.

A provider that still waits for [the upgrade](#upgrade-of-existing-providers) keeps its place as the default without a model.

### Tested models

A model passes when **all three** checks passed; the connection alone is no pass. The checks are those of [the provider test](#post-apillmprovidersidtest), with this model and its steps, whatever the provider's config names: `connection` uses the model, `structuredOutput` the model and settings of the `router` step, `toolCalling` those of `research_scope`. What a step does not set comes from `agentConfigs.dataAgent.<type>`, but never the model name. The requests are those of an answer on the model (`registeredAnswerConfig`).

`needsTest` is true when no passed test fits the model as it is now. A test stores a keyed hash of the provider's id and config, the model and its steps (`testedFor`, `model-test-proof.ts`), and `needsTest` compares it. So a change of the steps, the key or the address asks for a new test without any row being written, and a test that ran while the config changed does not count.

- Switching a model on, and choosing it as the default, need `needsTest: false`.
- A model that is on goes on working while it needs a test, and stays the default. The same holds for a model made by the upgrade, which was never tested in this way.

**`testToken`.** A passed test of a model that is not saved answers with a token to save it with, so the same thing is not tested twice. It is `<expiry>.<HMAC-SHA256>`, valid for 15 minutes, bound to the provider's id and config, the model and its steps, and compared in constant time. It holds none of these. Its key and that of `testedFor` are derived from `ENCRYPTION_KEY` with HKDF, each for that purpose only. A token that has expired or does not fit counts as no test.

### Upgrade of existing providers

The migration `add_llm_models` adds the table, drops the unique index on `type`, makes names unique without case (of equal names the oldest keeps it, the others get " (2)", " (3)") and marks every existing provider `models_upgrade_pending`. The model name is in the encrypted config, which SQL cannot read, so a start-up step of the API (`ModelUpgradeService`) makes the models:

- Each marked provider gets one model, as above, with the provider's last test. Its `steps` are what `agentConfigs.dataAgent.<type>` (provider level and phases) makes of each phase, only where that differs from what applies without them, so each phase keeps its model, effort and temperature.
- For Azure OpenAI a step never names a `model`, because a configured model name never changed the deployment that was called. It did change the name used for the capability, window and price lookup and for records, so the step holds that name in `lookupModel` and the call keeps the deployment. Each phase so keeps its settings exactly.
- Each provider is upgraded under a table lock, and the marker is cleared in the same transaction. So it happens once, also with two API processes, and a model deleted later does not come back.
- The model it makes is shared with everyone (`everyone / use`, #1392) in the same transaction, because everyone could choose every provider. A model that an administrator had already registered under that name gets no grant. The migration `model_access` gives the same grant to models that the step made before that migration existed (development databases): those without a creator and without an `llm_model.created` audit entry.
- A provider whose config cannot be read, or names no model, stays marked and is tried again at the next start or when it is saved. The start never fails.
- A deployment configured by the environment variables only has no provider row and gets no model.

`agentConfigs` is left as it is, `semanticModel` and `dataAgent` alike.

### Provider references

`LlmProviderService.resolveProvider(ref)`:

- **A type** (or alias): the default provider when it is of that type, else the oldest enabled one of that type, else none, and `LlmService` falls back to the environment variables.
- **An id**: that provider. When it is switched off or deleted, `409 PROVIDER_NOT_AVAILABLE`; it never falls back to another provider or to the environment.

**A Data Agent question** names a model, not a provider (#1393). How a provider that an older chat or older settings name is read as a model: [Which model a question runs on](#which-model-a-question-runs-on-1393). Two cases still answer from the provider's config: it waits for [the upgrade](#upgrade-of-existing-providers), or there is no default model at all (a new installation, or the environment answers).

`agentConfigs.<agent>.<type>` is looked up by the type of the resolved provider, so providers of one type share those settings. Traces (`llm_traces.provider`) record the type, never an id.

### Valid Provider Type Values

| `type` | Display Name |
|---|---|
| `openai` | OpenAI |
| `anthropic` | Anthropic |
| `azure_openai` | Azure OpenAI |
| `snowflake_cortex` | Snowflake Cortex |
| `databricks` | Databricks |
| `openai_compatible` | OpenAI-compatible (your own server) |

### Encrypted Config Structure Per Provider Type

The `encryptedConfig` field decrypts to a JSON object. The fields stored per provider type are:

| Provider Type | Config Fields | Sensitive Fields |
|---|---|---|
| `openai` | `apiKey` (required), `model` (optional) | `apiKey` |
| `anthropic` | `apiKey` (required), `model` (optional) | `apiKey` |
| `azure_openai` | `apiKey` (required), `endpoint` (required URL), `deployment` (required), `apiVersion` (optional, default `2024-02-01`; used only with [the Azure OpenAI switch](#azure-openai) off, the default), `model` (optional display name) | `apiKey` |
| `snowflake_cortex` | `account` (required, e.g. `xy12345.us-east-1`), `pat` (required, Personal Access Token), `model` (optional) | `pat` |
| `databricks` | `host` (required, workspace hostname without `https://`), `token` (required, Personal Access Token), `endpoint` (required, serving endpoint name) | `token` |
| `openai_compatible` | `baseUrl` (required), `apiKey`, `headers` (at most 10), `structuredOutput` (`json_schema`, `tool`, `json_object`), `sendsReasoningEffort`, `maxTokensField` (`max_tokens`, `max_completion_tokens`); no model | `apiKey`, each value of `headers` |

### Default Models Per Provider Type

When no `model` is specified in the stored config or at runtime, these defaults are used:

| Provider Type | Default Model |
|---|---|
| `openai` | `gpt-6.1-terra` |
| `anthropic` | `claude-sonnet-5-6` |
| `azure_openai` | (uses deployment name) |
| `snowflake_cortex` | `claude-3-7-sonnet` |
| `databricks` | (uses endpoint name) |
| `openai_compatible` | none: the model of the provider (`llm_models`) |

---

## Security

### Credential Encryption

Provider configurations are encrypted using AES-256-GCM via the shared `encryption.util.ts` utility. The encryption key is read from the `ENCRYPTION_KEY` environment variable (32-byte key required). This is the same utility used for `DataConnection` credentials.

```
encrypt(JSON.stringify(config), encryptionKey)  →  encryptedConfig column
decrypt(encryptedConfig, encryptionKey)         →  JSON.parse(...)  →  config object
```

The encryption key is loaded once in the `LlmProviderService` constructor via `getEncryptionKey()` and stored as a `Buffer` on the service instance.

### Config Masking in API Responses

Sensitive fields are never returned in plaintext. Before any config is serialized into an API response, `maskConfig()` replaces each sensitive field value with `'********'`. The sensitive fields per provider type are defined in `SENSITIVE_FIELDS` in `provider-config.types.ts`.

```typescript
const SENSITIVE_FIELDS: Record<ProviderType, string[]> = {
  openai:           ['apiKey'],
  anthropic:        ['apiKey'],
  azure_openai:     ['apiKey'],
  snowflake_cortex: ['pat'],
  databricks:       ['token'],
  openai_compatible: ['apiKey', 'headers'],
};
```

For `headers`, the names are returned and each value is masked.

**Secrets in a request** (`provider-secrets.ts`, all types): `PATCH` and `POST /test` with a `providerId` take a secret sent as `********`, or left out, from the stored config.

- With another address than the stored one (`baseUrl`, `endpoint`, `account`, `host`) this is a 400: a stored secret is sent only to the address it was given for.
- A mask with no stored value behind it is a 400, so the mask is never stored.
- `apiKey: null` or `""` removes the key of an `openai_compatible` provider; `headers: {}` or `null` removes its headers. With another address, what is not wanted any more has to be removed this way.

Create, get and update return masked configs; list, delete and test return no config. The decrypted config is only ever passed internally from `LlmProviderService` to `LlmService` for model instantiation.

### Type-Specific Config Validation

Before encryption, the submitted config is validated against a per-type Zod schema (`CONFIG_SCHEMAS[dto.type]`). Invalid configs are rejected with HTTP 400, naming the fields in `details.fields` (such as `config.apiKey`), before any write to the database.

### Provider Type Immutability

Once a provider is created, its `type` cannot be changed. The `PATCH` endpoint validates new config against the existing provider's type. The `type` field is absent from `UpdateLlmProviderDto`.

---

## RBAC Permissions

### Permission Definitions

| Permission | Description |
|---|---|
| `llm_providers:read` | View LLM provider configurations |
| `llm_providers:write` | Create, update, and manage LLM providers |
| `llm_providers:delete` | Delete LLM provider configurations |

### Role Assignments

| Permission | Admin | Contributor | Viewer |
|---|---|---|---|
| `llm_providers:read` | Yes | Yes | Yes |
| `llm_providers:write` | Yes | No | No |
| `llm_providers:delete` | Yes | No | No |

### Endpoint Permission Mapping

| Endpoint | Required Permission |
|---|---|
| `GET /api/llm/providers` | `llm_providers:read` |
| `POST /api/llm/providers` | `llm_providers:write` |
| `GET /api/llm/providers/:id` | `llm_providers:write` |
| `PATCH /api/llm/providers/:id` | `llm_providers:write` |
| `DELETE /api/llm/providers/:id` | `llm_providers:delete` |
| `POST /api/llm/providers/:id/test` | `llm_providers:write` |
| `POST /api/llm/providers/test` | `llm_providers:write` |
| `GET /api/llm/providers?scope=all` | `llm_providers:write` |
| `GET`, `POST /api/llm/providers/:id/models` | `llm_providers:write` |
| `PATCH /api/llm/providers/:id/models/:modelId` | `llm_providers:write` |
| `DELETE /api/llm/providers/:id/models/:modelId` | `llm_providers:delete` |
| `POST /api/llm/providers/:id/models/test`, `.../models/:modelId/test` | `llm_providers:write` |
| `PUT /api/llm/default-model` | `llm_providers:write` |
| `GET /api/llm/models` | Any signed-in user; answers only what the person may use |
| `GET`, `PUT /api/llm/models/:id/access`, `DELETE .../access/:grantId` | `llm_providers:write`; the writes need a web session |

Note: `GET /api/llm/providers` (list) uses `llm_providers:read`, which all roles have. `GET /api/llm/providers/:id` (detail) uses `llm_providers:write` because it is intended for admin management UIs and returns the full masked config.

---

## API Endpoints

### Base URL

`/api/llm/providers`

All endpoints require a valid JWT Bearer token.

### GET /api/llm/providers

List all enabled providers. Used by the agent configuration UI. The question box reads `GET /api/llm/models`.

**Permission**: `llm_providers:read`

**Response 200**:
```json
{
  "data": {
    "providers": [
      {
        "id": "uuid",
        "type": "openai",
        "name": "OpenAI",
        "enabled": true,
        "isDefault": true,
        "model": "gpt-4o"
      },
      {
        "id": "uuid",
        "type": "anthropic",
        "name": "Anthropic",
        "enabled": true,
        "isDefault": false,
        "model": "claude-sonnet-5-6"
      }
    ]
  }
}
```

Note: This endpoint returns the `LLMProviderInfo` shape (no `config` field). Sensitive credentials are not exposed. `model` (the name at the provider) is for callers with `llm_providers:write` only, as are `lastTestedAt`, `lastTestResult`, `lastTestMessage` and `lastTestChecks`: the name can be that of a model the caller was not given ([Who can use a model](#who-can-use-a-model)), and a provider's error text can name an account or a deployment.

`?scope=all` (`llm_providers:write`) lists every provider, disabled ones too, in the shape of `GET /api/llm/providers/:id`, each with its `models` ([shape](#model-endpoints)).

---

### POST /api/llm/providers

Create a new LLM provider, and with it its [model](#llmmodel-model). Several providers may have the same type.

**Permission**: `llm_providers:write`

**Request Body**:
```json
{
  "type": "openai",
  "name": "OpenAI",
  "enabled": true,
  "isDefault": false,
  "config": {
    "apiKey": "sk-...",
    "model": "gpt-4o"
  }
}
```

**Field Validation**:
- `type`: one of `openai`, `anthropic`, `azure_openai`, `snowflake_cortex`, `databricks`, `openai_compatible`
- `name`: string, 1–100 characters
- `enabled`: boolean, default `true`
- `isDefault`: boolean, default `false`
- `config`: object validated against per-type schema (see Database Schema section)
- `firstModel`: optional `{ model, name, description? }`, the first model in place of the one the config names

**Response 201**:
```json
{
  "data": {
    "id": "uuid",
    "type": "openai",
    "name": "OpenAI",
    "enabled": true,
    "isDefault": false,
    "config": {
      "apiKey": "********",
      "model": "gpt-4o"
    },
    "model": "gpt-4o",
    "lastTestedAt": null,
    "lastTestResult": null,
    "lastTestMessage": null,
    "lastTestChecks": null,
    "createdAt": "2026-03-06T00:00:00Z",
    "updatedAt": "2026-03-06T00:00:00Z"
  }
}
```

**Error Responses**:
- `400 Bad Request` — invalid config fields for the selected type
- `409 Conflict`, `PROVIDER_NAME_TAKEN` — another provider has this name (upper and lower case are the same)
- `409 Conflict`, `MODEL_NOT_TESTED` — `isDefault: true` while another model is the default

The [default is then settled](#default-provider-and-default-model).

---

### GET /api/llm/providers/:id

Get full provider details including masked config. Intended for the admin edit form.

**Permission**: `llm_providers:write`

**Response 200**:
```json
{
  "data": {
    "id": "uuid",
    "type": "azure_openai",
    "name": "Azure OpenAI",
    "enabled": true,
    "isDefault": false,
    "config": {
      "apiKey": "********",
      "endpoint": "https://myresource.openai.azure.com",
      "deployment": "gpt-4o",
      "apiVersion": "2024-02-01"
    },
    "model": "gpt-4o",
    "lastTestedAt": "2026-03-06T12:00:00Z",
    "lastTestResult": true,
    "lastTestMessage": "Connection successful",
    "lastTestChecks": {
      "connection": { "status": "passed" },
      "structuredOutput": { "status": "passed" },
      "toolCalling": { "status": "passed" }
    },
    "createdAt": "2026-03-06T00:00:00Z",
    "updatedAt": "2026-03-06T00:00:00Z"
  }
}
```

**Error Responses**:
- `404 Not Found` — provider ID does not exist

---

### PATCH /api/llm/providers/:id

Update an existing provider. The `type` field cannot be changed. Config is validated against the existing provider's type.

**Permission**: `llm_providers:write`

**Request Body** (all fields optional):
```json
{
  "name": "My OpenAI",
  "enabled": false,
  "isDefault": true,
  "config": {
    "apiKey": "sk-new-key",
    "model": "gpt-4o-mini"
  }
}
```

If `config` is omitted, the existing encrypted config is preserved. If `config` is provided, it is validated against the full per-type schema and replaces the stored blob (it is not merged), except for secrets: one sent as `********` or left out is the stored one ([Config Masking](#config-masking-in-api-responses)).

`isDefault: true` needs a model of the provider that is on and tested, which becomes the default model.

**Response 200**: Same shape as POST response.

**Error Responses**:
- `400 Bad Request` — invalid config, a masked secret with no stored value, or another address without the secrets
- `404 Not Found` — provider ID does not exist
- `409 Conflict`, `PROVIDER_NAME_TAKEN` — another provider has this name
- `409 Conflict`, `MODEL_IS_DEFAULT` — `enabled: false` or `isDefault: false` on the provider of the default model
- `409 Conflict`, `MODEL_NOT_TESTED` — `isDefault: true` without a model that is on and tested

---

### DELETE /api/llm/providers/:id

Delete a provider record and its models. The provider of the default model is refused. A request that names a deleted provider by its type reaches the next one of that type, else the environment; by its id it is `409 PROVIDER_NOT_AVAILABLE`.

**Permission**: `llm_providers:delete`

**Response 204**: No content.

**Error Responses**:
- `404 Not Found` — provider ID does not exist
- `409 Conflict`, `MODEL_IS_DEFAULT` — the provider holds the default model

---

### POST /api/llm/providers/:id/test

Test an existing provider, enabled or not, with its own stored config. Records the result and timestamp on the provider row regardless of outcome. The checks (`apps/api/src/llm/provider-test.ts`) run in this order:

| Check | Model | Passes when |
|---|---|---|
| `connection` | The provider's own model | It answers `'Say "hello" in one word.'` |
| `structuredOutput` | The Data Agent's `router` phase (`agentConfigs.dataAgent[type]`) | It replies in a small schema (`withStructuredOutput`) |
| `toolCalling` | The Data Agent's `research_scope` phase, as `getToolCallingModel` builds it | It calls the one function tool it is given |

- Each check has at most 30 seconds, retries included, and 2,000 output tokens.
- The whole test has at most 45 seconds, so it is stored and answered before the 50 seconds of a request (`@RequestBudget()`). nginx waits 120 seconds for this route (`infra/nginx/nginx.conf`); the VPS configuration (`infra/deploy/knecta.conf`) has no location of its own for it and waits 65 seconds.
- When `connection` fails, the other two are `skipped`.
- For Azure OpenAI with its [switch](#azure-openai) on, a `connection` check that fails with no connection, or with a 404 that does not name the deployment or the model, also says that the v1 address did not answer and that an administrator can switch off the Responses API for Azure OpenAI (`isAzureV1Unanswered`, `apps/api/src/llm/azure-v1.ts`).
- `toolCalling` is tried once without reasoning when the provider refuses tools together with a reasoning effort, as a Deep research answer does. It then passes, and its `message` says so.
- A reply cut at the output limit and a check that had its full 30 seconds are `failed`, with that as the message.
- A check cut short by the limit of the whole test, or not started because of it, is `skipped` with a message, never `failed` or `passed`: it says nothing about the provider.
- With `dataAgent.activity.reasoningSummary.enabled` on, the last two checks ask for a reasoning summary, as the Data Agent does.

**Permission**: `llm_providers:write`

**Response 201**:
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "checks": {
      "connection": { "status": "passed" },
      "structuredOutput": { "status": "passed" },
      "toolCalling": {
        "status": "failed",
        "message": "400 Function tools with reasoning_effort are not supported in /v1/chat/completions."
      }
    }
  }
}
```

When the connection fails:
```json
{
  "data": {
    "success": false,
    "message": "401 Unauthorized",
    "checks": {
      "connection": { "status": "failed", "message": "401 Unauthorized" },
      "structuredOutput": { "status": "skipped", "message": "Not run: the connection failed." },
      "toolCalling": { "status": "skipped", "message": "Not run: the connection failed." }
    }
  }
}
```

For `openai_compatible` the result can hold `structuredOutputProposal`: when the configured way to ask for a structured reply fails, the other two are tried in the order `json_schema`, `tool`, `json_object`, within the same 45 seconds, and the first that works is proposed. `structuredOutput` stays `failed` and nothing is changed. The test runs on the default model of the provider, else on the first that is on, else on one that is off. When the provider has no model, `connection` reads its list of models and the other two checks are `skipped`.

`success` and `message` are those of `connection` alone; `status` is `passed`, `failed` or `skipped`. A message is cut at 500 characters, after the provider's credentials (`SENSITIVE_FIELDS`), and a shortened key the provider quotes back, are replaced with `[hidden]`. The endpoint returns HTTP 201 regardless of test outcome.

**Error Responses**:
- `404 Not Found` — provider ID does not exist

---

### POST /api/llm/providers/test

The same checks on settings that are not saved, for the form. Nothing is stored or cached.

**Permission**: `llm_providers:write`

**Request Body**: `{ type, config, model?, providerId? }`

- `model`: the exact name to test. Without it: the one of `config`, else the default of the type. The effort and temperature are those of the Data Agent's settings for the type.
- `openai_compatible` without `model`: only `GET <baseUrl>/models` is read, no model is called, and the other two checks are `skipped`. A pass says how many models the server offers.
- `providerId`: the stored provider that is being edited, of the same type. It gives the secrets the request masks or leaves out, to its own address only.

**Response 201**: as `POST /api/llm/providers/:id/test`.

**Error Responses**:
- `400 Bad Request` — invalid config, a masked secret with no stored value, another address without the secrets, or another type than the stored provider's
- `404 Not Found` — `providerId` does not exist

### Model endpoints

Full requests, responses and codes: [`docs/API.md`](../API.md#llm-models). A model for administrators:

```json
{
  "id": "uuid",
  "providerId": "uuid",
  "model": "model-large",
  "name": "Large",
  "description": "For hard questions",
  "enabled": true,
  "isDefault": true,
  "sharedWith": "administrators",
  "steps": { "router": { "model": "model-small", "reasoningLevel": "low" } },
  "position": 0,
  "contextWindow": 200000,
  "prices": { "inputPerMTok": 1.5, "outputPerMTok": 6 },
  "lastTestedAt": "2026-12-29T10:00:00.000Z",
  "lastTestResult": true,
  "lastTestMessage": "Connection successful",
  "lastTestChecks": { "connection": { "status": "passed" }, "structuredOutput": { "status": "passed" }, "toolCalling": { "status": "passed" } },
  "needsTest": false,
  "createdAt": "2026-12-29T10:00:00.000Z",
  "updatedAt": "2026-12-29T10:00:00.000Z"
}
```

- `sharedWith` is `administrators`, `some` or `everyone`, from the grants alone (`AccessService.sharedOf`, one query for a whole list); `isDefault` stays apart ([Who can use a model](#who-can-use-a-model)).
- `lastTestResult` is the connection alone; read `needsTest` to know whether the model may be switched on.
- **Steps** name models of the same provider: any other name is 422 `STEP_MODEL_UNKNOWN`. A name from the upgrade that is stored on the model already may stay. A model that a step of another model uses cannot be deleted (409 `MODEL_USED_BY_STEPS`). `lookupModel` is refused with 400 except for Azure OpenAI. A test refuses the same names before it calls anything.
- The name at the provider cannot be changed: another model is another row.
- **Tests** take 10 per person per minute per API process, over all routes that run one (429 `RATE_LIMITED`), and count as [AI usage](AI-USAGE.md) `provider_test`, so they stop at the daily cap.
- **`GET /api/llm/models`** is what anyone may choose from: name, description and provider name of models that are on, of providers that are on. Never the name at the provider, a step, a price or a test. Which of them a person gets is below.
- **`available`** in the same answer is true when a question of the person finds something to answer with (#1394): a model of the list, or, when it is empty, what `ModelChoiceService` falls back to. `LlmService.canAnswer` then makes the client of that run, and sends nothing: a provider counts with a configuration that can be read, an environment type with its key. The answer names nothing of it. `AvailableModelsService` holds this, and home's `no_llm_provider` reads the same.
- **`webSearch`** of each model says whether its provider can search the web (`openai`, `anthropic`, `azure_openai`; `llm/web-search-support.ts`). **`defaultWebSearch`** says the same of what a question of the person runs on when it names no model: the model `ModelChoiceService` picks or, with none, the provider or environment variables it falls back to; `false` when nothing answers. The question box uses both ([Web search](DATA_AGENT.md#web-search)).

### Who can use a model

A person may use a model when it and its provider are on and one of these holds: the person has the role Admin, the model is the default, or a grant reaches them (everyone, themselves or a group of theirs). Built with [access control](ACCESS-CONTROL.md#llm-models) (#1392); shared through `GET|PUT|DELETE /api/llm/models/:id/access`, for administrators.

`ModelAccessService` (`llm/model-access.service.ts`, exported by `LlmModule`) answers it, for `RequestUser` or any `{ id, roles }`:

| Method | Answer |
|---|---|
| `usableModels(person)` | The models the person may use, as `GET /api/llm/models` returns them |
| `mayUseModel(person, modelId)` | Whether they may use this one; false for an unknown or malformed id |

- Each call reads the database once. There is no cache, so a removed grant or group membership counts at the next call on every API process.
- Who may comes from `AccessService.where`; this service adds only "on".
- A new model is shared with nobody. A grant on the default model is stored and has no effect while it is the default.
- Choosing another default changes no grant. Who had the old default only as the default loses it; `GET /api/llm/models/:id/access` of the old one says who keeps it, for the warning before the change.
- Models the environment variables set up, and the models a benchmark arm names, have no row and are not items.
- The Data Agent and MCP ask it for every question ([which model a question runs on](#which-model-a-question-runs-on-1393)).
- **On the screen:** an administrator shares a model in the Share dialog of the providers page ([LlmProvidersPage](#llmproviderspage-and-llmprovidersettings)).
- **The [access review](ACCESS-CONTROL.md#13-access-review-api) lists every model**, also one that is off, and shows the default one as open to everyone.

### Audit

`llm_model.created`, `updated`, `enabled`, `disabled`, `deleted`, `default_changed` and `tested`, on the model, written in the transaction of the change, also when a write of a provider caused it. Meta holds the provider's id, field names (`fields`), the outcomes of the three checks and `previousModelId`. The test of an unsaved model is `llm_model.tested` on the provider with `saved: false`. Never a name, a key, an address, a price or a message of a test. The start-up upgrade writes none, for its grants either.

Sharing a model writes `access.granted` and `access.revoked` on it (target `llm_model`): the kind and id of the subject and the levels only.

---

## Provider Integration

`LlmService.createModelFromDbConfig()` constructs LangChain chat model instances from decrypted configs. The `LlmModelConfig` runtime override (temperature, model, reasoningLevel) is applied on top of the stored defaults.

```typescript
interface LlmModelConfig {
  temperature?: number;   // 0–2, overrides stored default (default: 0)
  model?: string;         // overrides stored defaultModel
  reasoningLevel?: string; // provider-specific reasoning control
  effortIsDefault?: boolean; // set by the phase resolver: the effort came from code defaults
  phases?: AgentPhasesConfig; // Data Agent per-phase overrides (read by the phase methods only)
  deployment?: string;    // Azure OpenAI only: the deployment of a registered model, also per phase
  lookupModel?: string;   // Azure OpenAI only: the name its capabilities are looked up by
}
```

### What a Data Agent answer runs on (#1388)

An answer runs on one `AnswerModel` (`apps/api/src/llm/llm.service.ts`): the question's route makes it, and Standard, Deep research, an ontology without a semantic model and the benchmark's control arm pass it on as one value. `apps/api/src/data-agent/agent/answer-model.ts` is the only place that makes one.

| Field | Registered model | Environment provider, or a benchmark arm that names a provider |
|---|---|---|
| `id` | the id in `llm_models` | null |
| `name` | the model's display name | the model name |
| `provider` | the type and the name of its provider | the type, and the name of the saved provider or of the type |
| `ref` | the provider's id | the type, or nothing for the default provider |
| `config` | the model, its settings per step, and effort and temperature of `agentConfigs.dataAgent[type]` where a step has none | `agentConfigs.dataAgent[type]` as a whole; for an arm, its own model over the benchmark's settings snapshot |

**Which model.** In this order:

1. The model decided for the question ([below](#which-model-a-question-runs-on-1393)).
2. When no registered model answers, as in a deployment with no provider in the database: the environment provider, or the one the chat names from before, as described under "Agent Configuration".

A model that goes off between the last check and the start of the run ends the answer `failed` with `provider_not_available`. An error of the provider ends it too. Neither is ever answered by another model.

`LlmService.resolveModel(modelId)` returns `{ modelId, providerId, providerType, providerName, model, name, steps }`, or null when the model or its provider is off or gone. It is kept for 60 seconds and dropped when a provider or model changes.

#### Which model a question runs on (#1393)

`ModelChoiceService` (`llm/model-choice.service.ts`) is the only place that decides it, for the web, a personal access token and MCP, in Standard, Deep research and without a semantic model:

1. The model the question names (`modelId`). One the person cannot use is refused with 403 `MODEL_NOT_AVAILABLE`, the same for an id that does not exist: no message, no model call, no trace.
2. The model of the chat's last question.
3. The person's default model (`defaultModelId` of the user settings).
4. The default model of the platform.

In 2 to 4 a model the person can no longer use (off, deleted, or no longer shared with them) is skipped, and the answer says so: `modelNotice` `{ code: 'model_unavailable', from, to }` with the display names. `from` is the first one that was lost, by its name of then, also when it was deleted.

**A lost default of a person is reported once** (#1394), by the first question it is lost for; later ones skip it silently, on the web and through MCP. The choice is kept: when the model is back, it is the default again. After the question is stored (or its answer starts on another model), `noteDefault` sets `default_model_name` to null and keeps `default_model_id`: an id without a name means "reported". The first question that runs on the model again sets the name, so the next loss is reported too. A deleted model leaves neither. Reading a chat never marks it. `version` of the settings does not change. Questions at the same moment, also on two servers, can each show the notice; so can one after a failed write, which never fails the question.

- **Twice.** It is decided when the question is stored, and the stored model is checked again when its answer starts. Nothing in the stream request names a model. One lost in between is replaced by the person's default, else the platform's, with the same notice; the question was accepted, so it is not refused then.
- **Order of the checks of a question:** the chat (404), access to its ontology (403 `ONTOLOGY_ACCESS_REMOVED`), its switch (409 `ONTOLOGY_NOT_AVAILABLE`), the model (403 `MODEL_NOT_AVAILABLE`). The daily token cap (429) comes when the answer starts. MCP checks the ontology, the model and the cap before it creates the chat. So nobody learns about a model through an ontology that is closed to them, and a wrong model does not count as use.
- **Several servers.** Who may use what is read from the database each time (`ModelAccessService`), so a change made on another server counts at once. Settings of the model (its steps, its key) are up to 60 seconds old ([caching](#caching)).
- **Benchmarks** name the model of an arm; nothing here is asked for them, and an arm can name a model that is off.

**Where it is stored.** `data_chats.llm_model_id` with `last_model_name`, and `user_settings.default_model_id` with `default_model_name`. The keys are set null when the model is deleted; the names stay, for the notice (that of a person until it was given). `data_chat_messages.model_choice` holds the decision for one answer. It is a column of its own because claiming, stopping and ending a pending answer compare its whole `metadata`, also in the version before. No response holds these columns: a chat has `model` and `modelNotice`, an answer `metadata.answerModel` and `metadata.modelNotice`.

**From before a question could name a model.** `data_chats.llm_provider` and `defaultProvider` of the user settings name a provider, by id or type. They are read as a model at every question: the models of existing providers are made at the start of the API (above), possibly by another server, and a server of the version before may still write either one during an update.

| The provider | Read as |
|---|---|
| is on and has models the person can use | the oldest of them, which is the one the upgrade made; of a type, the default provider first |
| has models, none of them for this person | lost |
| is on without a model, and waits for the upgrade, or no model at all is the default | the provider itself, as before |
| is off, or was deleted | lost; for a type, the environment while no model at all is the default and it has a key of that type |

For a lost provider `from` is the model name the chat's last answer recorded, else the provider's name, else "The earlier model". The next question of a chat stores its model on it, so the provider is not read again. A chat that names neither a model nor a provider follows the person's default, then the platform's; before models could be chosen it always ran on the platform's. A `defaultProvider` still in the settings is newer than the model beside it, because choosing a model removes it. When a question reports it as lost, it becomes the id of the model it stood for (none when the provider is gone), so that it counts again when that is back; a server of the version before then sees no default, and one it writes is read again. Requests that send `llmProvider` for a chat or `defaultProvider` are accepted for one release, and the value is ignored.

**Proof of the upgrade.** `apps/api/test/llm-models-upgrade-requests.pg.integration.spec.ts` (#1395) fills a database of the version before the epic, upgrades it, and compares every request with a table of what that version sent: address, model, and parameters.

**Name, effort and temperature of a step of a registered model.**

| Value | Order |
|---|---|
| Model name | the step's own model, else the registered model. `agentConfigs.dataAgent[type].model` and the `model` of its phases are not read |
| Effort, temperature | the step's, else the phase of `agentConfigs.dataAgent[type]`, else its provider-level value, else the code default |

**Azure OpenAI.** The name of a registered model is a deployment, and one provider can have several. The deployment a call goes to (in the address by default, in the body as `model` at the [v1 address](#azure-openai) with that switch on) changes only by that name (`deployment`, for the whole answer or for one step), in every client: chat, structured, streaming, Responses and tool calling. A plain `model` never changes it; it names a model to look up. A deployment is looked up by its `lookupModel`, else by the `model` of the provider when it is the provider's own deployment, else by its own name.

**Benchmark arms** come in two forms ([`BENCHMARKS.md`](BENCHMARKS.md#arms-on-a-registered-model-1395)):

- An arm with a `modelId` runs on that registered model as it was when the benchmark started: `LlmService.readModelToPin` reads it once, the benchmark keeps it in its settings snapshot, and `pinnedAnswerModel` makes the `AnswerModel` of each trial from that copy (`apps/api/src/llm/pinned-model.ts`). Only the provider's credentials are read when a trial runs.
- An arm that names a provider and a model never reads a registered model, so its settings per step do not reach a trial. Only the price can come from one of the same provider and name ([Stated context window and prices](#stated-context-window-and-prices)).

Traces, usage rows and `modelsByPhase` hold the provider's type and the model name, not the display names.

### Credential and host of each client (#879)

Every chat client is called with the credential and the address of its own provider, and with nothing else.

| Provider | Credential of a saved provider | Credential from the environment | Host |
|---|---|---|---|
| OpenAI | `apiKey` | `OPENAI_API_KEY` | `api.openai.com` |
| Anthropic | `apiKey` | `ANTHROPIC_API_KEY` | `api.anthropic.com` |
| Azure OpenAI | `apiKey` | `AZURE_OPENAI_API_KEY` | the configured `endpoint` |
| Snowflake Cortex | `pat` | none | `{account}.snowflakecomputing.com` |
| Databricks | `token` | none | the configured `host` |
| OpenAI-compatible server | `apiKey` and `headers`, both optional | none | the configured `baseUrl` |

- **`ChatOpenAI` takes the credential as `apiKey`.** It ignores `openAIApiKey` and then reads `OPENAI_API_KEY`. The embeddings client reads `openAIApiKey`.
- **A missing, empty or blank credential is refused** before a client is built ("… not configured", "… not fully configured"). A saved provider never falls back to the environment, not even to the variable of its own type.
- **The clients' other environment variables do not reach a saved provider.** The address (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`), the OpenAI organisation and project (`OPENAI_ORG_ID`, `OPENAI_ORGANIZATION`, `OPENAI_PROJECT_ID`) and a second Anthropic credential (`ANTHROPIC_AUTH_TOKEN`) are stated on each client. An OpenAI or Anthropic provider configured by the environment still uses the address variables, and OpenAI the organisation and project; no provider uses `ANTHROPIC_AUTH_TOKEN`.

`apps/api/src/llm/llm.service.credentials.spec.ts` checks this on the requests of the installed clients.

### OpenAI capability table (model families)

OpenAI and Azure OpenAI requests are shaped by one table, `OPENAI_MODEL_CAPABILITIES` in `apps/api/src/llm/model-capabilities.ts`, keyed by model family (first match wins on the lower-cased model name; `ft:` and `provider/` prefixes are stripped). Checked against OpenAI's documentation on 2026-12-13:

- Reasoning guide: https://developers.openai.com/api/docs/guides/reasoning
- Model pages: https://developers.openai.com/api/docs/models/gpt-5, `/gpt-5.1`, `/gpt-5.5`, `/gpt-6.3-astra`
- GPT-5.2 guide (temperature rule): https://developers.openai.com/api/docs/guides/latest-model/gpt-5.2

| Family (example) | Reasoning | Accepted efforts (lowest first) | Default sent when none configured | `temperature` |
|---|---|---|---|---|
| `gpt-5-chat*` | no | – | – | never |
| `gpt-5-pro` | yes | high | high | never |
| `gpt-5.x-pro` (`gpt-5.2-pro`) | yes | medium, high, xhigh | medium | never |
| `gpt-6.3*` (`gpt-6.3-astra`) | yes | low, medium, high, xhigh, max | medium | never |
| `gpt-6*` (6, 6.1, 6.2: Astra, Sol, Luna, Terra) | yes | low, medium, high, xhigh | medium | never |
| `gpt-5.2*` | yes | none, low, medium, high, xhigh | none | only with effort `none` |
| `gpt-5.3` to `gpt-5.9` (`gpt-5.5`) | yes | none, low, medium, high, xhigh | medium | never |
| `gpt-5.1*` | yes | none, low, medium, high | none | never |
| `gpt-5*` (`gpt-5`, `-mini`, `-nano`) | yes | minimal, low, medium, high | medium | never |
| `o<digit>*` (`o3`, `o4-mini`) | yes | low, medium, high | medium | never |
| `gpt-4*`, `gpt-3.5*`, `chatgpt-4o*` | no | – | – | always |
| any other `gpt-<digit>*` (newer than the table) | yes | low, medium, high | medium | never |
| anything else (custom deployment names) | unknown | only an effort an admin set explicitly | – | never |

Rules:

- **An explicit effort is always sent** to a reasoning model: the configured value, or the family default from the table. A value the model does not accept is mapped to the next higher accepted value, else the highest (`none` on `gpt-6.3` becomes `low`; `xhigh` on `gpt-5.1` becomes `high`). A non-OpenAI value (an Anthropic budget) is ignored and the default applies.
- **`temperature` is sent only where the row allows it.** The GPT-5.2 guide says temperature, top_p and logprobs are supported only on GPT-5.2 with effort `none`, and that GPT-5.1 and older GPT-5 models reject them. Where the documentation does not say a model accepts temperature, the row says `never`: leaving it out is always a valid request.
- **Structured output** is listed as supported on every documented GPT-5 and GPT-6 model page, with no effort restriction. `withStructuredOutput` on these models asks for a JSON schema (LangChain picks `jsonSchema` for any model not named `gpt-3*` / `gpt-4-*`): `text.format` with `strict: true` on the Responses API, `response_format: json_schema` on Chat Completions (Azure OpenAI with its [switch](#azure-openai) on asks with a forced function instead). So the Chat Completions limit on function calling with GPT-6 Astra and GPT-6.1 Sol does not apply to it.
- **Schemas given to `withStructuredOutput`** (any provider; the OpenAI client is the strict one, and refuses a nested `.optional()` without `.nullable()` before it sends the request): a field that may be empty is `.nullable()`, or `nullAsDefault` (`apps/api/src/common/schemas/null-as-default.ts`) when null or missing should read as a default. Never use `.optional()` or `.default()` alone. Never use one instance of an object that has such fields in two places of a schema: build a new one for each (as `pairSchema` in `cross-source/selection.ts` does). The client moves a repeated object into definitions, where a field that may be missing becomes `not: {}` and a reference to itself.
- **Why a custom client:** `@langchain/openai` 1.2.x sends `reasoning` only when its own name check (`o<digit>` or `gpt-5*`) matches the client's model. That check misses GPT-6 and Azure clients (named by their deployment at the v1 address, by no model name at a deployment address), so a configured effort was silently dropped. `createOpenAiChatModel` (`apps/api/src/llm/openai-chat-factory.ts`) passes `ExplicitReasoningCompletions` / `ExplicitReasoningResponses` subclasses into `ChatOpenAI`, which send the effort on both the Chat Completions (`reasoning_effort`) and Responses (`reasoning.effort`) paths. The Responses client of every model is `CheckedResponses` or a subclass of it ([below](#the-api-openai-is-called-through-1562)).
- **The temperature question (epic #108, F19).** Before DA2.9 the Data Agent built its structured-output model with no reasoning level, so `temperature: 0` was sent (LangChain copies `temperature` into every request). The GPT-5.2 guide says requests to GPT-5.1, GPT-5.2 at an effort other than `none`, or older GPT-5 models that include `temperature` raise an error, so on those models the Planner and SQL Builder calls were rejected and fell into fallbacks. A live check was not possible from the build environment (the API key available there had expired); the evidence is the vendor documentation and the LangChain source. DA2.9 no longer sends temperature to those models.

### OpenAI

- **LangChain class**: `ChatOpenAI` (`@langchain/openai`)
- **Authentication**: the provider's `apiKey`, sent as `Authorization: Bearer`
- **API**: the Responses API by default, with a switch back to Chat Completions ([below](#the-api-openai-is-called-through-1562))
- **Reasoning**: Built by `createOpenAiChatModel` from the capability table above: an explicit `reasoning: { effort }` on every request to a reasoning model, and `temperature` only where the model accepts it.
- **No Responses API reply is stored at the provider** (OpenAI and Azure OpenAI). The Responses API stores responses unless told otherwise, so every client sets `zdrEnabled` and each request there carries `store: false`, whatever sent the call there. Chat Completions requests carry no `store`; at OpenAI the project's API call logging setting (Data controls) then decides whether they are stored. `store: false` does not switch off the provider's own abuse monitoring logs, which [OpenAI documents](https://developers.openai.com/api/docs/guides/your-data) as kept for up to 30 days by default.
- **Default model**: `gpt-6.1-terra`

### The API OpenAI is called through (#1562)

Chat calls of the provider type `openai` go to the Responses API (`/v1/responses`): plain, structured, with function tools and with web search, streamed or not. This covers saved providers, the provider of the environment and the provider test. Embeddings are not chat calls and are not affected. Not verified against a real OpenAI account.

**These stay on Chat Completions**, also with the switch on:

| Calls | Why |
|---|---|
| The `no_reasoning` fallback of [tool-calling calls](#tool-calling-calls-848) | It exists for when function tools with an effort do not work; its request is as before |
| `gpt-4o-search-preview`, `gpt-4o-mini-search-preview`, `gpt-5-search-api`, dated names included | These models have no Responses API (`CHAT_COMPLETIONS_ONLY` in `openai-chat-factory.ts`) |
| The `openai` provider of the environment when `OPENAI_BASE_URL` names a host other than `openai.com` or `*.openai.com`, or cannot be read | A gateway need not have the Responses API. A saved provider always uses OpenAI's address |
| Azure OpenAI with [its own switch](#azure-openai) off (the default) | Calls go to the deployment address, as before #1563. This switch of OpenAI does not affect Azure OpenAI |
| Snowflake Cortex, Databricks, OpenAI-compatible servers | They are called as before and do not read the switch |

A gateway, and OpenAI or Azure OpenAI with its switch off, choose the API as before #1562 or #1563, so "off" is not Chat Completions for everything: web search, reasoning summaries, function tools with a reasoning effort and the model names the library itself sends to the Responses API (`*codex*`, `gpt-5.2-pro*`) still go there, where the address and API version allow it.

- **Function tools** are sent with `strict: false` on this path. Without it the Responses API rewrites a tool's schema to a strict one where it can; Chat Completions reads an absent value as false. Structured replies keep `strict: true`.
- **Failed and broken-off replies** (every Responses call, Azure OpenAI included, whatever the switch; `openai-responses-client.ts`):

| What happens | How the call ends |
|---|---|
| `response.failed`, an `error` event, or a non-streamed reply with `status: failed` | An error with the provider's message and `code`, and the status Chat Completions would have given: 429 for `rate_limit_exceeded` and `insufficient_quota`, 500 for `server_error`, `server_is_overloaded` or no code, else 400. So retries, refused keys and too long prompts are decided as before; `insufficient_quota` is not retried |
| The stream ends without a last event, and the caller did not stop it | A connection error, which is retried |
| The reply is cut at the output limit | A reply that `outputLimitReached` recognises, with no parsed value, streamed or not |
| A structured reply is refused | No parsed value, as on Chat Completions |

- **Usage** is counted as before: input, cached input, output and reasoning tokens.

**The switch** is the system setting `llm.openaiResponsesApi.enabled` ([SETTINGS.md](SETTINGS.md#llm-providers-llm-1562)), on by default: **Use the Responses API for OpenAI** in the section **OpenAI API** of Administration > LLM providers. Off, calls go through Chat Completions as before #1562. It is read from PostgreSQL each time a client is built (once for all phases of a run) and never kept in memory, so every server follows. A running answer or job keeps the clients it was built with; the next one uses the new value.

**Output limit.** The default stays 16,000 ([Output-token limit](#output-token-limit-da61)). The limit, and the way reasoning tokens count against it, are the same as on Chat Completions. OpenAI's advice to reserve 25,000 tokens is for first experiments. Raise `dataAgent.llm.maxOutputTokens` (or `semanticModel.llm.maxOutputTokens`) when answers are cut.

### Anthropic

- **LangChain class**: `ChatAnthropic` (`@langchain/anthropic`)
- **Authentication**: the provider's `apiKey`, sent as `x-api-key`
- **Default model**: `claude-sonnet-5-6`. A saved model is never changed for you; `claude-sonnet-4-5-20250929`, the former default, is retired at Anthropic.
- **One builder** (`apps/api/src/llm/anthropic-chat.ts`) for saved providers and the environment. What a request carries comes from the capability table in `anthropic-capabilities.ts` (#1569).

The table follows Anthropic's documentation as read on 2026-12-31 ([thinking](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration), [effort](https://platform.claude.com/docs/en/build-with-claude/effort), [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)). **Only part of it was tried against the real API** ([results](https://github.com/marinoscar/knecta/pull/1570)): `claude-haiku-4-5` and `claude-sonnet-5-6` with the full set of checks (plain and structured replies, tool loop, streaming, web search, provider test; all 24 structured schemas on Haiku 4.5 only), and `claude-sonnet-4-6`, `claude-sonnet-5` and `claude-opus-4-8` with plain replies, structured replies and a tool loop only. Not tried: Opus 4.5 to 4.7, Opus 5 and newer Opus, Sonnet 5.5, Haiku 5.5, Fable, Mythos, cached tokens and a run of the whole product.

| Models | `temperature` | With no reasoning level | Fixed budget | `effort` values | Forced tool | Structured replies |
|---|---|---|---|---|---|---|
| Fable and Mythos 5, 5.1, 5.2; Opus 5.5, 5.6; Sonnet 5.5, 5.6 | no | `adaptive` (cannot be off) | no | `low` to `max` | no | `output_config.format` |
| Mythos Preview | no | `adaptive` (cannot be off) | yes | `low` to `max` | no | `output_config.format` |
| Opus 5, Sonnet 5, Haiku 5.5 | no | `disabled` | no | `low` to `max` | yes | `output_config.format` |
| Opus 4.7, 4.8 | no | `disabled` | no | `low` to `max` | yes | `output_config.format` |
| Opus 4.6, Sonnet 4.6 | yes | `disabled` | yes | `low`, `medium`, `high`, `max` | yes | `output_config.format` |
| Opus 4.5 | yes | `disabled` | yes | `low`, `medium`, `high` | yes | `output_config.format` |
| Haiku 4.5 | yes | `disabled` | yes | none | yes | `output_config.format` |
| Sonnet 4.5 and older | yes | `disabled` | yes | none | yes | forced tool call |
| Any other name (unknown) | no | no `thinking` field | no | none | no | `output_config.format` |

A snapshot date, a version suffix or a host's prefix is ignored when the name is looked up. Forced tool calls are not used where the model has `output_config.format`.

**Temperature** is sent only where the table says yes and thinking is off (default `0`).

**Reasoning level** (never fails a call; a level the model does not take becomes the nearest one it takes):

| Level | Sent |
|---|---|
| `adaptive` | `thinking: {type: "adaptive"}`; on a model with fixed budgets only (Opus 4.5, Haiku 4.5, Sonnet 4.5 and older), a budget of 4,096 |
| a number of 1024 or more | a fixed budget where the model has one; else `adaptive` with an `effort`: under 4,096 `low`, under 16,000 `medium`, else `high` |
| an effort word | only on a model that thinks by default: `adaptive` with that effort |

The mapping from a token budget to an effort is Knecta's own: Anthropic states no equivalent.

- **Quick steps.** On a model whose thinking cannot be switched off, `router`, `repair`, `explainer`, `chart`, `verifier` and `research_reflect` ask for effort `low` when the step has none of its own.
- **Structured replies** are read from the reply's text blocks. A refused reply (`stop_reason` `refusal` or `schema_enforcement_failed`) or a cut one is never used. Structured steps keep their reasoning level, except on models without `output_config.format`, where the forced tool call takes no thinking.
- **`max_tokens`** when no output-token limit is set: 16,000 for a model that accepts no temperature (the client's own default for a model it does not know is 2,048, which thinking can use up), and 8,192 where `adaptive` became a budget of 4,096. With a fixed budget, `max_tokens` is always above it.
- **Retired or unknown model.** Anthropic's "not found" for a model is replaced with: `Anthropic does not offer the model "<model>": it is retired or its name is not known. An administrator can choose another model under Administration, LLM providers.` The provider test shows it, and so does a failed Data Agent answer: a plan or a query that could not be written, or research that cannot start.
- **Data retention.** Anthropic requires 30-day data retention for Opus 5.6 for most organizations ([migration guide](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide#data-retention)). Prompts can hold warehouse values, so decide this before choosing it. Knecta does not check it.

### Azure OpenAI

- **LangChain class**: `ChatOpenAI` with custom `configuration`
- **Authentication**: the provider's `apiKey`, sent as the `api-key` header (`defaultHeaders`) and as `Authorization: Bearer`
- **API**: by default, Chat Completions of the deployment (**Off**, below). With the switch on (#1563), every chat call, of a saved provider and of the environment, goes to the Responses API at the v1 address, `<endpoint>/openai/v1/responses` (`createAzureModel` in `llm.service.ts`, `azure-v1.ts`). The deployment (the provider's or that of a registered model, above) is in the body as `model`, there is no `api-version`, and each request carries `store: false`. The saved API version is not used.
- **Accepted endpoints** at the v1 address: a resource address such as `https://<resource>.openai.azure.com` or `https://<resource>.services.ai.azure.com`, with or without a trailing slash, also when it ends in `/openai/v1`, or in `/openai` on a `*.azure.com`, `*.azure.us` or `*.azure.cn` host. On another host a final `/openai` is taken as part of the address.
- **Structured replies** at the v1 address are a function the model is forced to call, with `strict: false`, as the Chat Completions clients of Azure OpenAI asked before. Microsoft documents length and range keywords, which Knecta's schemas have, as not supported in a strict JSON schema there, and not every model takes one. Function tools are sent with `strict: false` too.
- **Without reasoning.** The fallback of [tool-calling calls](#tool-calling-calls-848) stays on the v1 address, with effort `none`.
- **The switch** is the system setting `llm.azureOpenaiResponsesApi.enabled` ([SETTINGS.md](SETTINGS.md#llm-providers-llm-1562)), off by default: **Use the Responses API for Azure OpenAI** in Administration > LLM providers. It is apart from that of OpenAI, and is read like it: from PostgreSQL each time a client is built (once for all phases of a run), never kept in memory, so every server follows.
- **Off** (the default), calls are as before #1563, also in an upgraded deployment: Chat Completions at `${endpoint}/openai/deployments/${deployment}` with the saved API version (`api-version`, default `2024-02-01`); the endpoint is used as saved. Web search still goes to the v1 address ([DATA_AGENT.md](DATA_AGENT.md#web-search)), and function tools with a reasoning effort use the Responses API where the API version has it ([below](#tool-calling-calls-848)).
- **Why off by default:** [Microsoft's list](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/how-to/responses) of models for the Responses API leaves out `gpt-35-turbo`, `gpt-4` and `gpt-4-turbo`; the v1 address is not documented for government clouds, private gateways or private endpoints; and it has not been tested on a real Azure deployment.
- **Switching it on:** an administrator switches it on, then runs the [provider test](#post-apillmprovidersidtest), which says when nothing answers at the v1 address. The switch holds for all Azure OpenAI providers, so leave it off while a deployment of a model without the Responses API is used.
- **Reasoning**: Same as OpenAI. Capabilities are looked up by the provider's `model` field, else the deployment name; set `model` when the deployment name does not name the model, or the unknown-model rule applies (no effort unless set explicitly, no temperature).
- **Default model**: Uses deployment name (no separate default)
- **Type alias**: The legacy env var path uses the type string `'azure'`; `TYPE_ALIASES['azure'] = 'azure_openai'` maps it to the canonical type.

### Snowflake Cortex

- **LangChain class**: `ChatOpenAI` with custom `configuration.baseURL`
- **Authentication**: the provider's `pat` (Personal Access Token), sent as `Authorization: Bearer`
- **Endpoint**: `https://{account}.snowflakecomputing.com/api/v2/cortex/v1`
- **Protocol**: OpenAI-compatible REST API; no custom headers required beyond Bearer auth
- **No env var fallback**: Requires a DB record
- **Default model**: `claude-3-7-sonnet`
- **Available models** (examples): `claude-3-7-sonnet`, `mistral-large`, `llama3.1-70b`

### Databricks

- **LangChain class**: `ChatOpenAI` with custom `configuration.baseURL`
- **Authentication**: the provider's `token` (Personal Access Token), sent as `Authorization: Bearer`
- **Endpoint**: `https://{host}/serving-endpoints`
- **Model name**: The `endpoint` config field is used as the `modelName` parameter (Databricks Foundation Model APIs use the serving endpoint name as the model identifier)
- **Protocol**: OpenAI-compatible Foundation Model APIs
- **No env var fallback**: Requires a DB record
- **No default model**: Endpoint name is required and serves as the model identifier
- **Model override**: an agent-level or per-phase `model` names another serving endpoint. No effort control is sent; `reasoningLevel` is ignored.

### OpenAI-compatible server

A model server in the administrator's own network (#1389), `apps/api/src/llm/own-server/`. Guide: [Models in your own network](../guides/PRIVATE-MODELS.md).

- **Client**: `OwnServerChatModel`, a `ChatOpenAI` that uses Chat Completions only, never the Responses API. The library decides several things by the name of a model (the API, the role `developer`, the output limit, structured replies); here each follows the provider's settings.
- **Structured replies** (`structuredOutput`): `json_schema` sends `response_format` with the schema, `tool` a forced function call, `json_object` only asks for JSON, so the schema is added to the prompt.
- **Effort**: `reasoning_effort` is sent only with `sendsReasoningEffort`; otherwise traces record none.
- **Output limit**: in the field `maxTokensField`.
- **Model**: the config names none. The provider's default model is used, else its first enabled one.
- **Tokens** of a text are estimated as characters ÷ 4: the library would download a word list from a public address.

**What is contacted** (`request.ts`): the host of `baseUrl` and nothing else. The requests do not use the global `fetch`; no environment variable (`OPENAI_BASE_URL`, `HTTPS_PROXY` and the like) changes them, and only `accept` and `content-type` of the library's own headers are passed on. A redirect is an error.

**Address safety** (`address.ts`). Private addresses are allowed: they are the purpose. Link-local ones are refused (`169.254.0.0/16`, `fe80::/10`, the IPv6 forms that carry such an IPv4 address, and `fd00:ec2::254`, a cloud credentials address). The check runs when the config is saved, in the name lookup of each connection and once more on the address about to be connected to, for chat calls and tests alike. So a name that resolves to another address the second time is refused too.

**Errors** (`errors.ts`): the HTTP status and a sentence of our own. The body of a failed answer never reaches a message, a log or a trace, since it can quote the key or the prompt. Rate limits, server errors and lost connections are tried again; a refused key, address or certificate is not.

**Certificates** are always checked. `NODE_EXTRA_CA_CERTS` adds a private authority.

**Context window and prices**: no table knows the model, so state them on it (see [Stated context window and prices](#stated-context-window-and-prices)).

### Tool-calling calls (#848)

Newer OpenAI models refuse function tools together with a reasoning effort in Chat Completions (HTTP 400). `LlmService.getToolCallingModel(provider, config, phase, client)` builds the clients for a phase that binds function tools and returns `{ model, withoutReasoning }`. It has three callers today: the scope stage of Deep research (`research_scope`), the investigation loop of a sub-question (`research_investigate`, with `dataAgent.research.investigation.mode` `tools`) and the tool-calling check of the provider test. Structured output is not a function tool on these models, so structured calls keep the clients of `getPhaseModels`.

| Provider | `model` | `withoutReasoning` |
|---|---|---|
| OpenAI, an effort is sent | Responses API (`/v1/responses`) with `tools` and `reasoning.effort` | Chat Completions with `reasoning_effort: none` |
| OpenAI, no effort (such as `gpt-4o`) | Responses API; Chat Completions with [the switch](#the-api-openai-is-called-through-1562) off | none |
| Azure OpenAI with [its switch](#azure-openai) on, an effort is sent | Responses API at `<endpoint>/openai/v1/responses`, the deployment as `model` | The same with `reasoning.effort: none` |
| Azure OpenAI with its switch on, no effort | Responses API at the v1 address | none |
| Azure OpenAI, switch off (default), an effort is sent, API version `2025-03-01-preview` or later | Responses API at `${endpoint}/openai/responses?api-version=...`, the deployment as `model` | Chat Completions of the deployment with `reasoning_effort: none` |
| Azure OpenAI, switch off (default), an earlier API version (the default `2024-02-01` too) | Chat Completions with the effort | Chat Completions of the deployment with `reasoning_effort: none` |
| Anthropic, Snowflake Cortex, Databricks | as `getPhaseModels` | none |
| OpenAI-compatible server | Chat Completions, with the effort only when `sendsReasoningEffort` is on | Then: the same without the effort |

- The caller tries `withoutReasoning` once, when the first call fails with an error `isToolCallShapeError` (`apps/api/src/llm/tool-calling-errors.ts`) recognises. `none` is sent whatever the capability table says: leaving the effort out means the model's own default effort.
- With the switch on, OpenAI's function tools are sent `strict: false`.
- **Encrypted reasoning.** No Responses API reply is stored ([OpenAI](#openai)), so on that API these calls with an effort also send `include: ['reasoning.encrypted_content']`. The next turn sends back the encrypted reasoning, the function calls and their results, without item ids, so it also works for an organisation without storage. Use `invoke`: a streamed reply does not carry the encrypted reasoning.
- With the Azure OpenAI switch off, a deployment gets reasoning in the tool loop only after its provider's API version is raised in Administration.

### Reasoning summaries and the call time limit (DA5.1)

The Data Agent passes a third argument to `getChatModel` / `getPhaseModels`, `ChatClientOptions { maxRetries?, timeoutMs?, maxOutputTokens?, reasoningSummary? }`. Without it the clients are built exactly as before.

- **`maxRetries: 0`.** The Data Agent's tracer retries instead of the client, with the same total attempts (`1 + LLM_MAX_RETRIES`) and the same rule of what is retried (429, 5xx, network and time-outs), so each retry can be announced (`llm_retry`).
- **`timeoutMs`** (`dataAgent.llm.callTimeoutSeconds`, or `callMaxSeconds` when that is 0): OpenAI `timeout`, Anthropic `clientOptions.timeout`, Azure OpenAI `timeout`, Snowflake Cortex and Databricks `timeout`. The tracer also aborts a call that sends nothing for that long, takes longer than `callMaxSeconds` in all, or sends only blank text ([DATA_AGENT.md](DATA_AGENT.md) section 11, "Model call time limit").
- **`reasoningSummary`** (`dataAgent.activity.reasoningSummary.enabled`, default off):

| Provider | Request | Notes |
|---|---|---|
| OpenAI | `reasoning: { effort, summary: 'auto' }` (Responses API), only when an effort is sent | Summaries stream as reasoning content; the organisation may need to be verified to receive them |
| Anthropic | `thinking.display: 'summarized'`, whenever the request has `adaptive` or a fixed budget ([which models](#anthropic)), structured steps included | Summarized thinking is billed as the full thinking tokens, as without it |
| Azure OpenAI | not requested | Also on the Responses API, with the switch on or off |
| Snowflake Cortex, Databricks, OpenAI-compatible server | not requested | No reasoning summary parameter |

The summary is shown as `llm_thinking` activity (throttled, latest 280 characters) and stored on the trace row (`llm_traces.reasoning_summary`). It is never logged or audited and never in a share. Its cost and latency effect has not been measured, which is why the switch defaults to off.

### Output-token limit (DA6.1)

`ChatClientOptions.maxOutputTokens` is the most output tokens of one call, reasoning tokens included. The Data Agent and the schema-only benchmark arm pass `dataAgent.llm.maxOutputTokens`; semantic model generation, suggestions, drafts and domain suggestions pass `semanticModel.llm.maxOutputTokens` (both 16,000 by default). The provider test sends 2,000. `0` or absent sends none, as do embeddings.

| Provider | Field sent |
|---|---|
| OpenAI | `max_completion_tokens` (Chat Completions), `max_output_tokens` (Responses API) |
| Azure OpenAI | With its [switch](#azure-openai) off (default), Chat Completions calls send `max_completion_tokens`, or `max_tokens` for a model not known to reason on an API version before `2024-09-01`, which does not know the new name. Responses API calls, all with the switch on: `max_output_tokens` |
| Anthropic | `max_tokens`. With a fixed thinking budget: at least the budget plus 4,000. Without a limit the client sends its own default, which is lower for several models. Without a setting, some models get a stated default ([Anthropic](#anthropic)). A call without a time limit of its own states the client's default of 10 minutes, because the client refuses a large non-streamed `max_tokens` otherwise |
| Snowflake Cortex | `max_completion_tokens` (its Chat Completions API refuses `max_tokens`) |
| Databricks | `max_tokens` |
| OpenAI-compatible server | `maxTokensField`: `max_tokens` (default) or `max_completion_tokens` |

- **Model maximums.** A provider refuses a request above the model's own maximum, so the limit is lowered to it for the models listed in `apps/api/src/llm/output-limit.ts` (for example 4,096 for `gpt-4-turbo`, 16,384 for `gpt-4o`, 8,192 for `claude-3-5-*`). A model that is not listed gets the setting: lower the setting when a provider refuses it. The table is not read for an OpenAI-compatible server, where a name says nothing.
- **Stated window** (#1455). When an administrator stated the context window of a model, the limit is at most a quarter of it: 4,096 for 16,384 tokens, the default of 16,000 from 64,000 tokens on. Many servers refuse a prompt that is over the window together with the limit. A window under 1,024 tokens still gives 256. A window from the built-in table lowers nothing, and a limit of `0` stays none.
- **Each step by its own model.** `LlmService.getChatModel` lowers the limit where the client is built (`outputTokenLimit`), by the model that client calls. An arm of a benchmark on a registered model uses the windows kept at its start. The provider test keeps its 2,000.
- **A cut reply** is recognised by `outputLimitReached(message)`: `finish_reason: "length"`, `stop_reason: "max_tokens"` or `incomplete_details.reason: "max_output_tokens"`. `CheckedResponses` passes on the last event of a cut streamed Responses reply, which the library drops together with the token usage, and does not let the client parse a cut non-streamed one, which would fail before the reason is seen.

### Type Aliases

The `TYPE_ALIASES` map provides backward compatibility for existing data that references legacy type strings:

```typescript
const TYPE_ALIASES: Record<string, ProviderType> = {
  azure: 'azure_openai',
};
```

An older `data_chats.llm_provider = 'azure'` is resolved to `'azure_openai'` before DB lookup and model construction.

---

## Prices and cost

`apps/api/src/llm/pricing.ts` turns the token counts in `llm_traces` into US dollars for benchmarks: cost per answer, spend estimates and budgets (`docs/specs/BENCHMARKS.md` §8.3). It is a pure module with no database access. Embedding calls are not counted.

### Price table

`PRICE_TABLE` holds one entry per provider type and model pattern: USD per million input tokens, cached input tokens and output tokens, an optional effective date, the date the price was checked, and the source page. Built-in prices are the providers' public standard-tier list prices, checked on 2026-12-21:

| Provider type | Source | Models listed |
|---|---|---|
| `anthropic` | https://platform.claude.com/docs/en/about-claude/pricing ("Cache hits and refreshes" is the cached price) | Claude Fable and Mythos 5 / 5.1 / 5.2, Opus 5.5 / 5 / 4.8 / 4.7 / 4.6 / 4.5 / 4.1 / 4, Sonnet 5.5 / 5 / 4.6 / 4.5 / 4, Haiku 5.5 / 4.5 (dated snapshots such as `claude-sonnet-4-5-20250929` through `*` patterns) |
| `openai` | https://developers.openai.com/api/docs/pricing (Standard tier) | GPT-6.x (Astra, Sol, Terra, Luna), GPT-5.6 (Sol, Terra, Luna), GPT-5.5 / 5.4 (and `-pro`, `-mini`, `-nano`), GPT-5.3 Codex, GPT-5.2 (and `-pro`), GPT-5.1, GPT-4.1 (and `-mini`), GPT-4o (and `-mini`) |
| `azure_openai`, `snowflake_cortex`, `databricks`, `openai_compatible` | none | Not listed: deployment and endpoint names are the customer's own, and prices depend on region, deployment type or credit contract. Add them with `benchmarks.prices`. |

Long-context tiers are part of the table: Claude Haiku 5.5 charges its higher rates for every token of a request whose prompt is over 100,000 tokens, and OpenAI's newer models (GPT-6.x, GPT-5.6, GPT-5.5, GPT-5.4) over 272,000 input tokens.

Models the table does not list (for example `gpt-5`, `gpt-5-mini`, `o3`, or Claude 3.x) have no price: the public pages checked did not list them, and the table never guesses. Add them as overrides if needed.

### Matching rules

- **Provider**: the trace's provider type, lower-cased; the legacy `azure` alias resolves to `azure_openai`.
- **Model pattern**: case-insensitive on the trimmed model name. A pattern without `*` matches that name exactly; `*` matches any run of characters. When several patterns match, an exact pattern wins over a wildcard, and among wildcards the one with the most literal characters wins. `gpt-5.4` therefore never prices `gpt-5.4-nano`.
- **Effective date**: among the entries of the winning pattern, the latest `effectiveDate` on or before the call's start time applies. An entry without a date applies to any time and gives way to a dated entry once that one takes effect. Built-in entries have no `effectiveDate` because the price pages do not say when each price started.
- **Unknown**: no matching entry means `known: false` and `usd: 0` from the functions below. What is stored or shown goes through `usdOrUnknown`: null when no call had a price, never 0; a lower bound when only some had one.

### Functions

| Function | Returns |
|---|---|
| `priceOf(provider, model, at?, overrides?)` | The entry in effect at `at` (default now) with `origin: 'table' \| 'override'`, or `null` |
| `costOfCall({ provider, model, promptTokens, completionTokens, cachedTokens?, at? }, overrides?)` | `{ usd, known }` |
| `costOfAnswer(traces, overrides?)` | `{ usd, known, calls, unpricedCalls, unpricedModels }` for the `llm_traces` rows of one message (`provider`, `model`, `promptTokens`, `completionTokens`, `startedAt`); `known` is false when any call had no price, and `usd` is then a lower bound ("at least") |

Cost of one call: `promptTokens` is the whole prompt, cached part included (as OpenAI's `prompt_tokens` and LangChain's `input_tokens` report it). `cachedTokens` of them (capped at `promptTokens`) are billed at the cached-input price, or at the input price when the entry has none; the rest at the input price; `completionTokens` (reasoning tokens included) at the output price. `llm_traces` has no cached-token column today, so `costOfAnswer` bills every prompt token at the input price unless the rows carry `cachedTokens`. Cache writes, batch discounts, fast mode and data-residency multipliers are not modelled.

### Overrides (`benchmarks.prices`)

The system setting `benchmarks.prices` is an array of overrides; `priceOverrideSchema` (and `priceOverridesSchema` for the array) in `pricing.ts` validates each entry:

```json
[
  { "provider": "azure_openai", "model": "prod-gpt-4o", "inputPerMTok": 2.5, "cachedInputPerMTok": 1.25, "outputPerMTok": 10 },
  { "provider": "databricks", "model": "databricks-claude-*", "inputPerMTok": 3, "outputPerMTok": 15, "effectiveDate": "2026-12-01" },
  { "provider": "openai", "model": "gpt-4o", "inputPerMTok": 2, "outputPerMTok": 8 }
]
```

| Field | Rule |
|---|---|
| `provider` | One of `openai`, `anthropic`, `azure_openai`, `snowflake_cortex`, `databricks`, `openai_compatible` |
| `model` | Exact name or `*` pattern, as in the table (1-200 characters) |
| `inputPerMTok`, `outputPerMTok` | USD per million tokens, `>= 0` |
| `cachedInputPerMTok` | Optional; absent bills cached tokens at the input price |
| `effectiveDate` | Optional `YYYY-MM-DD` (UTC) |

Any override that matches the provider and model wins over the built-in table and, in benchmarks, over a price stated on a registered model, so they set negotiated prices and add models the table does not list (Azure deployments, Snowflake Cortex models, Databricks endpoints). Overrides are flat: they have no long-context tier.

### Stated context window and prices

An administrator can state `contextWindow` and `prices` on a registered model (`registered-model-facts.ts`). Without them nothing changes. They count for every call by that provider's type and model name, whether or not the model is on, and wherever its name comes from.

| Value | Read by | Order |
|---|---|---|
| `contextWindow` | Semantic model generation, suggestions, drafts, domain suggestions, `context/measure` | stated, built-in table |
| `contextWindow` | The [output limit](#output-token-limit-da61) of every chat call: at most a quarter of it | stated only |
| `prices` | Deep research `budgetUsd`, diagnostics | stated, `benchmarks.prices`, built-in table |
| `prices` | Benchmarks: estimate, trials, generated semantics; and the two above for an answer that names no registered model | `benchmarks.prices`, stated, built-in table |

- `LlmService.modelFacts(provider)` gives what is stated on the models of one provider. It is read once and kept as long as the provider itself: 60 seconds, or until a provider or model changes on this server. Diagnostics use the provider of the model that answered (`modelFactsOfAnswer`), once per download; a deleted model states nothing.
- A benchmark keeps the stated prices of its arms' providers at its start (`settings_snapshot.benchmarks.modelPrices`, absent without any). An arm on a registered model keeps those of its own provider with the model, so one name can have one price on each of two providers.
- In benchmarks `benchmarks.prices` comes first because an administrator writes it for benchmarks; in the other uses the price stated on the model is the closer one. A stated price of 0 is a known price.
- The price of a model a step names is the one stated on the registered model of that name, not that of the model the step belongs to. Without one its calls have no price.
- An Azure OpenAI deployment goes by the name of its calls (`model` of the config, or `lookupModel` of a step). When two deployments share a name and differ in a value, that value is not used.

---

## Agent Configuration (agentConfigs)

Per-agent, per-provider tuning is stored in `system_settings.value.agentConfigs` (JSONB). This is Layer 2 of the two-layer architecture.

### Schema

```typescript
/** GET /api/llm/providers?scope=all */
interface AdminLlmProvider extends LLMProviderDetail {
  models: AdminLlmModel[]; // id, model, name, description, enabled, isDefault, steps, needsTest, lastTest*, ...
}

interface AgentProviderConfig {
  temperature?: number;      // 0.0–2.0
  model?: string;            // overrides provider's defaultModel
  reasoningLevel?: string;   // provider-specific (see Provider Integration)
  phases?: Partial<Record<   // per-phase overrides
    // dataAgent phases; semanticModel has: describe, relationships, metrics,
    // verifier, repair, domains, suggest, queryDraft
    'router' | 'planner' | 'sql' | 'repair' | 'verifier' | 'explainer' | 'chart' | 'research_scope' | 'research_reflect' | 'research_investigate',
    { model?: string; reasoningLevel?: string; temperature?: number }
  >>;
}

interface AgentConfigs {
  dataAgent?:     Record<string, AgentProviderConfig | undefined>;
  semanticModel?: Record<string, AgentProviderConfig | undefined>;
}
```

### Example System Settings Value

```json
{
  "ui": { "allowUserThemeOverride": true },
  "features": {},
  "agentConfigs": {
    "dataAgent": {
      "openai": {
        "temperature": 0.2,
        "model": "gpt-4o-mini",
        "reasoningLevel": "medium"
      },
      "anthropic": {
        "temperature": 0.0,
        "reasoningLevel": "adaptive"
      }
    },
    "semanticModel": {
      "openai": {
        "temperature": 0.0,
        "model": "gpt-4o"
      }
    }
  }
}
```

### How Agents Use agentConfigs

Agents retrieve the system settings and build an `LlmModelConfig` from the relevant `agentConfigs` entry before calling `LlmService.getChatModel()`:

```typescript
const agentConfig = systemSettings.agentConfigs?.dataAgent?.[provider] ?? {};

const model = await llmService.getChatModel(provider, {
  temperature: agentConfig.temperature,
  model:       agentConfig.model,
  reasoningLevel: agentConfig.reasoningLevel,
});
```

The Data Agent reads its entry this way only when no registered model answers; with one, see "What a Data Agent answer runs on". `provider` in this lookup is then the one the run uses: when an older chat names none, it is the default provider's type (`resolveDataAgentProviderConfig` in `apps/api/src/data-agent/agent/provider-config.ts`, #1093).

### Per-phase model and effort (Data Agent)

`LlmService.getPhaseModels(provider, config)` returns one model per phase plus a `default` (provider-level) model, and what each sends (`info`: model, effort, temperature) for traces. `getChatModelForPhase(provider, config, phase)` returns a single phase model. Phases that resolve to the same settings share one instance.

Resolution per phase, without a registered model: the phase's own entry, then the provider-level `model` / `temperature` / `reasoningLevel`, then the code defaults in `PHASE_EFFORT_DEFAULTS` (`apps/api/src/llm/phase-defaults.ts`):

| Phase | Default effort when the phase has no `reasoningLevel` |
|---|---|
| `router`, `repair`, `explainer`, `chart` | the provider's lowest supported effort (OpenAI: the model's lowest accepted value; Anthropic: thinking off where the model allows it, else `low`, see [Anthropic](#anthropic); others: none) |
| `planner`, `sql`, `research_scope`, `research_investigate` | the provider-level `reasoningLevel`, else `medium` on OpenAI |
| `verifier`, `research_reflect` | `low` (mapped to the nearest accepted value; Anthropic: as `router`) |

On a model the capability table does not know, an effort that came from these defaults is not sent; an explicit admin value is.

The benchmark comparison the issue asks for (DA2.1 harness) was not run in the build environment; if a lower default reduces accuracy in any category, that default is raised here.

### Deep Merge Behavior on PATCH

The settings `PATCH` endpoint deep-merges `agentConfigs` by agent key and provider key (`system-settings.service.ts`). The web saves one agent's configs at a time (`saveAgentConfig` in `apps/web/src/pages/admin/SystemSettingsFrame.tsx`):

```typescript
await updateSettings({
  agentConfigs: { ...settings?.agentConfigs, [agentKey]: configs },
});
```

### Supported agentKey Values

| agentKey | Used By |
|---|---|
| `dataAgent` | Data Agent chat pipeline and Deep research (`phases` sets model and effort per phase) |
| `semanticModel` | Semantic model generation, AI suggestions and drafts (`phases` per step) |

---

## Frontend Components

### LlmProvidersPage and LlmProviderSettings

**Files**: `apps/web/src/pages/admin/LlmProvidersPage.tsx`, `apps/web/src/components/admin/LlmProviderSettings.tsx`, `LlmProviderCard.tsx`

`/admin/settings/llm-providers` shows one card per provider, disabled ones too (`GET /api/llm/providers?scope=all`), and in each card the models of the provider (#1391). **Add provider** is the primary action of the page.

Below the cards, the section **OpenAI API** (`OpenAiApiSetting.tsx`) holds two switches: **Use the Responses API for OpenAI** ([above](#the-api-openai-is-called-through-1562)) and **Use the Responses API for Azure OpenAI** ([above](#azure-openai)). Each shows when a provider of its type is saved, both when none is saved at all, to a person with `system_settings:read`; without `system_settings:write` they are read-only. A switch saves at once, one save after the other, and a failed save is shown under that switch.

- **Provider:** name, type, address (own server), last test with its details, switch, test, edit, delete, **Add model**.
- **Models:** a table from `md`, cards below it: name and description, "Who can use it" (**Everyone** for the default model and for one shared with everyone, **Some people** for `sharedWith` `some`, **Admins only** for `administrators`), switch, default (star), who can use it, edit, delete.
- **Who can use it:** the chip and the row action open the Share dialog (`components/access/ShareDialog.tsx`, type `ai_model`, [access control](ACCESS-CONTROL.md#15-web-app-and-cli)) under "Who can use <model>?". After a change the chip follows without reading the providers again (`showSharedWith`).
- **Default:** the star of another model asks first, names both models and says who can still use the previous default (from its `sharedWith`), then calls `PUT /api/llm/default-model`. The switch and the delete of the default model are off.
- **"Test again"** stands in a row whose model has `needsTest`: a change of the model's steps or of its provider makes the last test old. A model that was never tested shows **Test**.
- A refused change is explained in the card it belongs to (`llmErrors.ts`):

#### Codes on the page

| Code | What the page says |
|---|---|
| `PROVIDER_NAME_TAKEN` | Another provider has the name; choose another |
| `MODEL_EXISTS` | The model is already in the list of the provider |
| `MODEL_NOT_TESTED` | The model must pass its test first |
| `MODEL_IS_DEFAULT` | Choose another default model first (also for its provider) |
| `MODEL_USED_BY_STEPS` | Which models use it in their step settings |
| `STEP_MODEL_UNKNOWN` | A step uses a model that is not in the list |
| `RATE_LIMITED` | Too many model tests; in how many seconds to try again |
| `BAD_REQUEST` with `details.fields` | The sentence of each refused field, without its path |

### LlmModelDialog

**Files**: `apps/web/src/components/admin/LlmModelDialog.tsx`, `LlmModelStepSettings.tsx`, `LlmModelFacts.tsx`

Adds or edits a model: the exact name at the provider (**Deployment name** for Azure OpenAI, **Serving endpoint** for Databricks; it cannot change later), display name, short description, **Step settings (optional)** and **Advanced settings (optional)**, both closed at first.

- **Add model** is active only after a test (`POST /api/llm/providers/:id/models/test`) in which connection, structured output and tool calling all passed. A change of the name at the provider or of a step clears the result. A failed check says what to do. The `testToken` of the test goes with the new model.
- **Edit:** the display name and description save without a test. Changed steps need a passed test first; its `testToken` goes with the change, so the model is not tested twice.
- **Step settings:** per phase of the Data Agent the model (**Same model** or another registered model of the provider) and, behind a switch, effort and temperature. A model name stored before models were registered stays selectable while it is stored. A stored `lookupModel` (Azure OpenAI) has no field: it is sent back as it is, and dropped when the model of that step changes. Effort is offered for an OpenAI-compatible server only when the provider says that the server accepts one.
- **Advanced settings:** the context window in tokens and the prices in USD per million tokens (input and output together, cached input optional). Nothing else can know them for a model on a server of one's own. They save without a test.
- **Another way of structured output:** when a test brings `structuredOutputProposal`, **Use ... and test again** saves that way for the provider and repeats the test, in the dialog and in the card. The page says that this concerns the whole provider: its other models need a new test.

![The context window and prices of a model on an own server](../ux/screenshots/web-admin-llm-model-advanced-desktop-dark.png)

![A test that proposes another way of structured output](../ux/screenshots/web-admin-llm-model-proposal-desktop-dark.png)

### LlmProviderDialog

**File**: `apps/web/src/components/admin/LlmProviderDialog.tsx`

Adds or edits a provider. Several providers of one type are told apart by their names. The type cannot change afterwards. **Test** calls `POST /api/llm/providers/test` and stores nothing; it is not needed to save.

The fields per type are in `llmProviderTypes.ts`:

| Type | Fields |
|---|---|
| `openai`, `anthropic` | API key; model for semantic models (optional) |
| `azure_openai` | API key, endpoint URL, deployment name; API version and the model behind the deployment (optional) |
| `snowflake_cortex` | Account identifier, personal access token; model for semantic models (optional) |
| `databricks` | Workspace host, personal access token, serving endpoint |
| `openai_compatible` | Server address; API key (optional); **Advanced settings**, closed at first: structured output, output limit field, whether the server accepts a reasoning effort, up to 10 headers |

The model, deployment or endpoint of a provider is the one that generates semantic models. A new provider also starts with it in its list of models.

**Stored secrets** are never shown. On an edit an empty secret field keeps the stored one: the request carries `********` for it, in the test (with `providerId`) and in the `PATCH`. **Remove the stored key** sends `apiKey: null`, and an own server without headers sends `headers: {}`. With another address (a slash at the end does not count) the stored secrets are never sent: a required key and the header values must be entered again, and an optional key left empty is removed.

**Test of an own server:** a new one has no model yet, so only its address is checked. On an edit the test uses the first model that is on, else the first one. When another way of structured output works, **Use ...** puts it into the form.

### AgentConfigSettings

**File**: `apps/web/src/components/admin/AgentConfigSettings.tsx`

Per-agent tuning panel of the Agent configuration page. Accepts an `agentKey` prop (`'dataAgent'` or `'semanticModel'`).

- Fetches enabled providers from `GET /api/llm/providers` on mount.
- Renders one `Paper` card per type of the enabled providers (the settings are stored per type, so two providers of one type share them) showing:
  - Model override text field, only for `semanticModel` (placeholder shows the provider's own model). The Data Agent part says that its models are chosen under LLM providers, and that a step setting of a model wins over the effort and temperature here (#1391)
  - Temperature `Slider` (0–2, step 0.1)
  - Reasoning Level `Select` (options vary by provider type):
    - OpenAI / Azure OpenAI: None, Low, Medium, High
    - Anthropic: None, Adaptive, Custom Budget (token budget `TextField` appears when Custom is selected)
    - Snowflake Cortex / Databricks: no reasoning control shown
- "Save Changes" button is disabled until local state differs from the persisted settings.
- On save, only configs for currently enabled providers are included (orphaned configs for deleted providers are silently dropped).
- Card headings come from `providerTypeLabel` (`llmProviderTypes.ts`).

### Admin Pages

| Route | Page | Content |
|---|---|---|
| `/admin/settings/llm-providers` | `LlmProvidersPage` | `LlmProviderSettings`; needs `llm_providers:read` and the Admin role |
| `/admin/settings/agents` | `AgentConfigPage` | `AgentConfigSettings` for `dataAgent` and `semanticModel`, and the live activity, competing-measures, datasets-only and period-coverage forms (the diagnostics settings are at Administration → Answers → Settings); needs `system_settings:read` |

Both are cards in `apps/web/src/config/adminSections.ts`; saving settings needs `system_settings:write`.

![The LLM providers page: one card per provider with its models, who can use them, switches, the default model and actions](../ux/screenshots/web-admin-llm-providers-desktop-dark.png)

![Adding a model after a passed test](../ux/screenshots/web-admin-llm-model-add-desktop-dark.png)

![The Share dialog of a model: people and groups who can use it, and everyone else](../ux/screenshots/web-admin-llm-model-access-desktop-dark.png)

![Adding a server of one's own as a provider](../ux/screenshots/web-admin-llm-provider-add-desktop-dark.png)

### Choosing a Model for a Question

**Files**: `apps/web/src/components/ask/AnswerOptions.tsx`, `models.ts`, `apps/web/src/hooks/useLlmModels.ts` (#1394)

The question box on home and in a chat lists the models of `GET /api/llm/models`, in the order of the answer and under one heading per provider: in its plus menu, and behind the name of the model in use. Look and keyboard: `docs/UX-DESIGN-SYSTEM.md`, "Ask composer".

- **Two or more models:** the list and the name. **One:** neither, and no request names a model. **None:** the same as one, because a provider set up by environment variables, or one that waits for its upgrade, answers without a model in the list. When `available` is false, the box is off and says so (`useLlmModels` → `noProvider`, `NoLlmProviderBanner`). When the list cannot be read, the person can ask.
- **A new chat** starts with the person's default (`defaultModelId`), else the last model used in this browser (`localStorage`, `knecta.ask.modelId`, the id only), else the platform's default. A model the person no longer has is skipped.
- **An open chat** starts with its `model`, and follows the model that gave the last answer.
- **`modelId` goes with a question** only when the person chose a model, here or earlier in this browser. Otherwise the server decides. Follow-ups, clarification answers, **Investigate further** and **Try again** ask with the model in use.
- **403 `MODEL_NOT_AVAILABLE`:** the list is read again and the question is sent once more without `modelId`. The notice above the box names the model that was taken away and the one that answers now; it goes away with the next question. The first question of a new chat, which home sends, shows it after its answer.

![The list of models beside the plus menu](../ux/screenshots/web-ask-models-desktop-dark.png)

### Default Model of a Person

**Files**: `apps/web/src/pages/settings/AiModelSettingsPage.tsx`, `apps/web/src/components/settings/DefaultModelSettings.tsx`

Settings → AI model (`/settings/ai-model`; `/settings/ai-provider` redirects to it) saves `defaultModelId` as soon as a model is chosen. Without a saved one it shows the model a new question starts with now. The card is hidden from a person with fewer than two models.

![Settings, AI model](../ux/screenshots/web-settings-ai-model-desktop-dark.png)

### Model of an Answer

**File**: `apps/web/src/components/data-agent/answerModel.tsx`

An answer names its model by the display name in `metadata.answerModel`, also on a Deep research report and on a shared chat. An answer from before that field shows the name in its diagnostics, or none.

### Supporting Types

In `apps/web/src/types/index.ts`: `AvailableModel` (a model a person can choose), `AnswerModel`, `ModelNotice`, `LLMProviderType`, `LLMProviderInfo` (any signed-in user), `AdminLlmProvider` and `AdminLlmModel` (this page), `LlmModelSteps`, `LlmModelPrices`, `CreateLlmProviderRequest`, `UpdateLlmProviderRequest`, `CreateLlmModelRequest`, `UpdateLlmModelRequest`, `LlmProviderTestResult` and `LlmModelTestResult`. They follow the endpoints above.

---

## Caching

`LlmProviderService` maintains in-memory caches with a 60-second TTL. Besides those below, `modelCache` holds the registered models read by their id (`getModel`); the default model and the model of a provider are read each time.

### providerCache and idByType

- **providerCache**: `Map<providerId, { provider: { id, type, name, config }, expiry }>`, the decrypted config of an enabled provider
- **idByType**: `Map<type, { id, expiry }>`, which provider a type stands for
- **Populated by**: `resolveProvider(ref)` on a cache miss
- **Used by**: `LlmService.getChatModel()` on every agent invocation

### providerListCache

- **Type**: `{ data: LLMProviderInfo[]; expiry: number } | null`
- **Populated by**: `getEnabledProviders()` on cache miss
- **Used by**: `LlmService.getEnabledProviders()` and the `GET /api/llm/providers` list endpoint

### Cache Invalidation

`invalidateCache()` clears all caches and is called synchronously at the end of every mutating operation:

| Operation | Invalidates Cache |
|---|---|
| `create()` | Yes |
| `update()` | Yes |
| `delete()` | Yes |
| Every write of `LlmModelsService`, a stored test included | Yes |
| `testProvider()` | No (test metadata is in neither cache; the list endpoint reads it with `getLastTests()`) |

Cache invalidation is synchronous and in-process. In a multi-instance deployment, each instance maintains its own cache. A provider update on one instance takes up to 60 seconds to be reflected in other instances.

---

## File Inventory

### Backend Files

| File | Purpose |
|---|---|
| `apps/api/src/llm/llm.module.ts`, `model-access.module.ts` | NestJS modules wiring the providers, the models, their controllers and the access and choice services |
| `apps/api/src/llm/llm.service.ts` | DB-first model creation, env var fallback, provider list |
| `apps/api/src/llm/llm-provider.service.ts` | CRUD, encryption/decryption, caching, config masking, `resolveProvider` |
| `apps/api/src/llm/provider-ref.ts` | `ProviderRef`, `PROVIDER_NOT_AVAILABLE` |
| `apps/api/src/llm/provider-models.ts` | The lock, the one default, the model of a provider and the audit rows, for every write |
| `apps/api/src/llm/llm-models.service.ts`, `llm-models.controller.ts` | The model endpoints |
| `apps/api/src/llm/model-access.service.ts` | Which models a person may use |
| `apps/api/src/llm/model-choice.service.ts` | Which model a question runs on |
| `apps/api/src/access/sharing/llm-model-access.controller.ts` | Sharing a model |
| `apps/api/src/llm/model-test-proof.ts` | `testedFor` and `testToken` |
| `apps/api/src/llm/model-errors.ts`, `dto/llm-model.dto.ts` | Error codes and bodies of the model endpoints |
| `apps/api/src/llm/model-upgrade.planner.ts`, `model-upgrade.service.ts` | The model of a provider; the start-up upgrade step |
| `apps/api/src/llm/phase-request.ts` | What the request of one agent phase carries |
| `apps/api/src/llm/environment-providers.ts` | The providers the environment variables set up |
| `apps/api/src/llm/provider-test.ts` | The three checks of the provider test, their limits and the credential redaction |
| `apps/api/src/llm/provider-secrets.ts` | Masking, and the stored secrets behind a masked or left-out one |
| `apps/api/src/llm/own-server/` | OpenAI-compatible server: address check, requests, client, errors, config |
| `apps/api/src/llm/registered-model-facts.ts` | Stated context window and prices of a model |
| `apps/api/src/llm/pinned-model.ts` | A registered model as it was at one moment, for a benchmark |
| `apps/api/src/llm/model-names.service.ts` | Display names of models and providers for AI usage |
| `apps/api/src/llm/llm-providers.controller.ts` | REST endpoints for CRUD + test |
| `apps/api/src/llm/model-capabilities.ts`, `openai-chat-factory.ts` | OpenAI capability table and client |
| `apps/api/src/llm/openai-responses-client.ts` | The Responses client: how failed, broken-off, cut and refused replies end |
| `apps/api/src/llm/phase-defaults.ts`, `model-windows.ts` | Per-phase effort defaults; context windows |
| `apps/api/src/llm/pricing.ts` | Price table, `priceOf`, `costOfCall`, `costOfAnswer`, `priceOverrideSchema` (`benchmarks.prices`) |
| `apps/api/src/llm/types/provider-config.types.ts` | TypeScript interfaces, `PROVIDER_TYPES`, `SENSITIVE_FIELDS`, `DEFAULT_MODELS`, `PROVIDER_DISPLAY_NAMES`, `TYPE_ALIASES` |
| `apps/api/src/llm/dto/create-llm-provider.dto.ts` | Zod schema + DTO for create, per-type config schemas, `CONFIG_SCHEMAS` map |
| `apps/api/src/llm/dto/update-llm-provider.dto.ts` | Zod schema + DTO for update |
| `apps/api/src/common/schemas/settings.schema.ts` | `agentProviderConfigSchema`, `agentConfigSchema`, `systemSettingsSchema` |
| `apps/api/src/common/types/settings.types.ts` | `AgentProviderConfig`, `AgentConfigs`, `SystemSettingsValue` |
| `apps/api/src/common/utils/encryption.util.ts` | Shared AES-256-GCM `encrypt`/`decrypt` utility |
| `apps/api/prisma/schema.prisma` | `LlmProvider` and `LlmModel` definitions |
| `apps/api/prisma/seed.ts` | Seeds `llm_providers:read/write/delete` permissions and role assignments |

### Frontend Files

| File | Purpose |
|---|---|
| `apps/web/src/components/admin/LlmProviderSettings.tsx`, `LlmProviderCard.tsx` | The providers, one card each, with their models |
| `apps/web/src/components/admin/LlmProviderDialog.tsx`, `llmProviderTypes.ts` | Add and edit a provider; the fields per type |
| `apps/web/src/components/admin/LlmModelDialog.tsx`, `LlmModelStepSettings.tsx`, `LlmModelFacts.tsx` | Add and edit a model, with its step settings, context window and prices |
| `apps/web/src/components/admin/LlmProviderTestChecks.tsx` | The three checks of a test, for a provider and for a model |
| `apps/web/src/components/admin/llmErrors.ts` | Error code to sentence |
| `apps/web/src/components/admin/OpenAiApiSetting.tsx` | The switches between the Responses API and Chat Completions, for OpenAI and Azure OpenAI |
| `apps/web/src/components/admin/AgentConfigSettings.tsx` | Per-agent, per-provider tuning panel |
| `apps/web/src/pages/admin/LlmProvidersPage.tsx`, `AgentConfigPage.tsx` | Admin pages |
| `apps/web/src/components/admin/DataAgentPhaseSettings.tsx` | Per-phase effort fields, and model fields for semantic models |
| `apps/web/src/hooks/useLlmProvidersCrud.ts` | React hook: every provider with its models, and the changes to both |
| `apps/web/src/components/ask/AnswerOptions.tsx`, `models.ts` | The plus menu, the model list, and which model a new chat starts with |
| `apps/web/src/hooks/useLlmModels.ts` | React hook: the models of the signed-in person |
| `apps/web/src/components/settings/DefaultModelSettings.tsx`, `apps/web/src/pages/settings/AiModelSettingsPage.tsx` | The person's default model |
| `apps/web/src/components/data-agent/ModelNoticeBanner.tsx`, `answerModel.tsx` | A model that was taken away; the model of an answer |
| `apps/web/src/services/api.ts` | `getLlmModels`, `getLlmProviders`, `getLlmProviderById`, `createLlmProvider`, `updateLlmProvider`, `deleteLlmProvider`, `testLlmProvider`, `getAdminLlmProviders`, `testLlmProviderConfig`, `createLlmModel`, `updateLlmModel`, `deleteLlmModel`, `testLlmModel`, `testUnsavedLlmModel`, `setDefaultLlmModel` |

---

## Testing

### Backend Unit Tests

Unit tests should cover:

- `LlmProviderService`:
  - `create()`: validates config against per-type schema, refuses a taken name, makes the provider's model, encrypts config, handles `isDefault` transaction
  - `update()`: validates new config against existing type, preserves existing config when `config` is undefined, handles `isDefault` transaction
  - `delete()`: throws `NotFoundException` for unknown IDs
  - `getDecryptedConfig()`: cache hit path, cache miss path, returns `null` for disabled/missing provider
  - `getEnabledProviders()`: cache hit path, returns `LLMProviderInfo` shape with resolved model
  - `maskConfig()`: replaces sensitive fields with `'********'`, passes through non-sensitive fields
  - `invalidateCache()`: clears the caches after each mutation
  - `testProvider()`: all checks pass; connection fails and the others are skipped; tools refused while `success` stays true; the pass without reasoning; the time limit; no credential returned or stored

- OpenAI-compatible server: `own-server/*.spec.ts` (addresses, a name that resolves differently the second time, redirects, certificates, requests, retries), `provider-secrets.spec.ts`, `test/llm-own-server.integration.spec.ts` (the routes, and secrets in responses, logs and audit) and `data-agent/agent/__tests__/own-server-run.spec.ts` (a Data Agent answer). They run against a local stub server (`test/helpers/model-server.stub.ts`) and record every host contacted.

- `pricing.ts` (`pricing.spec.ts`): known and unknown models, wildcard and exact precedence, overrides, cached tokens, long-context tier, effective-date selection, mixed known and unknown calls in `costOfAnswer`, override schema

- `LlmService`:
  - `getChatModel()`: DB provider path constructs correct `ChatOpenAI`/`ChatAnthropic`, env fallback path activated when DB returns `null`
  - `getChatModel()` with `reasoningLevel`: OpenAI includes `reasoning` param and omits `temperature`; Anthropic sends what the model's capability allows (`llm.service.anthropic-wire.spec.ts` reads the request bodies)
  - The Responses API (#1562, #1563): request addresses and bodies of every provider with the switches on and off in `llm.service.openai-wire.spec.ts`, the v1 address and the test's advice in `azure-v1.spec.ts`, the settings in `llm.service.openai-setting.spec.ts`, how replies end and what they count in `openai-responses-client.spec.ts`
  - `getToolCallingModel()`: Responses API with an effort (OpenAI; Azure OpenAI, by API version with its switch off), the fallback without reasoning, other providers unchanged; the real request bodies are checked in `openai-chat-factory.spec.ts`
  - `getProviderTestModels()`: the phase models of the test, built from the given config; the requests it sends (`llm.service.provider-test.spec.ts`)
  - `getDefaultProvider()`: returns DB default when available, falls back to `LLM_DEFAULT_PROVIDER` env var
  - Snowflake Cortex: `baseURL` constructed correctly from account identifier
  - Databricks: `modelName` set to endpoint name, `baseURL` to workspace serving-endpoints URL
  - `TYPE_ALIASES` resolution: `'azure'` resolves to `'azure_openai'` throughout

### Backend Integration Tests

Integration tests (against test DB) should cover:

- Full CRUD lifecycle: create → list → get by ID → update → delete
- A second provider of the same type is stored; a taken name is a conflict
- `isDefault` exclusivity: setting a new default clears the previous default atomically
- Test endpoint: records `lastTestResult`, `lastTestMessage` and `lastTestChecks` on the provider row; the list returns them only with `llm_providers:write`
- Permission enforcement: contributor and viewer cannot POST/PATCH/DELETE; all roles can GET list

The models have specs of their own:

- `test/llm-models.integration.spec.ts`: permissions, bodies, and what `GET /api/llm/models` shows to whom, over HTTP with a mocked database
- `test/llm-models-api.pg.integration.spec.ts`: the one default under concurrent writes from two processes, tests and `needsTest`, `testToken`, steps, limits, audit and caches, on a real PostgreSQL with the provider faked at `fetch`. Opt-in, as `llm-models-upgrade.pg`; CI runs both:

  ```bash
  cd apps/api && MIGRATION_IT=1 npx jest --config ./test/jest.config.js -w 1 llm-models
  ```

- `test/access-llm-models.pg.integration.spec.ts`: who may use which model, over HTTP and through the service, on two instances of the API over one real PostgreSQL. Opt-in with `ACCESS_CONTROL_IT=1`, run with the access control specs in CI

### Frontend Component Tests

Component tests (Vitest + React Testing Library + MSW) cover:

- `LlmProviderSettings` (page, cards and model dialog): add after a failed and a passed test, a cleared result, changed steps, a refused switch, the default question with both names, a refused delete, a refused provider switch, "Test again", a kept and a dropped `lookupModel`, context window and prices, a proposed way of structured output, too many tests
- `OpenAiApiSetting`: `__tests__/pages/admin/LlmProvidersOpenAiApi.test.tsx`
- `LlmProviderDialog`: two providers of one type, an own server with an optional key, address rules, headers, stored secrets, the key again after a new address, a removed key and header, a proposed way of structured output, a taken name

- `AskComposer`, `ChatInput`, `HomePage`, `DataAgentPage` and `useDataChat`: the plus menu and the list with mouse and keyboard, one and no model, the model sent with a question, a refused model, the notice
- `answerModel` and `UserSettingsPages`: the model of an answer; the default model, its hidden card and the redirect

- `AgentConfigSettings`:
  - Renders one card per enabled provider type
  - Reasoning level selector shows correct options per provider type
  - Anthropic custom budget field appears when "Custom Budget" is selected
  - Save button disabled until changes are made
  - Only enabled provider configs are included in save payload

### Manual Testing Scenarios

1. Create an OpenAI provider, verify the API key is masked in the list and detail responses.
2. Create a second OpenAI provider with the same name — expect HTTP 409; with another name it is stored.
3. Test and switch on a second model, make it the default — verify only one model and one provider have `isDefault = true`, and that the default model cannot be switched off.
4. Test a provider with an invalid API key — verify `lastTestResult = false` and an error message is stored.
5. Delete a provider that does not hold the default — verify agents fall back to the default or env var provider.
6. Configure `agentConfigs.dataAgent.openai.temperature = 0.5` in System Settings, start a Data Agent chat — verify the agent uses the configured temperature.

### Run Commands

```bash
# Backend tests
cd apps/api && npm test

# Frontend tests
cd apps/web && npm test
```

---

## Configuration

### Environment Variables

The following env vars apply to the LLM Providers feature. All `OPENAI_*`, `ANTHROPIC_*`, and `AZURE_*` variables are **fallback only**: they are used only when no enabled DB provider of the corresponding type is configured. A Data Agent question reaches them only when no registered model answers.

```bash
# Encryption (required for any provider to function)
ENCRYPTION_KEY=<32-byte-hex-or-base64-key>

# Default provider fallback (used when no DB default is set)
# Valid values: openai | anthropic | azure
LLM_DEFAULT_PROVIDER=openai

# Max retries for transient LLM API failures
LLM_MAX_RETRIES=3

# OpenAI (env var fallback — used only if no enabled openai provider exists)
OPENAI_API_KEY=
OPENAI_MODEL=gpt-6.1-terra

# Anthropic (env var fallback — used only if no enabled anthropic provider exists)
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-sonnet-5-6

# Azure OpenAI (env var fallback — used only if no enabled azure_openai provider exists)
AZURE_OPENAI_API_KEY=
AZURE_OPENAI_ENDPOINT=
AZURE_OPENAI_DEPLOYMENT=
AZURE_OPENAI_API_VERSION=2024-02-01   # used only with llm.azureOpenaiResponsesApi.enabled off (the default)
```

Snowflake Cortex, Databricks and OpenAI-compatible servers have no env var fallback. They require a DB-backed `llm_providers` record.

`NODE_EXTRA_CA_CERTS` (path inside the API container) adds a private certificate authority for an OpenAI-compatible server ([guide](../guides/PRIVATE-MODELS.md#private-certificates)).

### Migration

The `llm_providers` table is created by a Prisma migration. To apply:

```bash
# Development
cd apps/api && npm run prisma:migrate:dev -- --name add_llm_providers

# Production
cd apps/api && npm run prisma:migrate
```

### Seed Permissions

The seed script (`apps/api/prisma/seed.ts`) creates the three `llm_providers` permissions and assigns them to roles. To run the seed:

```bash
cd apps/api && npm run prisma:seed
```

Permissions seeded:

| Permission | Roles |
|---|---|
| `llm_providers:read` | admin, contributor, viewer |
| `llm_providers:write` | admin |
| `llm_providers:delete` | admin |
