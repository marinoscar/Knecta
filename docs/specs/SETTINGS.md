# Settings Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [User Settings](#user-settings)
4. [System Settings](#system-settings)
5. [RBAC Permissions](#rbac-permissions)
6. [Database Schema](#database-schema)
7. [API Endpoints](#api-endpoints)
8. [Frontend Components](#frontend-components)
9. [Key Patterns](#key-patterns)
10. [File Inventory](#file-inventory)
11. [Testing](#testing)
12. [Configuration](#configuration)

---

## Feature Overview

The Settings feature provides a flexible, type-safe configuration framework for both user-level and system-level application settings. Settings are stored as JSONB in PostgreSQL with Zod validation, optimistic concurrency control, and deep partial updates.

### Core Capabilities

- **User Settings**: Per-user preferences (theme, profile, default AI model)
- **System Settings**: Global application configuration (web search switch, UI overrides, Data Agent provider config)
- **Optimistic Concurrency**: Version-based conflict detection with 409 responses
- **Deep Partial Updates**: PATCH endpoints support nested object merging
- **Audit Trails**: All system settings changes logged to `audit_events` table
- **Type Safety**: Zod schemas for validation + TypeScript types for frontend
- **Display Name Sync**: User settings `profile.displayName` automatically syncs to `users.display_name` column
- **JSONB Flexibility**: Schema evolution without migrations

### Use Cases

1. **User Customization**: Users set theme preference, profile image, and default AI model
2. **Admin Control**: Admins configure web search and global UI settings
3. **Data Agent Configuration**: Admins configure per-provider LLM model settings (temperature, reasoning level)
4. **Graceful Defaults**: Missing settings keys use default values from Zod schemas
5. **Concurrent Updates**: Multiple admin sessions prevented from overwriting each other's changes

---

## Architecture

The settings framework follows a clean layered architecture with JSONB storage and version-based concurrency:

```
┌─────────────────────────────────────────────────────────────┐
│                       Frontend Layer                        │
│  React + Material UI + TypeScript                           │
│                                                               │
│  SettingsPage → useUserSettings hook → API client          │
│  SystemSettingsPage → useSystemSettings hook → API client  │
│  ThemeSettings, ProfileSettings, DefaultModelSettings       │
│  UISettings, WebSearchSettingsForm, DataAgentSettings       │
└────────────────────────────┬────────────────────────────────┘
                             │ HTTPS (Nginx)
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                       Backend Layer                         │
│  NestJS + Fastify + TypeScript                              │
│                                                               │
│  UserSettingsController (GET/PUT/PATCH)                     │
│         ↓                                                    │
│  UserSettingsService (JSONB merge + display_name sync)      │
│         ↓                                                    │
│  SystemSettingsController (GET/PUT/PATCH, Admin only)       │
│         ↓                                                    │
│  SystemSettingsService (JSONB merge + audit logging)        │
└────────────────────────────┬────────────────────────────────┘
                             │ Prisma ORM
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                      Database Layer                         │
│  PostgreSQL                                                  │
│                                                               │
│  user_settings table (JSONB value, version, userId FK)      │
│  system_settings table (JSONB value, version, key='global') │
│  users table (display_name column synced from user_settings)│
│  audit_events table (system settings change log)            │
└─────────────────────────────────────────────────────────────┘
```

### Layer Responsibilities

#### Frontend
- **Pages**: a hub and one page per card, under `apps/web/src/pages/settings/` (user, `/settings`) and `apps/web/src/pages/admin/` (administration, `/admin/settings`); the cards are declared in `apps/web/src/config/userSettingsSections.ts` and `adminSections.ts`
- **Components**: `apps/web/src/components/settings/` (`ThemeSettings.tsx`, `ProfileSettings.tsx`, `DefaultModelSettings.tsx`) and `apps/web/src/components/admin/` (`UISettings.tsx`, `WebSearchSettingsForm.tsx`, `DataAgentSettings.tsx` and one form per settings block)
- **Hooks**: `useUserSettings.ts`, `useSystemSettings.ts` - State management and optimistic concurrency
- **Types**: TypeScript interfaces matching Zod schemas
- **API Client**: `services/api.ts` - HTTP requests with `If-Match` header handling

#### Backend (`apps/api/src/settings/`)
- **Controllers**: `user-settings/user-settings.controller.ts`, `system-settings/system-settings.controller.ts` - HTTP endpoints + OpenAPI docs
- **Services**: `user-settings.service.ts`, `system-settings.service.ts` - Business logic + JSONB merging
- **DTOs**: `dto/*.dto.ts` - Zod schemas for validation; the stored shape is `apps/api/src/common/schemas/settings.schema.ts`
- **Guards**: `@Auth` decorator for RBAC enforcement
- **Module**: `settings.module.ts`

#### Database
- **Schema**: `schema.prisma` - UserSettings and SystemSettings models
- **Migrations**: Auto-generated migration files
- **Seed**: Default permissions and initial settings rows

### Optimistic Concurrency Control

Settings carry a version number. `PATCH` checks it when `If-Match` is sent (`PUT` does not):

```typescript
// Client sends current version in If-Match header
PATCH /api/user-settings
If-Match: 5

// Server checks version
if (existingSettings.version !== requestVersion) {
  return 409 Conflict;
}

// Update increments version
await prisma.userSettings.update({
  where: { id },
  data: {
    value: mergedSettings,
    version: { increment: 1 },
  },
});
```

**Conflict Resolution**: Frontend receives 409, re-fetches latest settings, and prompts user to retry.

---

## User Settings

User settings are per-user preferences stored as JSONB with versioning.

### Schema

Stored shape: `userSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`; the request DTOs (PUT and PATCH) are in `apps/api/src/settings/dto/update-user-settings.dto.ts`.

```typescript
export const userSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  profile: z.object({
    displayName: z.string().max(100).optional(),
    useProviderImage: z.boolean(),
    customImageUrl: z.string().url().nullable().optional(),
  }),
  defaultProvider: z.string().max(50).optional(), // from before #1393: read, no longer written
  notifications: z.object({ browser, email, sms }).optional(), // each an optional boolean
  dataAgent: z.object({ activityLogOpen: z.boolean().optional() }).optional(),
  timeZone: timeZoneSchema.optional(), // apps/api/src/common/time/time-zone.ts
});
```

### Field Definitions

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `theme` | Enum | `'system'` | UI appearance: 'light', 'dark', or 'system' (follows OS) |
| `profile.displayName` | String | `undefined` | Optional display name (synced to `users.display_name` column) |
| `profile.useProviderImage` | Boolean | `true` | Use OAuth provider profile image (Google avatar) |
| `profile.customImageUrl` | String | `undefined` | Custom profile image URL (overrides provider image) |
| `notifications.browser` / `.email` / `.sms` | Boolean | `undefined` | Notification channels |
| `dataAgent.activityLogOpen` | Boolean | `undefined` (closed) | The activity log under the Data Agent's activity line is open (DA5.2, #472); PATCH merges `dataAgent` key by key |
| `timeZone` | String | `undefined` (not chosen) | The person's time zone: an IANA id or `UTC`; an offset, an abbreviation or an unknown name is 400. PATCH `null` removes it; PUT without it removes it. Returned by `GET /api/auth/me` (`null` when absent). Personal data: never logged with content, never in user lists or exports (`docs/specs/TIME-ZONES.md`) |

**Default model** (`defaultModelId`, #1393): the registered model the person's questions run on when the chat has none yet. It is in the requests and responses of the three routes, but not in the stored JSON: it has the columns `user_settings.default_model_id` (set null when the model is deleted) and `default_model_name` (stays, for the notice), because a server of the version before drops JSON keys it does not know. One the person cannot use is 400 `MODEL_NOT_AVAILABLE`; the stored one sent back by a `PUT` is accepted. `null` removes it. When it is lost later, `GET` still returns it and questions run on the platform's default, the first with a notice, until the model is back. `default_model_name` is null once the notice was given ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#which-model-a-question-runs-on-1393)).

`defaultProvider` in the stored JSON is what it replaced. It is still read, as a model of that provider, until the person chooses a model or a question reports it as lost (it then becomes the id of that model), and is no longer returned or accepted: in a request it is ignored (for one release).

### Default Values

New users automatically get settings with defaults:

```json
{
  "theme": "system",
  "profile": {
    "useProviderImage": true
  }
}
```

### Display Name Sync

When `profile.displayName` is updated, the service automatically syncs it to the `users.display_name` column:

```typescript
// In UserSettingsService.update()
if (dto.profile?.displayName !== undefined) {
  await this.prisma.user.update({
    where: { id: userId },
    data: { displayName: dto.profile.displayName },
  });
}
```

This enables:
- Display name appears in user menus, chat headers, etc.
- Database-level queries can filter/sort by display name
- Settings remain the source of truth for user preferences

### Deep Partial Updates

PATCH endpoint supports nested partial updates:

```typescript
// PATCH /api/user-settings
{
  "profile": {
    "displayName": "Alice Smith"  // Only update displayName, preserve useProviderImage
  }
}
```

Implementation uses spread-based merge:

```typescript
const merged = {
  ...existingSettings.value,
  ...dto,
  profile: {
    ...existingSettings.value.profile,
    ...dto.profile,
  },
};
```

Special handling:
- `undefined` (field left out) = don't change
- `profile.customImageUrl: null` = clear the custom image URL
- `timeZone: null` = remove the time zone; `defaultModelId: null` = remove the default model (with `profile.customImageUrl`, the only nullable fields)
- `profile.displayName: ""` = clear the display name (`users.display_name` becomes `null`)

---

## System Settings

System settings are global application configuration stored as a single JSONB row with versioning and audit trails.

### Schema

Stored shape: `systemSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`; the request DTOs are in `apps/api/src/settings/dto/update-system-settings.dto.ts`. Top-level keys:

| Key | What it holds | Where documented |
|-----|---------------|------------------|
| `ui` | `allowUserThemeOverride` (required) | below |
| `features` | `Record<string, boolean>` switches, of which only `webSearchEnabled` is read (required) | below |
| `agentConfigs` | `dataAgent` and `semanticModel`: per-provider model settings and `phases` | [Data Agent Provider Configuration](#data-agent-provider-configuration) |
| `notifications` | `email.enabled`, `sms.enabled` | [MCP and notification switches](#mcp-and-notification-switches) |
| `mcp` | MCP hosted clients | [MCP and notification switches](#mcp-and-notification-switches) |
| `dataAgent` | Data Agent behaviour | the `dataAgent.*` sections below |
| `semanticModel` | Semantic model generation and datasets from a query | [Semantic model generation](#semantic-model-generation-semanticmodel-smq6-314) |
| `benchmarks` | Benchmarks | [Benchmarks settings](#benchmarks-settings-benchmarks-epic-237) |
| `auth` | Password sign-in | [Password settings](#password-settings-authpassword-auth8-epic-381) |
| `ontologyDoctor` | Ontology Doctor | [Ontology Doctor](#ontology-doctor-ontologydoctor-epic-565) |
| `apiDocs` | API reference switch | [API reference](#api-reference-apidocs-808) |
| `aiUsage` | Token budgets and the retention of AI usage | [Token budgets](#token-budgets-aiusage-991) |
| `changeHistory` | How long change history is kept, and how often a full copy is stored | [Change history](#change-history-changehistory-1171) |
| `access` | Public chat links, and who creates connections | [Access switches](#access-switches-access-1382) |
| `llm` | Which API OpenAI is called through | [LLM providers](#llm-providers-llm-1562) |

`mcp`, `dataAgent`, `semanticModel`, `benchmarks`, `auth`, `ontologyDoctor`, `apiDocs`, `aiUsage`, `changeHistory`, `access` and `llm` are optional in the stored row and `GET` returns them filled with defaults.

### Field Definitions

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `ui.allowUserThemeOverride` | Boolean | `true` | Stored and editable (Administration > Interface); no code enforces it today |
| `features` | Record<string, boolean> | `{}` | `webSearchEnabled` (off unless set, Administration > Web search) lets the Data Agent search the web. No code reads another key; the API still accepts and keeps them |
| `agentConfigs.dataAgent.<provider>.model` | String (max 100) | unset | Model name, used only when no registered model answers (below); unset uses the provider's configured model |
| `agentConfigs.dataAgent.<provider>.temperature` | Number 0-2 | unset | Temperature |
| `agentConfigs.dataAgent.<provider>.reasoningLevel` | String (max 50) | unset | Reasoning effort, see below |
| `agentConfigs.dataAgent.<provider>.phases` | Object | unset | Per-phase overrides, see below |

`<provider>` is the provider type, such as `openai`, `anthropic`, `azure_openai`, `snowflake_cortex` or `openai_compatible`; providers of one type share the entry. `agentConfigs.semanticModel.<provider>` takes the same four fields with its own phase names.

**What `agentConfigs.dataAgent.<provider>.model` does (#1388).** An answer that runs on a registered model, which is every answer of a deployment with an enabled model in the database, does not read it, nor the `model` of a phase: the registered model and its settings per step name the model. The entry still gives the effort and the temperature that a step of the model leaves out. The two `model` fields apply to a provider configured by environment variables, and, through the benchmark's settings snapshot, to a benchmark arm, whose own model replaces them. See [LLM-PROVIDERS.md](LLM-PROVIDERS.md#what-a-data-agent-answer-runs-on-1388).

### Default Values

Initial system settings row created during seed:

```json
{
  "ui": {
    "allowUserThemeOverride": true
  },
  "features": {}
}
```

### Data Agent Provider Configuration

Admins can configure LLM model settings per provider (Administration > Agent configuration). They are used by the Data Agent when executing its phases. A type's entry applies to every answer that runs on a provider of that type, whether a registered model or the environment answers; it is looked up under the provider type as given, then under its alias (`azure` is `azure_openai`).

#### Reasoning Level Mapping

The `reasoningLevel` field maps to provider-specific parameters:

**OpenAI and Azure OpenAI**:
- Uses `reasoning_effort` / `reasoning.effort`, always sent explicitly to reasoning models (DA2.9)
- The web form offers None, Low, Medium and High; the API stores any string of at most 50 characters
- Values: `'none'`, `'minimal'`, `'low'`, `'medium'`, `'high'`, `'xhigh'`, `'max'`; a value the model does not accept is mapped to the nearest accepted one (capability table in `docs/specs/LLM-PROVIDERS.md`)
- Lower values = faster, less thorough reasoning
- Higher values = slower, more thorough reasoning

**Anthropic**:
- Values:
  - `'adaptive'`: the model decides how much to think
  - A custom token budget (the web form's **Custom Budget**, 1024 to 128000 tokens)
- What is sent depends on the model: a model without fixed budgets gets an effort instead (under 4096 `low`, under 16000 `medium`, else `high`; Knecta's own mapping), and a model whose thinking cannot be switched off thinks even with no level. No saved level makes a call fail. Temperature is sent only to models that accept it, with thinking off. The table by model is in [LLM-PROVIDERS.md](LLM-PROVIDERS.md#anthropic); it follows Anthropic's documentation and was not tried against the real API
- Default model `claude-sonnet-5-6`

**Example Configuration**:
```json
{
  "agentConfigs": {
    "dataAgent": {
      "openai": { "model": "gpt-5.2", "temperature": 0.3, "reasoningLevel": "medium" },
      "anthropic": { "model": "claude-sonnet-5-6", "reasoningLevel": "adaptive" }
    }
  }
}
```

#### Per-phase model and effort (`phases`, DA2.9)

Each Data Agent provider entry (`agentConfigs.dataAgent[provider]`) may carry a `phases` object that sets the model, effort and temperature of one phase. Validated by `agentPhasesSchema` in `apps/api/src/common/schemas/settings.schema.ts` (used by the stored-settings schema, the PUT and PATCH DTOs and the response DTO):

```typescript
phases?: Partial<Record<
  'router' | 'planner' | 'sql' | 'repair' | 'verifier' | 'explainer' | 'chart' | 'research_scope' | 'research_reflect' | 'research_investigate',
  { model?: string /* max 100 */; reasoningLevel?: string /* max 50 */; temperature?: number /* 0–2 */ }
>>
```

- The `model` of a phase is not read when a registered model answers (#1388, above).
- A phase without an entry, or a field left out, uses the provider-level value; with no provider-level effort the code default applies (lowest effort for `router`, `repair`, `explainer`, `chart`; provider-level or `medium` for `planner`, `sql`, `research_scope` and `research_investigate`; `low` for `verifier` and `research_reflect`). `research_scope` is the scope stage of Deep research and `research_reflect` its reflection between sub-questions (`docs/specs/DATA_AGENT_RESEARCH.md`); Standard mode calls neither, and both are structured-output phases (on Anthropic models without structured outputs, no thinking). `research_investigate` is its investigation loop, called only with `dataAgent.research.investigation.mode` `tools` (#859); it uses tools and may think. See `docs/specs/LLM-PROVIDERS.md`, "Per-phase model and effort". In the web app the three research phases are listed in **Agent configuration** > "Advanced: per phase", marked "Deep research only" (#447).
- Unknown phase names are dropped. Settings saved before DA2.9 (no `phases`) keep working unchanged.
- **PATCH replaces `phases` as a whole** for the provider it is sent for (the provider object is merged one level deep). Sending `"phases": {}` resets every phase to the defaults; leaving `phases` out keeps the stored value.
- The admin page (Administration → Agent configuration) shows this as **Advanced: per phase** under each Data Agent provider, collapsed by default, with an effort list per phase and a **Reset to defaults** button. It has no model fields for the Data Agent (#1391): its models are registered under Administration → LLM providers, and the step settings of a model win over the effort and temperature here (`docs/specs/LLM-PROVIDERS.md`, "LlmModelDialog"). A phase model stored before stays as stored. The semantic model agent keeps its model fields.

![Agent configuration, per-phase effort fields](../ux/screenshots/web-admin-agents-research-phases-desktop-dark.png)
*Advanced: per phase, with the phases of Deep research at the end of the list. Sample data.*

```json
{
  "agentConfigs": {
    "dataAgent": {
      "openai": {
        "model": "gpt-5.2",
        "reasoningLevel": "medium",
        "phases": {
          "sql": { "model": "gpt-5.5", "reasoningLevel": "high" },
          "explainer": { "reasoningLevel": "none" }
        }
      }
    }
  }
}
```

#### Per-phase model and effort for semantic model generation (`agentConfigs.semanticModel`, SMQ.3, #311)

`agentConfigs.semanticModel[provider]` takes the same `phases` object, with its own phase list (strict schema; Data Agent phase names such as `sql` or `planner` are rejected here):

```typescript
phases?: Partial<Record<
  'describe' | 'relationships' | 'metrics' | 'verifier' | 'repair' | 'domains' | 'suggest' | 'queryDraft',
  { model?: string; reasoningLevel?: string; temperature?: number }
>>
```

- A phase override wins over the provider-level `model`, `reasoningLevel` and `temperature`; a field left out falls back to the provider-level value. There is no default effort: with none set, the provider default is inherited.
- The provider is the one of the run; when none is passed the default provider is used (`azure` and `azure_openai` are the same key).
- Graph nodes map to phases: `describe_datasets` to `describe`, `generate_relationships` to `relationships`, `verify_model` to `verifier`, `repair_model` to `repair` (SMQ.9, #317). `metrics` is used by `propose_metrics`, and `domains` by `suggest_domains` (SMQ.19, #482).
- On Anthropic models without structured outputs (Sonnet 4.5 and older), no reasoning level is taken for `relationships`, `domains`, `suggest` and `queryDraft`; newer models keep it ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#anthropic)).
- `queryDraft` (QDS.5, #671) is not a graph node: it is the model of `POST /api/semantic-models/:id/dataset-queries/draft`, on the default provider. No default effort. The agent configuration page lists it with the other phases as **Query draft**. See `docs/specs/SEMANTIC-MODELS.md`, "Drafting a dataset query with AI".
- `POST /api/semantic-models/:id/elements/draft` (SMA.4, #622) uses `describe`, `relationships` or `metrics` by the kind drafted; its creative mode raises the temperature by 0.4, capped at 1 (see `docs/specs/SEMANTIC-MODELS.md`, "AI drafts (SMA.4)").
- `suggest` (SMS.2, #461) is not a graph node: it is the model of `POST /api/semantic-models/:id/elements/:elementId/suggestions` (synonym and description suggestions, on the default provider) and of the bulk synonym suggestions of SMS.4. Same rules as the other phases (no default effort; the provider-level values when the entry is absent). **Creative** suggestions raise its temperature by 0.4 (the phase or provider temperature, else 0, plus 0.4, capped at 1; `SUGGEST_CREATIVE_TEMPERATURE_BOOST` in `apps/api/src/llm/phase-defaults.ts`); grounded ones use it unchanged. A model that accepts no temperature (OpenAI reasoning models above effort `none`, newer Claude models, Claude with thinking) is sent none in either mode. See `docs/specs/SEMANTIC-MODELS.md`, "Suggestions (SMS.2)".
- PATCH replaces `phases` as a whole for the provider it is sent for, as for the Data Agent.

```json
{
  "agentConfigs": {
    "semanticModel": {
      "openai": {
        "model": "gpt-5.2",
        "phases": {
          "describe": { "model": "gpt-5.2-mini" },
          "verifier": { "reasoningLevel": "high" }
        }
      }
    }
  }
}
```

Every LLM call of a generation run is stored in `llm_traces` (see `docs/specs/SEMANTIC-MODELS.md`, "Per-phase models and LLM traces").

### Semantic model generation (`semanticModel`, SMQ.6, #314)

The optional `semanticModel` block of system settings (`semanticModelSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) tunes the profile, describe and metric steps of generation, and datasets from a query. Every key has a default, so stored settings without the block keep working; PATCH merges per sub-block. A run reads the block when it starts. Administration > Semantic models edits `domains`, `crossSource`, `traces`, `llm` and `queryDatasets`, and in its group **Context and evidence** `context.files`, `context.wholeShare`, `context.callShare`, every `evidence` key (`enabled`, `views.enabled`, `minFingerprints`, `queryHistory.enabled`, `defaultDays`, `maxStatements`) and `profiling.randomSample`. After an update, check that group: a server of an older version that saves settings while old and new servers run side by side sets the new keys back to their defaults. Not to be confused with `agentConfigs.semanticModel` (models per phase, above).

![Administration, Semantic models settings](../ux/screenshots/web-admin-semantic-models-desktop-dark.png)
*Profiling, domains, relationships between connections, trace retention, the output token limit, context files and datasets from a query. Sample data.*

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `semanticModel.profiling.sampleRows` | Integer 10-100000 | `1000` | About how many rows `profile_tables` reads per table for column statistics |
| `semanticModel.profiling.randomSample` | Boolean | `true` | #1345: profile random rows where the engine can take them, else the first ones; off: always the first ones. The run report says which was read per table ([spec](SEMANTIC-MODELS.md#random-profile-sample-1345)). Editable at Administration > Semantic models (`/admin/settings/semantic-models`) |
| `semanticModel.profiling.maxSampleValues` | Integer 0-20 | `5` | Most sample values (at most 25 characters each) of a low-cardinality text column that are stored in the model and given to the metric prompt. The describe prompt sees up to 50 values of such a column ([field instructions](SEMANTIC-MODELS.md#field-instructions-1556)). 0 sends none anywhere. Columns matching `dataAgent.valueIndex.denyPatterns` never get any |
| `semanticModel.describe.columnsPerCall` | Integer 5-200 | `40` | Columns per `describe_datasets` model call; wider tables are split into batches |
| `semanticModel.proveRelationships.enabled` | Boolean | `true` | SMQ.7 (#315): prove each relationship in SQL before it enters the model (uniqueness, containment, join probe, better than chance). Off: the old overlap path runs, every relationship inside a source is `not_checked` and the `prove_relationships` phase is skipped. Does not affect relationships between connections |
| `semanticModel.crossSource.enabled` | Boolean | `true` | #645: look for relationships between tables of different connections, in a model with several. Off: a run looks for none; a recheck of an existing one still proves it. Editable at Administration > Semantic models |
| `semanticModel.crossSource.sampleKeys` | Integer 100-100000 | `5000` | Most distinct key values read per proof |
| `semanticModel.crossSource.maxCandidates` | Integer 0-200 | `40` | Most pairs proven per run; 0: none is looked for |
| `semanticModel.metrics.maxPerModel` | Integer 0-50 | `15` | Most metrics `propose_metrics` may propose per model (SMQ.8); 0 proposes none; extra entries are counted as truncated in the run report. A metrics prompt above about 30,000 estimated tokens (fixed, the generation context not counted) is split per connected group of datasets |
| `semanticModel.metrics.dryRun.enabled` | Boolean | `true` | `check_metrics` runs each metric once on the warehouse (read-only, one row), then counts rows for the [fan-out and filter value checks](SEMANTIC-MODELS.md#metric-checks-that-count-rows-1345). Off: none of these statements is sent, every kept metric is `inconclusive` and needs review |
| `semanticModel.verifier.enabled` | Boolean | `true` | SMQ.9 (#317): `verify_model` runs deterministic consistency checks and one reviewer call (phase `verifier`), and `repair_model` may make one repair pass (phase `repair`). Off: only the structural and Ossie schema checks run, the review is recorded as `verifier_disabled`, both phases are `skipped` and the run outcome is not lowered |
| `semanticModel.domains.enabled` | Boolean | `true` | SMQ.19 (#482): `suggest_domains` suggests a business domain per dataset (database schemas first, then one model call in phase `domains`). Off: a run suggests none, the step is recorded as `domains_disabled` and `POST /semantic-models/:id/domains/suggest` answers `skipped`. Domains already stored are kept. Editable at Administration > Semantic models (`/admin/settings/semantic-models`, SMQ.21) |
| `semanticModel.domains.max` | Integer 2-30 | `12` | Most domains a suggestion may hold; the smallest are dissolved into unassigned above it. Editable at Administration > Semantic models (`/admin/settings/semantic-models`) |
| `semanticModel.verifier.tokenBudget` | Integer 1000-500000 | `30000` | Estimated prompt tokens, the generation context not counted, above which the reviewer sees one connected group of datasets per call; a group still over budget is skipped (`model_too_large`, outcome `completed_with_warnings`) |
| `semanticModel.queryDatasets.enabled` | Boolean | `true` | QDS.2 (#668): datasets from a query. Off: no route creates, changes, checks, tests or drafts one (403 `QUERY_DATASETS_DISABLED`), and a remap or field check on one answers the same; stored ones keep working. Gates the test (#669), draft (#671), and create, replace and check (#670) |
| `semanticModel.queryDatasets.maxQueryLength` | Integer 1000-100000 | `20000` | Most characters of a dataset query; longer is the problem `query_too_long` |
| `semanticModel.queryDatasets.testRowLimit` | Integer 1-200 | `50` | Rows a test of a query returns (test route: #669) |
| `semanticModel.queryDatasets.testTimeoutSeconds` | Integer 5-300 | `30` | Time limit of each statement of a test or check of a query (#669). Inside a request it is at most 45 seconds, whatever the setting says, so that the statement ends before the request does (#828). Background work (profile of a generation run, value index) uses the full value |
| `semanticModel.queryDatasets.ai.enabled` | Boolean | `true` | Read by the draft route (#671). Off: no AI draft of a query (403 `QUERY_DRAFT_DISABLED`); the test route is not affected. The web hides **Ask AI** for a user who may read system settings; for others the route's answer turns it off |
| `semanticModel.traces.retentionDays` | Integer: `0`, or 7-3650 | `90` | #741: days the LLM traces of AI suggestions and drafts are kept; `0` keeps everything. See below. Editable at Administration > Semantic models |
| `semanticModel.llm.callTimeoutSeconds` | Integer: `0`, or 10-1800 | `120` | #828: time limit of one model call of a suggestion or a draft, passed to the provider client; `0` means none. The request as a whole ends after 50 seconds (504 `REQUEST_TIMED_OUT`), so only a value under 50 ends a call sooner. Generation runs do not use it. Editable at Administration > Semantic models |
| `semanticModel.llm.maxOutputTokens` | Integer: `0`, or 1000-128000 | `16000` | DA6.1 (#845): most output tokens of one model call of generation, suggestions, drafts and domain suggestions (those of a business ontology included), reasoning tokens included; `0` means none is set. A run whose replies are cut (wide tables, many columns per call) needs a higher limit or a smaller `describe.columnsPerCall`. A model with a [stated context window](LLM-PROVIDERS.md#stated-context-window-and-prices) is asked for at most a quarter of it (#1455). What is asked for (that of 16000 when `0`) is also kept for the answer when the context of a call is chosen (#1418). Editable at Administration > Semantic models |
| `semanticModel.context.wholeShare` | Number 0.05-0.9 | `0.25` | #1339: a generation context of at most this share of the model's window goes whole into every call; a larger one is [read in parts](SEMANTIC-MODELS.md#what-a-model-call-gets). An unknown window counts as 120,000 tokens for this choice. Editable at Administration > Semantic models, as a percentage |
| `semanticModel.context.callShare` | Number 0.1-0.9 | `0.4` | #1339: the most of the window that the context of one call takes when it does not go whole. A call takes less when the window minus the answer allowance (`llm.maxOutputTokens`) and the prompt leaves less; notes and general sections are never dropped (#1418). Smaller than `wholeShare` is 400. Editable at Administration > Semantic models, as a percentage |
| `semanticModel.context.files.maxPdfMb` | Integer 1-50 | `50` | #1337: largest PDF, in MB, that can be added to the context of a semantic model (413 `PAYLOAD_TOO_LARGE`). It only lowers the PDF limit: text files are always 20 MB. Applies to the next upload. Editable at Administration > Semantic models |
| `semanticModel.context.files.maxPages` | Integer 10-5000 | `1000` | #1337: most pages of a PDF read as context; more is the file outcome `TOO_MANY_PAGES`. Applies to the next upload. Editable at Administration > Semantic models |
| `semanticModel.evidence.enabled` | Boolean | `true` | #1347: a run also learns from SQL people wrote (views, SQL files of the context and, when switched on, query history). Off: the step `collect_evidence` is skipped and the run is as before. Its claims propose relationships and inform descriptions and metrics ([spec](SEMANTIC-CONTEXT-AND-EVIDENCE.md#56-how-claims-are-used)). Editable at Administration > Semantic models |
| `semanticModel.evidence.views.enabled` | Boolean | `true` | #1347: read the view definitions of the schemas of the run's tables. Off: no view is read; SQL files still are. The allowed filter values follow `dataAgent.valueIndex.denyPatterns` and `maxValuesPerField` |
| `semanticModel.evidence.queryHistory.enabled` | Boolean | `false` | #1349: a run also learns from what people queried on the connections that have it switched on. Off: no history is read, none can be switched on, and a Snowflake session gets no query tag (on: the tag `knecta`; another API process sees a change within 30 s). Off by default because it is **not verified on a real Snowflake account** ([details](DATABASE-CONNECTIONS.md#query-history-1349)). Needs `evidence.enabled` for a run. Editable at Administration > Semantic models |
| `semanticModel.evidence.queryHistory.defaultDays` | Integer 7-365 | `90` | Days a connection starts with; one that was saved keeps its own. The view function of a login without the grant covers 7 |
| `semanticModel.evidence.queryHistory.maxStatements` | Integer 1000-500000 | `50000` | Most statements a run reads per connection, newest first; the rest is not read later |
| `semanticModel.evidence.minFingerprints` | Integer 1-100 | `3` | #1348: distinct statements of a query history from which a join is tried as a relationship. A join in a view or a SQL file is always tried, and every join is proven on the data. It has an effect only where query history is read. Editable at Administration > Semantic models |

```json
{ "semanticModel": { "profiling": { "sampleRows": 2000, "maxSampleValues": 5 }, "describe": { "columnsPerCall": 40 } } }
```

**Bulk synonym suggestions** run as a background job (#827), outside any request: there `semanticModel.llm.callTimeoutSeconds` is the time limit of each batch's model call (a batch past it is skipped with `llm_timeout`).

#### Traces of AI suggestions and drafts (`semanticModel.traces`, #741)

A daily job (05:10, in the API process's time zone; `apps/api/src/semantic-models/trace-retention/`) deletes the traces older than `retentionDays`.

- **Deleted:** `llm_traces` rows with a `semantic_model_id`: suggestions of synonyms and descriptions, element drafts and dataset query drafts. No route reads them.
- **Kept:** traces of generation runs (`semantic_model_run_id`), which `GET /api/semantic-models/runs/:runId/traces` reads; they go with their run. Traces of Data Agent answers follow `dataAgent.diagnostics.retentionDays`.
- `0` keeps everything. A value from 1 to 6, above 3650 or not whole is refused (400). A stored block without the key uses 90. When the settings cannot be read, or the stored value is not valid, nothing is deleted.
- A change applies from the next run. Raising the value does not bring deleted traces back. PATCH: `{ "semanticModel": { "traces": { "retentionDays": 180 } } }`.
- One run deletes at most 1,000,000 rows, 5,000 per statement; the next run continues. A run that deleted rows writes the audit event `semantic_model.traces_purged` (no actor; `tracesDeleted`, `cutoff`, `retentionDays`, `batches`, `complete`). Logs hold the same figures.

**Operator note.** Retention is on by default: after an upgrade, the first run deletes suggestion and draft traces older than 90 days. To keep them, set `retentionDays` to `0` before that run.

### Sensitive-column patterns (`dataAgent.valueIndex.denyPatterns`, #738)

Up to 100 case-insensitive regular expressions (1-200 characters each) that say which columns are sensitive. The value index stores no value of a matching column, a dataset query test hides it, and semantic model generation, AI drafts, suggestions, suggested questions and the empty-result probe read or send no value of it.

- **Two spellings are tested:** the name as written, and the name normalised: lower case, with each run of spaces, hyphens (Unicode dashes included) and dots turned into one `_`. A name is sensitive when a pattern matches either. So `e_?mail` matches `E-Mail`, and `(first|last|full)_?name` matches `Full Name` and `full.name`.
- **Write a pattern with `_` between words.** A pattern written for the name as it is (`^full name$`, `^E-Mail$`) works too, anchors included.
- **A separator is replaced, never dropped:** `Pass Port` is `pass_port`, which `passport` does not match. A name with a separator is newly matched only where its spelling with `_` already was: `Voice Mail` like `voice_mail`.
- **After an upgrade, the value index of an existing ontology skips more fields from its next refresh.** Values stored before stay until then: refresh the index (`POST /api/ontologies/:id/values/refresh`) to remove them.
- One function decides, for every reader: `compileDenyPatterns` in `apps/api/src/ontologies/value-index/deny-patterns.ts`.

### Grounding, conversation, value index, verified queries and fast path (`dataAgent`)

| Key | Default | Range | Meaning |
|-----|---------|-------|---------|
| `dataAgent.grounding.maxDatasets` | `12` | integer 1-50 | Retrieved datasets that become candidates for the context pack |
| `dataAgent.grounding.schemaTokenBudget` | `30000` | integer 1000-200000 | Token budget for their schemas before trimming |
| `dataAgent.conversation.contextBudgetTokens` | `6000` | integer 1000-50000 | Previous-turn context passed with a follow-up question |
| `dataAgent.conversation.historyMessages` | `10` | integer 10-50 | Messages with status `complete` or `clarification_needed` read as conversation history, the current question included; when some of the conversation is not used, the answer says so |
| `dataAgent.fastPath.enabled` | `true` | boolean | Router and simple tier; off starts every question at the Planner |
| `dataAgent.valueIndex.enabled` | `true` | boolean | The value index; turning it off deletes every stored value and field statistic |
| `dataAgent.valueIndex.maxValuesPerField` | `1000` | integer 1-10000 | Most distinct values indexed for a field |
| `dataAgent.valueIndex.maxFieldsPerOntology` | `200` | integer 1-2000 | Most text fields indexed per ontology, and most time fields whose date range is read |
| `dataAgent.valueIndex.denyPatterns` | built-in list | up to 100 regular expressions | See [Sensitive-column patterns](#sensitive-column-patterns-dataagentvalueindexdenypatterns-738) |
| `dataAgent.verifiedQueries.threshold` | `0.75` | 0-1 | Similarity a verified query needs to become a prompt example |
| `dataAgent.verifiedQueries.maxExamples` | `3` | integer 0-10 | Most verified examples in a prompt |

Administration > Value index (`/admin/settings/value-index`) edits the value index block. Behaviour: [DATA_AGENT.md](DATA_AGENT.md).

### MCP and notification switches

| Key | Default | Range | Meaning |
|-----|---------|-------|---------|
| `mcp.enabled` | `true` | boolean | The MCP endpoint and OAuth server |
| `mcp.allowDynamicRegistration` | `true` | boolean | Dynamic client registration |
| `mcp.acceptClientMetadataDocuments` | `true` | boolean | Client ID metadata documents |
| `mcp.redirectHostAllowlist` | `[]` (any https host) | up to 200 hostnames | Redirect hosts for dynamic and metadata-document clients |
| `mcp.sessionIdleMinutes` | `30` | integer 5-1440 | Idle expiry of an MCP session |
| `mcp.askQuestionTimeoutSeconds` | `120` | integer 10-220 | Time limit of `ask_question` |
| `notifications.email.enabled` | unset | boolean | Email notification channel ([NOTIFICATIONS.md](NOTIFICATIONS.md)) |
| `notifications.sms.enabled` | unset | boolean | SMS notification channel |

Administration > AI clients (MCP) edits the `mcp` block ([MCP.md](MCP.md)).

### Data Agent answer-time guards (`dataAgent.guards`, epic #166)

The `dataAgent` block of system settings (`dataAgentSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) holds a `guards` object: one switch per answer-time guard. Every guard and every key has a default, so stored settings without `guards` keep working. The agent service reads the block on each question and passes it to the graph (`DataAgentGraphDeps.guards`; `DEFAULT_GUARD_SETTINGS` when absent).

| Key | Default | Issue | Effect |
|-----|---------|-------|--------|
| `guards.conceptCoverage.enabled` | `true` | DA3.1, #168 | Check that every concept the question names is covered before answering |
| `guards.conceptCoverage.lookAgain.enabled` | `true` | #852 | Run grounding once more on the missing phrases before refusing |
| `guards.ambiguousDate.enabled` | `true` | #147 | Ask which date field to use when several could apply |
| `guards.competingMeasures.enabled` | `false` | #853 | Ask which dataset to use when several hold the measure of the question |
| `guards.emptyResultProbe.enabled` | `true` | DA3.2, #169 | On an empty result, probe the filters to say which one removed every row |
| `guards.emptyResultProbe.maxFilters` | `4` (1-10) | DA3.2, #169 | Most filters the probe checks |
| `guards.requirementsCheck.enabled` | `false` | DA3.3, #170 | Check the answer meets the question's stated requirements |
| `guards.answerNumbers.enabled` | `false` | DA3.4, #171 | Check the numbers in the answer come from the result rows |
| `guards.information.enabled` | `true` | DA3.6, #173 | Answer metadata questions from the context pack |
| `guards.metricConformance.enabled` | `true` | DA4.4, #337 | Detect a pack metric the query names but does not apply as defined (no model call, no change to the SQL) |
| `guards.metricConformance.repair` | `false` | DA4.4, #337 | Send such a query back once with the definition, through the single repair of `runValidatedQuery` |
| `guards.sourceChanges.enabled` | `false` | OD.17, #585 | Refuse, with the reason, a question that needs an element the Ontology Doctor reports as broken |
| `guards.sourceChanges.maxAgeHours` | `48` (1-720) | OD.17, #585 | Oldest check-up the guard uses |
| `guards.datasetsOnly.enabled` | `true` | #736 | Refuse agent SQL that reads anything but the datasets of the semantic model |
| `guards.periodCoverage.enabled` | `true` | #855 | Compare the period of a question with the dates the data has, and say so when it has nothing for it |
| `guards.partialAnswer.mode` | `observe` (`off`, `observe`, `on`) | BF.6, #1233 | What happens when an attribute the question needs is in the business model and has no data |

What each key does:

| Key | When on | When off |
|-----|---------|----------|
| `conceptCoverage.enabled` | Router and Planner list the concepts of the question; a missing measure or entity ends in a code-written "cannot answer" with `missingConcepts`, and the model is told not to ask about missing data. No extra LLM call. Records `routing.conceptCoverage`. | Previous schemas and prompts, no check. |
| `conceptCoverage.lookAgain.enabled` | When a measure or entity is missing, grounding runs once more on the missing phrases alone. If it finds them all, their datasets join the context pack and the Planner answers with it; if not, the refusal stands. One extra grounding pass, no extra LLM call unless the data is found. Records `routing.conceptCoverage.retried`. Has no effect while `conceptCoverage.enabled` is off. | A missing measure or entity is refused at once. |
| `ambiguousDate.enabled` | A question with a time grouping or filter and two or more candidate date fields (or two declared joins between the same datasets) gets one clarification. Checked on the simple query, or on the plan before SQL is written (#853), also with `fastPath.enabled` off; the Planner prompt has the rule too. Records `routing.ambiguousDate`. | No check and no rule in the Planner prompt, no `routing.ambiguousDate`. |
| `competingMeasures.enabled` | A measure that fields of two or more datasets match, and that no metric, word of the question, preference or previous answer decides, gets one clarification with a choice per dataset; at the clarification round limit, and in Deep research, the answer states its choice as an assumption. No LLM call, no prompt change. Needs `conceptCoverage.enabled`: without it the outcome is `checked: false` with a caveat. Records `routing.competingMeasures`. Edited in Administration, Agent configuration. | The model chooses a dataset; nothing read, nothing recorded. |
| `emptyResultProbe.enabled` | After an empty result, each literal filter (up to `maxFilters`) is run alone; one repair call may fix a literal that matches nothing. Adds warehouse queries and at most one LLM call. Reads `dataAgent.valueIndex.denyPatterns`: a denied field shows no values. | No probe. |
| `emptyResultProbe.maxFilters` | Most filters probed per step, 1 to 10. | n/a |
| `requirementsCheck.enabled` | Explicit requirements (year, top N, order, ratio, ...) are extracted and checked in SQL; unmet ones feed the existing repair or regeneration and become caveats. No extra call. | Agent unchanged. |
| `answerNumbers.enabled` | Figures in the answer text are checked against the result rows; a failure costs one rewrite call, then a fallback table. | No check. |
| `information.enabled` | A question about what the data holds or means is answered from the context pack, with no query. | The route does not exist; today's routes, schema and prompts. |
| `metricConformance.enabled` | On a data answer, each pack metric the SQL names but computes differently from its definition adds the caveat "<metric> was not applied as defined" and the outcome `metadata.guards.metricConformance` (`{ checked, verbatim, adapted }`). An unparsed statement is `checked: false`, never a pass. Detection only: no model call, the SQL is unchanged, the prompt is unchanged. | Nothing recorded, no caveat. `metadata.evidence.metrics` still lists the metrics and their usage. |
| `metricConformance.repair` | Needs `enabled` too. A statement whose dry run passed but that names a metric without applying it is sent back once with the definitions, using the query's one repair; the original runs when the repair is unusable. Adds at most one LLM call per query and a caveat. | No repair. |
| `sourceChanges.enabled` | The latest completed Ontology Doctor check-up is read once per answer. A question whose plan or SQL needs an element of an open breaking finding (a source change, a broken model definition, or a relationship or metric that failed the full examination) ends in a code-written "cannot answer" with reason `source_changed`. Records `metadata.guards.sourceChanges`; no check-up, one that is too old, or a failed read is `checked: false` with a caveat, never a refusal. No LLM call, no prompt change. | Nothing read, nothing recorded. |
| `sourceChanges.maxAgeHours` | A check-up older than this is not used (`diagnosis_too_old`). The age is that of the check-up, also for results it kept from an earlier full examination. Set it above the time between check-ups (`ontologyDoctor.schedule`, daily by default). | n/a |
| `datasetsOnly.enabled` | Each statement of the agent is checked before it is sent: it may read the tables of the datasets, CTEs, derived tables and functions that only make rows. Another table, a system catalog or a function that reads data is refused by name and may be repaired once. Records `metadata.guards.datasetsOnly`; a statement whose names were read one way only is `checked: false` with a caveat. No LLM call, no prompt change. Edited in Administration, Agent configuration. | Agent SQL may read any table the login can read; nothing recorded. Verified queries, corrected SQL of answer reviews, own-ontology reference SQL and models with a query dataset stay checked ([DATA_AGENT.md](DATA_AGENT.md#20-datasets-only)). |
| `periodCoverage.enabled` | The date conditions of the SQL that ran are compared with the dates the data has. With nothing for the period, the answer starts with a sentence written in code that says so and names the covered dates; with a part of it, a caveat does. Records `metadata.periodCoverage`; what cannot be told is `inconclusive`. No LLM call; no SQL or result is changed. Edited in Administration, Agent configuration. | Nothing compared, nothing recorded. The prompts still hold today's date. |
| `partialAnswer.mode` | `observe`: the answer is the same; after it is stored, code records in `metadata.dataGaps` the business attributes and links the question needed that have no data. `on`: the Router and the Planner also mark each item as essential or not, and code decides: an extra column or filter that the business model defines without data is left out and said first, and every other attribute without data is refused, also one that code cannot name. A statement with a condition, a calculation, a cut or an order of a cut that the question does not give is refused, one without the period it asks for too, and so is a question with a value that may belong to the left-out attribute. It refuses many questions that the other modes answer. | `off`: the answer is the same and nothing is recorded. |

`partialAnswer.mode` **`on` is not measured** by a benchmark: it changes the prompts of every question, so it is an administrator's choice and never a default. The mode needs `conceptCoverage.enabled`; it is read at the start of each answer, so a change works from the next question, without a restart. It is edited at Administration > Agent configuration, and the audit row of the change (`system_settings:patch` or `system_settings:replace`) has `partialAnswerMode: { from, to }`. Details: [DATA_AGENT.md](DATA_AGENT.md#partial-answers-and-data-gaps).

`competingMeasures`, `requirementsCheck`, `answerNumbers`, `metricConformance.repair` and `sourceChanges` are **off** and stay off until the benchmark has measured them (false alarms, rewrites and fallbacks; `answerNumbers` also needs a manual review of 20 answers; `metricConformance.repair` changes answers). `metricConformance.enabled` is on: it only detects and states. `datasetsOnly.enabled` is on because it is a safety rule, checked in code with no model call; it refused none of the 277 reference statements of the built-in suites. `periodCoverage.enabled` is on because it only detects and states facts, in code. No run has been made yet (see [DATA_AGENT.md](DATA_AGENT.md#14-benchmark)), so the defaults of the other guards are proposals, not measured choices. A guard's behaviour is described in [DATA_AGENT.md](DATA_AGENT.md#answer-time-guards-epic-166). PATCH merges `guards` one guard at a time (`mergeGuardSettings`): `{ "dataAgent": { "guards": { "emptyResultProbe": { "maxFilters": 3 } } } }` changes `maxFilters` and keeps the stored `enabled` and every other guard.

### Evidence in the Explainer prompt (`dataAgent.evidence`, DA4.4)

| Key | Default | Issue | When on | When off |
|-----|---------|-------|---------|----------|
| `evidence.inPrompt` | `false` | DA4.4, #337 | The Explainer's data-answer prompt gains a "Definitions used" block: the name and expression of each pack metric the query used (from `evidence.metrics`), and the instruction to state a definition only from that block. With no metric used the prompt is unchanged. | The prompt is byte-identical to before (snapshot test `apps/api/src/data-agent/agent/__tests__/evidence-in-prompt-off.spec.ts`). |

The evidence receipt itself (`metadata.evidence`) is always built for a data answer; this switch only decides whether its metric definitions reach the prompt. It stays **off** until the benchmark has run with it (not run: no LLM key). PATCH merges the block: `{ "dataAgent": { "evidence": { "inPrompt": true } } }`. Behaviour: [DATA_AGENT.md](DATA_AGENT.md#evidence-receipt-da44-337).

### Suggested questions (`dataAgent.suggestions`, DA4.22)

| Key | Default | Issue | When on | When off |
|-----|---------|-------|---------|----------|
| `suggestions.enabled` | `true` | DA4.22, #356 | `GET /api/data-agent/ontologies/:id/starter-questions` returns up to 6 starter questions (active verified queries first, then "{metric} by {dimension}" templates), and a data answer stores up to 3 `metadata.followUps` (`drill`, `compare`, `detail`), all built in code. | The endpoint returns an empty list (still 409 for a switched-off ontology) and no `followUps` is stored. |

No model call and no prompt change, so answers are the same either way and no benchmark is needed. Fields that `valueIndex.denyPatterns` matches are never used as a suggestion's dimension or `detail` filter. PATCH merges the block: `{ "dataAgent": { "suggestions": { "enabled": false } } }`. Behaviour: [DATA_AGENT.md](DATA_AGENT.md#suggested-questions-da422-356).

### Question usage (`dataAgent.usage`, QU.3)

| Key | Default | Range | Issue | Meaning |
|-----|---------|-------|-------|---------|
| `usage.enabled` | `true` | boolean | QU.3, #1054 | Each answer that ends gets a usage record: the metrics, fields, datasets, concepts and joins it used, never a question, SQL or value. Off, nothing is recorded and stored records are kept. |
| `usage.retentionDays` | `0` | `0`, or 30-3650 (whole days) | QU.3, #1054 | Days records are kept. `0` keeps everything. Another value is refused (400). A daily job (05:30, #1055) deletes older records, whether or not `usage.enabled` is on, and [Rebuild usage](QUESTION-USAGE.md#rebuild) does not bring them back. |

An answer, its stored message and its timing are the same with the switch on or off: recording runs after the answer is stored, nobody waits for it, and a failure is one warning in the log. There is no model call. Recording does not depend on `diagnostics.enabled`, but showing usage does: `GET /api/data-agent/features` reports `usage: { enabled: true }` only when both are on. Edit them at **Administration** → **Answers** → **Settings** ("Record question usage", "Keep usage for"), or with `PATCH /api/system-settings`, which merges the block: `{ "dataAgent": { "usage": { "enabled": false } } }`. Behaviour: [QUESTION-USAGE.md](QUESTION-USAGE.md#recording).

### Answers, diagnostics downloads, feedback and history (`dataAgent.diagnostics`, `dataAgent.feedback`)

| Key | Default | Issue | When on | When off |
|-----|---------|-------|---------|----------|
| `diagnostics.enabled` | `true` | DIAG.3, #517; ANS.4, #975 | Answers for administrators and diagnostics downloads: the Answers routes and the administrator diagnostics routes work, the owner of a chat can download diagnostics, and `GET /api/data-agent/features` reports `diagnostics: { enabled: true }`. | Those routes answer 404 (a reviewer can still open one answer with feedback or a review), `features` reports `false`, and nothing stored is deleted. |
| `feedback.enabled` | `true` | ANS.4, #975; ANS.9, #980 | Chat answers offer Helpful, Not right and Request review (the owner of the chat only), and `features` reports `feedback: { enabled: true }`. | The chat shows no buttons, saving a rating is refused (403 `FEEDBACK_DISABLED`) and `features` reports `false`. Stored ratings are kept and shown, and their owner can still remove them. |

All of `dataAgent.diagnostics` and `dataAgent.feedback` is edited at Administration > Answers > Settings (ANS.9, #980; [ANSWERS.md](ANSWERS.md#settings)). `metadata.diagnostics` is recorded on each run whether `diagnostics.enabled` is on or off. PATCH merges the blocks: `{ "dataAgent": { "diagnostics": { "enabled": false } } }`. Behaviour: [ANSWERS.md](ANSWERS.md#settings-1) and [DATA_AGENT.md](DATA_AGENT.md#17-diagnostics).

| Key | Default | Range | Issue | Meaning |
|-----|---------|-------|-------|---------|
| `diagnostics.retentionDays` | `90` | `0`, or 7-3650 (whole days) | DIAG.5, #519 | A daily job deletes the LLM traces of Data Agent answers that are older than this. `0` keeps everything. Another value is refused (400). |

- **Deleted:** `llm_traces` rows with a `message_id` (web chat, MCP and benchmark trial answers), and `metadata.activity` of the same messages.
- **Kept:** the messages, the rest of their metadata (context, signals, checks, SQL), feedback, benchmark trial rows and scorecards. Traces of semantic model generation runs are never deleted by age; those of suggestions and drafts have their own setting, `semanticModel.traces.retentionDays`.
- **Exempt:** an answer whose review keeps its traces (`keep_traces`, DIAG2.3) until that is turned off or the review removed. Such an answer is also exempt from the history window of Answers.
- Retention runs whether `diagnostics.enabled` is on or off.
- It is also the history window of Answers: older answers leave the Answers screens and downloads ([ANSWERS.md](ANSWERS.md#settings-1)).
- No chat, message, rating or review is ever deleted by age.
- A change applies from the next run. Raising the value does not bring deleted traces back.
- PATCH merges the block: `{ "dataAgent": { "diagnostics": { "retentionDays": 180 } } }`. A stored block without the key uses 90. Details: [DATA_AGENT.md](DATA_AGENT.md#retention).

**Operator note.** Retention is on by default: after an upgrade, the first run deletes message traces older than 90 days. To keep them, set `retentionDays` to `0` before that run. The migration `20261222100000_add_llm_traces_created_at_index` creates its index with a plain `CREATE INDEX`. This blocks writes to `llm_traces` while the index builds, which can take a while on a large table. Plan the upgrade for a quiet time.

### Deep research (`dataAgent.research`, epic #333)

The caps of a Deep research run (`researchSettingsSchema`, added by DA4.8, #341). Every key has a default, so stored settings without `research` keep working; a value outside its range is refused (400). A run reads the block once at its start, so a change does not affect a running research run. Behaviour: [DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#6-settings). Deep research itself has no switch (#540): it is always available and chosen per question. A leftover `enabled` key in stored settings is ignored.

![Administration, Deep research limits](../ux/screenshots/web-admin-deep-research-desktop-dark.png)
*The Deep research card; the values shown are sample settings, not the defaults.*

The **Deep research** card in Administration (`/admin/settings/deep-research`; DRD.1, #447) edits this block: a field per cap with its range (out-of-range values are refused in the form), a group "Investigation" with a switch for `investigation.mode` and its three limits, and a save that sends `PATCH /api/system-settings` with `{ "dataAgent": { "research": { ... } } }` only. Viewing needs `system_settings:read`, saving `system_settings:write`.

| Key | Default | Range | Meaning |
|-----|---------|-------|---------|
| `research.maxSubQuestions` | `8` | 1-20 | Sub-questions per run, planned and added by reflection together |
| `research.maxQueries` | `20` | 1-100 | Warehouse and DuckDB statements per run |
| `research.maxLlmCalls` | `40` | 5-200 | Model calls per run, all phases |
| `research.maxConceptToolCalls` | `15` | 0-50 | Concept tool calls of the scope stage, shared by the four tools; 0 means scope uses only the starting concepts. Over it a tool returns "limit reached; write the brief with what you have" |
| `research.maxDurationSeconds` | `300` | 30-1800 | Wall time of scope and investigate; reaching it stops the model calls and statements in flight and ends the run with a partial report (#847). Corroboration and the report come after it; the report has at most 120 s, or `llm.callMaxSeconds` when that is less |
| `research.maxParallel` | `3` | 1-8 | Independent sub-questions run at once |
| `research.budgetUsd` | `2` | 0.05-100 | Spend cap per run, priced with `apps/api/src/llm/pricing.ts` |
| `research.intermediateRowCap` | `10000` | 100-50000 | Rows of a result that feeds another step (the warehouse aggregates first; it bounds what enters API memory). Over it the dependent step is refused with `input_truncated` and never combined (#345). For a semantic model with several connections it applies in **both** Standard and Deep research mode: each query read from one connection to be joined is cut at this cap, and a cut input refuses the answer ([DATA_AGENT.md](DATA_AGENT.md#18-answers-across-connections)). It is also the most rows one table of a dataset query over several connections may have, for every reader: the query test, checks, proofs, metric dry runs, the profile, the value index, the Ontology Doctor and the Data Agent. Over it nothing is joined and the outcome is `input_too_large`. The discovery service reads it and keeps it 30 seconds ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#several-connections-676)) |
| `research.investigation.mode` | `tools` | `pipeline`, `tools` | How a sub-question is investigated: with the agent searching again and probing (`tools`, the default since #970), or in one pass (`pipeline`, also the fallback) ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#11-investigation-loop-epic-844)) |
| `research.investigation.maxToolCallsPerSubQuestion` | `24` | 4-60 | Tool calls of one sub-question together |
| `research.investigation.maxProbesPerSubQuestion` | `10` | 0-30 | Probes of one sub-question; each also counts toward `maxQueries` |
| `research.investigation.probeRowCap` | `100` | 10-500 | Rows one probe returns to the model |

**Operator note.** The update to #970 changes a stored `research.investigation.mode` of `pipeline` to `tools`, once, by a migration; a `pipeline` chosen on purpose is switched too. To keep one pass per sub-question, switch off "Let the agent search again and probe" on the Deep research card after the update. A rollback does not reverse the change ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#the-default-mode)).

PATCH merges the block key by key, `investigation` too: `{ "dataAgent": { "research": { "maxConceptToolCalls": 5 } } }` changes that cap and keeps the others. Every cap is read once at the start of a research run (`research/budget.ts`, #348) and recorded at `metadata.research.limits`; `maxConceptToolCalls` also bounds the concept tools of the scope stage (#341). Defaults, as decided in #352: **every switch stays at its current default because its effect on answers is unmeasured** (`guards.metricConformance.repair` `false`, `evidence.inPrompt` `false`; `metricConformance.enabled` and `suggestions.enabled` `true` because neither changes a prompt or the SQL), and the caps are the design values above, not tuned. No paid benchmark has run ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#defaults-decided-in-352)).

### Activity and model call time limit (`dataAgent.activity`, `dataAgent.llm`, DA5.1, #471)

What the Data Agent shows while it works, and how long one model call may take. Every key has a default, so stored settings without these blocks keep working; PATCH merges key by key (`reasoningSummary` too). Behaviour: [DATA_AGENT.md](DATA_AGENT.md) section 11.

| Key | Default | Range | Meaning |
|-----|---------|-------|---------|
| `activity.enabled` | `true` | | `activity` events, streamed structured calls and `metadata.activity`. Off: no event, no streaming, calls made exactly as before |
| `activity.slowCallSeconds` | `30` | 5-600 | Silence of a model call after which `llm_slow` is sent (then again every period) |
| `activity.reasoningSummary.enabled` | `false` | | Ask the provider for a reasoning summary where it offers one ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#reasoning-summaries-and-the-call-time-limit-da51)): `llm_thinking` events and the trace's `reasoningSummary`. Off until its cost and latency are measured |
| `llm.callTimeoutSeconds` | `120` | 0, or 10-1800 | Longest silence of one Data Agent model call: the time since the last streamed fragment, or since the start. Passed to the provider client too; 0 means none. The last attempt past it fails the step (`llm_timeout`) |
| `llm.callMaxSeconds` | `300` | 0, or 30-3600 | DA6.2 (#846): longest time of one attempt of a model call in all, whether or not the reply keeps arriving; 0 means none. Then as above |
| `llm.degenerateOutputChars` | `4000` | 0, or 500-100000 | DA6.2 (#846): blank characters (spaces, tabs, line breaks) in a row in a streamed reply after which the attempt is stopped: the model no longer makes progress. 0 turns the check off. It needs `activity.enabled` for structured replies, which are streamed only then |
| `llm.maxOutputTokens` | `16000` | 0, or 1000-128000 | DA6.1 (#845): most output tokens of one Data Agent model call, the schema-only benchmark arm included. Reasoning tokens count as output tokens. 0 means none is set and the provider's maximum applies. A structured reply cut at it is asked for once more (`llm_retry`, `output_limit`). A model known to accept less gets its own maximum, and one with a [stated context window](LLM-PROVIDERS.md#stated-context-window-and-prices) at most a quarter of it (#1455); an Anthropic thinking budget raises the limit to the budget plus 4,000 ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#output-token-limit-da61)). An answer or report cut at it says "The answer was cut at the output limit." |

### Benchmarks settings (`benchmarks`, epic #237)

The optional `benchmarks` block of system settings (`benchmarksSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) configures the Benchmarks feature ([BENCHMARKS.md](BENCHMARKS.md) section 13). Every key has a default, so rows saved before the block existed still parse; an invalid stored block falls back to the defaults (`resolveBenchmarksSettings`). PATCH merges the block shallowly: a patch of one key keeps the others (`prices` is replaced as a whole).

| Key | Default | Bounds | Effect |
|-----|---------|--------|--------|
| `enabled` | `true` | boolean | Turns the feature off |
| `defaultTrials` | `3` | integer 1-10 | Trials per question and arm when a benchmark does not say |
| `defaultBudgetUsd` | `20` | 0-100000 | Spend cap proposed for a new benchmark |
| `trialTimeoutSeconds` | `180` | integer 10-3600 | Time allowed for one trial |
| `healthMaxErrorRate` | `0.05` | 0-1 | Share of errored trials above which a run is reported unhealthy |
| `maxArms` | `6` | integer 1-20 | Most arms (model or mode variants) in one benchmark |
| `prices` | none | up to 200 entries | Optional price overrides: `{ provider, model, inputPerMTok, cachedInputPerMTok?, outputPerMTok }`, USD per million tokens; prices stated on a [registered model](LLM-PROVIDERS.md#stated-context-window-and-prices), then the built-in price table, cover the rest. A model with none of the three has an unknown cost, never 0, and the budget does not count it |

Permissions `benchmarks:read` and `benchmarks:run` are Admin only; the environment variable `BENCHMARK_DB_NAME` (default `knecta_benchmark`) names the database of the built-in suite and is not a system setting.

### Password settings (`auth.password`, AUTH.8, epic #381)

The optional `auth` block of system settings (`authSettingsSchema` and `passwordSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) tunes email and password sign-in (epic #381 section 3.5). Every key has a default, so rows saved before the block existed still parse; an invalid stored `password` block falls back to the defaults (`resolveAuthSettings`, and `resolvePasswordSettings` for a whole stored settings value). `GET /api/system-settings` always returns the block filled with defaults. PATCH merges the `password` keys: a patch of one key keeps the others, and the merged value is validated against the bounds (400 when out of range).

| Key | Default | Bounds | Effect |
|-----|---------|--------|--------|
| `password.enabled` | `false` | boolean | Email and password sign-in. Changed only by the super administrator through `PUT /api/admin/auth/password-sign-in`; forced on in effect without a single sign-on provider |
| `password.minLength` | `12` | integer 8-128 | Shortest password accepted (the hard maximum is 128) |
| `password.blockCommon` | `true` | boolean | Refuse passwords on the bundled common-password list |
| `password.lockoutThreshold` | `5` | integer 3-20 | Failed sign-ins in a row that lock the account |
| `password.lockoutMinutes` | `15` | integer 1-1440 | How long a locked account stays locked |

```json
{ "auth": { "password": { "minLength": 14 } } }
```

The password policy and the lockout read the block through `PasswordSettingsService.get()` (`apps/api/src/auth/password/password-settings.service.ts`), on every call, so a change applies at once. There is no composition rule and no email setting: Knecta sends no email. Google and Microsoft are switched on by environment variables because they need secrets.

`password.enabled` is the exception to the generic routes: `PUT` and `PATCH /api/system-settings` refuse a value that differs from the stored one with 400 `USE_SIGN_IN_METHOD_ROUTE`, and keep the stored value when it is absent or equal. It is written by the sign-in method route and by the first-administrator bootstrap, and audited as `auth.password_sign_in_switched` (`{ enabled, previous }`). See [SECURITY-ARCHITECTURE.md](../SECURITY-ARCHITECTURE.md), "The password switch".

### Ontology Doctor (`ontologyDoctor`, epic #565)

The optional `ontologyDoctor` block of system settings (`ontologyDoctorSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) holds the switches and limits of the Ontology Doctor, which checks an ontology against its warehouse, semantic model, business ontology and verified queries ([design record](../research/ontology-doctor.md), section 6.11). The quick check-up uses `enabled`, `quick.timeoutSeconds`, `quick.maxQueryDatasets`, `full.concurrency` (for datasets from a query), `retention.runsPerOntology` and `renameSuggestion.enabled`; the scheduler uses the `schedule` keys ([specification](ONTOLOGY-DOCTOR.md), section 11.1); a full examination uses the `full` keys. An administrator edits the block in Administration > Ontology Doctor (`/admin/settings/ontology-doctor`).

![Administration, Ontology Doctor settings](../ux/screenshots/web-admin-ontology-doctor-desktop-dark.png)
*Switches, schedule, limits, and the source-changes guard of the Data Agent.*

| Key | Default | Range | Meaning |
|-----|---------|-------|---------|
| `enabled` | `true` | boolean | The Doctor as a whole; off, no check-up can be started, by a person, the schedule or a change |
| `schedule.enabled` | `true` | boolean | Scheduled check-ups; off, check-ups after a change still run |
| `schedule.quickTime` | `"06:00"` | `HH:mm`, 00:00-23:59 | Time of the daily quick check-up, in `quickTimeZone` |
| `schedule.quickTimeZone` | `"UTC"` | IANA id or `UTC` | Zone of the quick check-up |
| `schedule.fullWeekday` | `0` | integer 0-6, 0 is Sunday | Day of the weekly full examination, a weekday in `fullTimeZone` |
| `schedule.fullTime` | `"02:00"` | `HH:mm` | Time of the full examination on that day, in `fullTimeZone` |
| `schedule.fullTimeZone` | `"UTC"` | IANA id or `UTC` | Zone of the full examination |
| `schedule.quickChangedByUserId`, `quickChangedAt`, `fullChangedByUserId`, `fullChangedAt` | absent | written by the server only | Who last changed the time, weekday or zone of that schedule, and when; a client's values are dropped |
| `quick.timeoutSeconds` | `120` | integer 30-900 | Time limit of one quick check-up |
| `quick.maxQueryDatasets` | `50` | integer 1-500 | Most datasets from a query that one check-up runs with zero rows, and that a full examination proves keys for; the rest is reported as not checked (#675) |
| `full.timeoutSeconds` | `900` | integer 60-7200 | Time limit of one full examination |
| `full.maxRelationships` | `200` | integer 1-2000 | Most relationships one full examination proves |
| `full.maxMetrics` | `200` | integer 1-2000 | Most metrics one full examination dry-runs |
| `full.maxVerifiedQueries` | `200` | integer 1-2000 | Most verified queries one full examination dry-runs |
| `full.concurrency` | `2` | integer 1-8 | Warehouse checks run at once in a full examination; also query datasets read at once in any check-up |
| `full.orphanWarnPercent` | `1` | 0.1-50 (percent) | Share of from-side rows with no match at or above which a relationship is reported |
| `retention.runsPerOntology` | `200` | integer 10-5000 | Check-ups kept per ontology; the latest completed full examination is always kept |
| `renameSuggestion.enabled` | `true` | boolean | Suggest the likely new name of a missing column |

- Every key has a default, so stored settings without the block keep working. `GET /api/system-settings` always returns the block filled with defaults; an invalid stored block is read as all defaults (`resolveOntologyDoctorSettings`).
- PATCH merges per sub-block (`mergeOntologyDoctorSettings`): a patch of one key keeps the other keys. A value outside its range is refused (400). As with the other optional blocks, a PUT that omits `ontologyDoctor` returns it to the defaults.
- The switches of one ontology (quick, full, on change, email) are not system settings: they are stored in the `ontology_doctor_schedules` table and changed with `PUT /api/ontologies/{id}/doctor/schedule`.
- Time zones of a write: a set schedule keeps its zone unless the write names one. A change of the time or weekday of a default schedule that names none gives it the writer's profile zone, else `UTC`. A PUT that sends `ontologyDoctor` gives an omitted time or weekday its default, but keeps the zone unless the rule above applies.
- The former keys `quickTimeUtc` and `fullTimeUtc` are no longer written, returned or accepted ([#1203](https://github.com/marinoscar/knecta/issues/1203)). In a request body they are ignored, so a `PUT` that sends only them gives the times their defaults. A stored block with only these keys is still read as that time in `UTC` (read only, no migration).
- Rollback limit: a build from before time zones ([#1181](https://github.com/marinoscar/knecta/issues/1181)) reads only the former keys, so it would use the default times.
- A changed schedule applies at the next tick, at most 15 minutes later. When the new time has already passed today in its zone and no quick check-up has run since, one starts at that tick.
- No new permission: the Doctor uses `ontologies:read` and `ontologies:write`.

```json
{ "ontologyDoctor": { "schedule": { "quickTime": "05:30", "quickTimeZone": "Europe/Madrid" }, "full": { "concurrency": 4 } } }
```

### API reference (`apiDocs`, #808)

The optional `apiDocs` block of system settings (`apiDocsSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) switches the API reference: the page at `/api/docs` with its files, and the OpenAPI document. An administrator changes it at Administration > API reference (`/admin/settings/api-reference`).

| Key | Default | Type | Effect |
|-----|---------|------|--------|
| `enabled` | `true` | boolean | Off, `/api/docs`, everything under it, `/api/docs-yaml` and `/api/openapi.json` answer 404 |

- A change applies at once in the API process that made it. Other processes follow within 5 seconds.
- A stored value that is invalid or cannot be read means off. This differs from the other blocks, which fall back to their defaults. The reference is public, so it is served only when the setting can be read. A row without the block means on.
- A PUT that leaves `apiDocs` out returns it to the default, which is on. Use PATCH to change other settings and keep the switch as it is.
- `GET /api/api-docs/status` returns `{ enabled }` to any signed-in user.

```json
{ "apiDocs": { "enabled": false } }
```

### Token budgets (`aiUsage`, #991)

The optional `aiUsage` block of system settings (`aiUsageSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) holds the default daily token cap, the warning level and how long usage is kept. What a cap does is in [AI-USAGE.md](AI-USAGE.md#daily-caps).

| Key | Default | Type and range | Effect |
|-----|---------|----------------|--------|
| `defaultDailyTokenCap` | `null` | `null`, or a whole number, 1,000 to 2,000,000,000 | Most tokens a UTC day for everyone without a cap of their own. `null`: no limit |
| `warnAtPercent` | `80` | whole number, 50 to 95 | Percent of the cap at which a person's budget is in the state `warning` |
| `retentionDays` | `365` | `0`, or 7 to 3650 | Days usage is kept. `0` keeps everything |

- **No cap is the default.** A row without the block, or without a key, reads the defaults above, so nobody is limited until an administrator sets a cap.
- The cap of one person is not a setting: it is `dailyTokenCap` of the user (`PATCH /api/users/:id`), and it wins over the default, also when it is larger.
- A changed cap applies at once.
- PATCH merges the block: a patch of one key keeps the others. `null` removes the default cap. A PUT that leaves `aiUsage` out returns it to the defaults.
- A stored block that is invalid falls back to the defaults as a whole.

```json
{ "aiUsage": { "defaultDailyTokenCap": 2000000 } }
```

#### Retention (`aiUsage.retentionDays`, #994)

A daily job (05:20, in the API process's time zone; `apps/api/src/ai-usage/retention/`) deletes the rows of the UTC days before today minus `retentionDays`.

- A row of the current UTC day is never deleted, so a run does not change what a person has used of today's budget.
- Without a stored value the job uses 365. When the settings cannot be read, or the stored value is not valid, nothing is deleted and a warning is logged.
- A change applies from the next run. Raising the value does not bring deleted rows back.
- One run deletes at most 1,000,000 rows, 5,000 per statement; the next run continues. A run that deleted rows writes the audit event `ai_usage.purged` (no actor; `cutoff`, `deleted`).

See [`AI-USAGE.md`](AI-USAGE.md), "Retention".

### Change history (`changeHistory`, #1171)

The optional `changeHistory` block of system settings (`changeHistorySettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) is for the [change history](CHANGE-HISTORY.md) of semantic models and business ontologies.

| Key | Default | Type and range | Effect |
|-----|---------|----------------|--------|
| `retentionDays` | `365` | `0`, or 30 to 3650 | Days a version is kept. `0` keeps everything |
| `fullCopyEvery` | `25` | whole number, 5 to 200 | A full copy is stored every this many versions. Fewer versions between copies: quicker to read, more storage |

- A daily job (05:40 UTC) deletes older versions. It never deletes the current version, a pinned one, one that an ontology was built from, one that connected a semantic model to an ontology, or the one before an import or a restore. See [`CHANGE-HISTORY.md`](CHANGE-HISTORY.md#retention).
- A changed `retentionDays` applies from the next run. Raising it does not bring deleted versions back.
- When the settings cannot be read, or the stored `retentionDays` is not valid, nothing is deleted and a warning is logged.
- A changed `fullCopyEvery` applies to new versions within a minute. When it cannot be read, the last value stays: a write never fails for it. Versions stored before stay readable.
- PATCH merges the block: a patch of one key keeps the other. A PUT that leaves `changeHistory` out returns it to the defaults.
- A stored block that is invalid falls back to the defaults as a whole, but for the daily job, which reads `retentionDays` as stored.

```json
{ "changeHistory": { "retentionDays": 730 } }
```

### Access switches (`access`, #1382)

The optional `access` block of system settings (`accessSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) holds two switches of [access control](ACCESS-CONTROL.md#14-switches).

| Key | Default | Type | Effect |
|-----|---------|------|--------|
| `publicChatLinks.enabled` | `false` | boolean | On, Contributors and administrators can make a public link to their own chats. Off, making one answers 403 `PUBLIC_LINKS_DISABLED` and existing links answer 410. Nothing is deleted ([rules](ACCESS-CONTROL.md#public-links)) |
| `contributorsCreateConnections` | `false` | boolean | On, Contributors create connections, test new settings and change the settings of their own connections, not those of a data import's connection. Off, only administrators do (403 `CONNECTION_CREATION_RESTRICTED`). Viewers never do. Importing a file is not affected |

**Before you turn on `contributorsCreateConnections`:** Knecta's server then opens connections to addresses that Contributors choose. Knecta does not check whether an address is inside your network. Limit what the server can reach with your firewall or network rules.

- **Upgrade:** the migration `20261230000000_access_switches` turns `publicChatLinks.enabled` on for a deployment that already has users. A new installation starts with both off.
- **At once:** both are read from the database each time they decide, never from a cache, so a change counts on every server.
- PATCH changes one switch and keeps the other. **A PUT that leaves out the block or a switch keeps the stored value**, unlike the other blocks.
- A stored block that is invalid means both are off. When the settings cannot be read, a link does not open and only administrators create connections.
- The audit row of a change (`system_settings:patch` or `system_settings:replace`) has `publicChatLinks: { from, to }` or `contributorsCreateConnections: { from, to }`, only for a switch that changed.
- There is no screen yet (ACC.10). No MCP tool reaches them.

```json
{ "access": { "publicChatLinks": { "enabled": true } } }
```

### LLM providers (`llm`, #1562)

The optional `llm` block of system settings (`llmSettingsSchema` in `apps/api/src/common/schemas/settings.schema.ts`) holds two switches. What they change is in [LLM-PROVIDERS.md](LLM-PROVIDERS.md#the-api-openai-is-called-through-1562) and, for Azure OpenAI, in [LLM-PROVIDERS.md](LLM-PROVIDERS.md#azure-openai).

| Key | Default | Type | Effect |
|-----|---------|------|--------|
| `openaiResponsesApi.enabled` | `true` | boolean | On, chat calls to OpenAI go to the Responses API. Off, they go through Chat Completions, as before #1562. Azure OpenAI and the other providers do not read it |
| `azureOpenaiResponsesApi.enabled` | `false` | boolean | On, chat calls to Azure OpenAI go to the Responses API at `<endpoint>/openai/v1`, whatever API version is saved (#1563). Off, they go to the deployment address with the saved API version, as before; web search and, where that version has the Responses API, function tools with a reasoning effort still use the Responses API |

- Administrators change them at Administration > LLM providers, in the section **OpenAI API**.
- **At once:** they are read from the database each time a model client is built, never from a cache, so a change counts on every server. A running answer or job keeps the clients it started with.
- PATCH merges the block. **A PUT that leaves out the block or a switch keeps the stored value**, so a choice is not undone silently.
- A stored block that is invalid means the defaults: the OpenAI switch on, the Azure OpenAI switch off.
- After an update, check the switches: a server of an older version that saves settings while old and new servers run side by side drops what it does not know (the whole block, or a version before #1563 the Azure OpenAI switch). A dropped switch is at its default again: on for OpenAI, off for Azure OpenAI.
- The audit row of a change (`system_settings:patch` or `system_settings:replace`) has `openaiResponsesApi: { from, to }` and `azureOpenaiResponsesApi: { from, to }`, each only when it changed.

```json
{ "llm": { "openaiResponsesApi": { "enabled": false }, "azureOpenaiResponsesApi": { "enabled": true } } }
```

### Audit Trail

All system settings modifications are logged to the `audit_events` table by `SystemSettingsService`:

- `system_settings:replace` (PUT): `meta.newValue`
- `system_settings:patch` (PATCH): `meta.changes` and `meta.resultingValue`
- `auth.password_sign_in_switched`: the password switch (see above)

Each event records the actor, `targetType: system_settings`, the row id and the time.

---

## RBAC Permissions

Defined in `apps/api/src/common/constants/roles.constants.ts`:

```typescript
export const PERMISSIONS = {
  USER_SETTINGS_READ: 'user_settings:read',
  USER_SETTINGS_WRITE: 'user_settings:write',
  SYSTEM_SETTINGS_READ: 'system_settings:read',
  SYSTEM_SETTINGS_WRITE: 'system_settings:write',
} as const;
```

### Permission Matrix

| Permission | Roles | Description |
|------------|-------|-------------|
| `user_settings:read` | Viewer, Contributor, Admin | View own user settings |
| `user_settings:write` | Viewer, Contributor, Admin | Modify own user settings |
| `system_settings:read` | Admin | View system settings |
| `system_settings:write` | Admin | Modify system settings |
| `benchmarks:read` | Admin | View benchmarks, suites and scorecards |
| `benchmarks:run` | Admin | Start and manage benchmarks and suites (spends LLM budget) |

**Notes**:
- All users (including Viewer) can manage their own settings
- Only Admins can access system settings
- System settings include sensitive configuration (web search switch, provider API settings)

---

## Database Schema

Located in `apps/api/prisma/schema.prisma`:

### UserSettings Model

```prisma
model UserSettings {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @unique @map("user_id") @db.Uuid
  value     Json     // JSONB
  version   Int      @default(1)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@map("user_settings")
}
```

**Field Definitions**:

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `id` | UUID | Primary key | Unique identifier |
| `userId` | UUID | Unique, Foreign key | References `users.id`, enforces one settings row per user |
| `value` | JSONB | Required | User settings object (validated against Zod schema) |
| `version` | Integer | Default 1 | Optimistic concurrency version counter |
| `updatedAt` | Timestamptz | Auto-updated | Last modification timestamp |

**Cascade Deletion**: When a user is deleted, their settings are automatically deleted.

---

### SystemSettings Model

```prisma
model SystemSettings {
  id              String   @id @default(uuid()) @db.Uuid
  key             String   @unique
  value           Json     // JSONB
  version         Int      @default(1)
  updatedAt       DateTime @updatedAt @map("updated_at") @db.Timestamptz
  updatedByUserId String?  @map("updated_by_user_id") @db.Uuid

  // Relations
  updatedByUser User? @relation("SettingsUpdater", fields: [updatedByUserId], references: [id], onDelete: SetNull)

  @@map("system_settings")
}
```

**Field Definitions**:

| Field | Type | Constraints | Description |
|-------|------|-------------|-------------|
| `id` | UUID | Primary key | Unique identifier |
| `key` | String | Unique | Settings namespace (currently only 'global' used) |
| `value` | JSONB | Required | System settings object (validated against Zod schema) |
| `version` | Integer | Default 1 | Optimistic concurrency version counter |
| `updatedAt` | Timestamptz | Auto-updated | Last modification timestamp |
| `updatedByUserId` | UUID | Nullable, Foreign key | Last admin who modified settings (for audit trail) |

**Singleton Pattern**: Only one row with `key = 'global'` exists. Future enhancement could support multiple namespaces (e.g., `key = 'integration:salesforce'`).

---

### Users Table Extension

The `users` table includes a `display_name` column synced from user settings:

```prisma
model User {
  // ... existing fields
  displayName String? @map("display_name") @db.VarChar(100)

  // Relations
  userSettings UserSettings? @relation("UserSettings")
}
```

**Sync Logic**:
- When `userSettings.profile.displayName` is updated, `users.display_name` is updated
- Enables database-level queries on display name
- Settings remain source of truth for user preferences

---

## API Endpoints

All endpoints require authentication. User settings require user ownership, system settings require Admin role.

### User Settings Endpoints

#### 1. Get User Settings

```http
GET /api/user-settings
```

**Permission**: `user_settings:read` (own settings only)

**Response (200)**: the settings themselves with `updatedAt` and `version`, inside the standard `data` envelope:
```json
{
  "data": {
    "theme": "dark",
    "profile": {
      "displayName": "Alice Smith",
      "useProviderImage": false,
      "customImageUrl": "https://example.com/avatar.png"
    },
    "defaultModelId": "2f6c0f7e-0c3b-4c55-9b0e-6f1d2a7c9e10",
    "updatedAt": "2025-01-15T10:00:00Z",
    "version": 5
  }
}
```

**Note**: If no settings exist for user, creates default settings row automatically.

---

#### 2. Replace User Settings

```http
PUT /api/user-settings
```

**Permission**: `user_settings:write` (own settings only)

`PUT` does not read `If-Match`: it always writes and increments `version`.

**Request Body**:
```json
{
  "theme": "light",
  "profile": {
    "displayName": "Alice Johnson",
    "useProviderImage": true
  },
  "defaultModelId": "2f6c0f7e-0c3b-4c55-9b0e-6f1d2a7c9e10"
}
```

**Response (200)**: same shape as `GET`.

**Side Effects**:
- If `profile.displayName` is given, `users.display_name` is updated
- `version` incremented

---

#### 3. Partial Update User Settings

```http
PATCH /api/user-settings
If-Match: 6
```

**Permission**: `user_settings:write` (own settings only)

`If-Match` is optional; when sent and it differs from the stored version the answer is **409**.

**Request Body** (partial, only fields to change):
```json
{
  "profile": {
    "displayName": "Alice"
  }
}
```

**Response (200)**: same shape as `GET`, with the other fields kept.

---

### System Settings Endpoints

#### 4. Get System Settings

```http
GET /api/system-settings
```

**Permission**: `system_settings:read` (Admin only)

**Response (200)**: the top-level blocks, `updatedAt`, `updatedBy` (`{ id, email }` or `null`) and `version`, inside `data`:
```json
{
  "data": {
    "ui": { "allowUserThemeOverride": true },
    "features": { "webSearchEnabled": false },
    "agentConfigs": {
      "dataAgent": { "openai": { "model": "gpt-5.2", "reasoningLevel": "medium" } }
    },
    "mcp": { "enabled": true, "sessionIdleMinutes": 30 },
    "dataAgent": { "fastPath": { "enabled": true } },
    "updatedAt": "2025-01-15T14:00:00Z",
    "updatedBy": { "id": "admin-uuid", "email": "admin@example.com" },
    "version": 12
  }
}
```

(`mcp`, `dataAgent`, `benchmarks`, `auth`, `semanticModel`, `ontologyDoctor`, `apiDocs`, `aiUsage`, `changeHistory`, `access` and `llm` come back complete; the example is shortened.)

**Response (403)**: callers without the permission.

---

#### 5. Replace System Settings

```http
PUT /api/system-settings
```

**Permission**: `system_settings:write` (Admin only)

`PUT` does not read `If-Match`. `ui` and `features` are required; an omitted optional block returns to its defaults (`auth.password.enabled`, the `access` switches and the `llm` switches keep the stored value).

**Request Body**:
```json
{
  "ui": { "allowUserThemeOverride": false },
  "features": { "webSearchEnabled": true },
  "agentConfigs": {
    "dataAgent": { "openai": { "model": "gpt-5.2", "reasoningLevel": "high" } }
  }
}
```

**Response (200)**: same shape as `GET`.

**Side Effects**: audit event `system_settings:replace`, `updatedByUserId` set, `version` incremented.

---

#### 6. Partial Update System Settings

```http
PATCH /api/system-settings
If-Match: 13
```

**Permission**: `system_settings:write` (Admin only)

`If-Match` is optional; a stale version is **409**.

**Request Body** (partial):
```json
{
  "agentConfigs": {
    "dataAgent": { "anthropic": { "temperature": 0.6 } }
  }
}
```

**Response (200)**: same shape as `GET`. The provider's other fields are kept (provider objects are merged one level deep).

**Side Effects**: audit event `system_settings:patch`, `updatedByUserId` set, `version` incremented.

---

## Frontend Components

### User Settings Pages

`/settings` is a hub of cards (`apps/web/src/config/userSettingsSections.ts`): **Profile**, **Appearance**, **Sign-in and security**, **Access tokens**, **AI model** (with two or more models in `GET /api/llm/models`), **AI usage** and **Connected apps**. The settings object of this document is edited by three of them, each in its own page under `apps/web/src/pages/settings/` (`ProfileSettingsPage.tsx`, `AppearanceSettingsPage.tsx`, `AiModelSettingsPage.tsx`), sharing `UserSettingsFrame.tsx`, which uses `useUserSettings()`. A change is saved through the hook with `PATCH` and reported with a snackbar.

---

### Administration Pages

`/admin/settings` is the Administration hub (`apps/web/src/config/adminSections.ts`), with the groups **People & access**, **AI** and **Platform**. Pages that edit system settings share `SystemSettingsFrame.tsx` or use `useSystemSettings()` directly: **Agent configuration**, **Semantic models**, **Ontology Doctor**, **Value index**, **Deep research**, **Web search**, **Token budgets**, **AI clients (MCP)**, **Answers** (its Settings tab) and **Interface**. The password rules are on **Authentication**. Viewing needs `system_settings:read`, saving `system_settings:write`.

![The Administration hub with its cards](../ux/screenshots/web-admin-hub-desktop-dark.png)
*The Administration hub; the other cards are further down the page.*

---

### Theme Settings Component

**Location**: `apps/web/src/components/settings/ThemeSettings.tsx`

**Purpose**: Toggle button group for theme selection

**Features**:
- Three options: Light, Dark, System
- Icon + label for each option
- Updates `userSettings.theme`
- Immediately applies theme on selection (optimistic update)

**Example**:
```tsx
<ToggleButtonGroup
  value={theme}
  exclusive
  onChange={handleThemeChange}
>
  <ToggleButton value="light">
    <LightModeIcon /> Light
  </ToggleButton>
  <ToggleButton value="dark">
    <DarkModeIcon /> Dark
  </ToggleButton>
  <ToggleButton value="system">
    <SettingsBrightnessIcon /> System
  </ToggleButton>
</ToggleButtonGroup>
```

---

### Profile Settings Component

**Location**: `apps/web/src/components/settings/ProfileSettings.tsx`

**Purpose**: Display name and profile image configuration

**Features**:
- TextField for display name (max 100 chars)
- **Use provider profile image** switch; with it off, an image upload for a custom image
- Avatar preview showing current image

---

### Default Model Settings Component

**Location**: `apps/web/src/components/settings/DefaultModelSettings.tsx` (Settings → AI model, `/settings/ai-model`)

**Purpose**: The model a person's new questions start with

**Features**:
- One choice from the models of `GET /api/llm/models`, under one heading per provider, with their descriptions and "Default" on the platform's default
- Saved to `userSettings.defaultModelId` as soon as it is chosen
- The card is hidden from a person with fewer than two models
- Details: `docs/specs/LLM-PROVIDERS.md`, "Default Model of a Person"

---

### Web Search Settings Component

**Location**: `apps/web/src/components/admin/WebSearchSettingsForm.tsx`

**Purpose**: Allow or forbid web search by the Data Agent (Administration > AI > Web search, `/admin/settings/web-search`, `WebSearchSettingsPage.tsx`)

**Features**:
- One switch, **Allow web search**
- **Save Changes** sends `PATCH { features: { webSearchEnabled } }`; the server merges `features`, so other stored keys are kept

---

### Token Budgets Component

**Location**: `apps/web/src/components/admin/TokenBudgetsForm.tsx`

**Purpose**: Set the `aiUsage` group (Administration > AI > Token budgets, `/admin/settings/token-budgets`, `TokenBudgetsPage.tsx`; [`AI-USAGE.md`](AI-USAGE.md))

**Features**:
- **Default daily cap (tokens)**, **Warn people at (% of the cap)** and **Keep usage for (days)**. An empty default cap is saved as `null`: no limit
- A value outside its range shows the range under the field and keeps **Save Changes** off. The web keeps the limits in `apps/web/src/config/aiUsageLimits.ts`
- **Save Changes** sends `PATCH { aiUsage: { defaultDailyTokenCap, warnAtPercent, retentionDays } }`

---

### Change History Component

**Location**: `apps/web/src/components/admin/ChangeHistoryForm.tsx`

**Purpose**: Set the `changeHistory` group (Administration > Platform > Change history, `/admin/settings/change-history`, `ChangeHistoryPage.tsx`; [`CHANGE-HISTORY.md`](CHANGE-HISTORY.md))

**Features**:
- **Keep history for (days)** (0, which keeps everything, or 30 to 3,650) and **Full copy every (versions)** (5 to 200)
- A value outside its range shows the range under the field and keeps **Save Changes** off. The web keeps the limits in `apps/web/src/config/changeHistoryLimits.ts`
- **Save Changes** sends `PATCH { changeHistory: { retentionDays, fullCopyEvery } }`. A shorter history is confirmed first: older versions are deleted at the next daily run, and this cannot be undone
- **Stored today** shows the numbers of `GET /api/change-history/stats`. When they cannot be read, the page says so and the settings still work
- Without `system_settings:write` the fields are read-only

---

### Data Agent Settings Component

**Location**: `apps/web/src/components/admin/DataAgentSettings.tsx`

**Purpose**: Configure per-provider LLM settings for Data Agent

**Features**:
- One section per enabled LLM provider
- No model field: models are chosen under LLM providers (#1391)
- Temperature slider (0-2 with 0.1 step)
- Reasoning level select (None/Low/Medium/High for OpenAI and Azure; None/Adaptive/Custom Budget for Anthropic)
- **Advanced: per phase** overrides (`DataAgentPhaseSettings.tsx`)

The saved value is `agentConfigs.dataAgent`.

---

## Key Patterns

### 1. Zod Schema + Deep Partial

Settings use Zod for validation with deep partial updates:

```typescript
// Base schema: userSettingsSchema (see "User Settings" above)

// For PATCH endpoint, use deepPartial
export const userSettingsPatchSchema = userSettingsSchema.deepPartial();
```

**Why deepPartial?**
- Allows partial nested updates
- `{ profile: { displayName: 'Alice' } }` only updates displayName, preserves other profile fields
- Regular `partial()` would require sending entire `profile` object

---

### 2. Optimistic Concurrency with If-Match

Frontend sends current version in `If-Match` header:

```typescript
// In useUserSettings hook
const updateSettings = async (dto: Partial<UserSettings>, currentVersion: number) => {
  const response = await fetch('/api/user-settings', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'If-Match': String(currentVersion), // ← Version check
    },
    body: JSON.stringify(dto),
  });

  if (response.status === 409) {
    // Conflict: settings were modified by another request
    const latestSettings = await fetchSettings(); // Re-fetch
    throw new ConflictError('Settings have changed. Please review and try again.', latestSettings);
  }

  return response.json();
};
```

Backend checks version:

```typescript
// In UserSettingsService.update()
const requestVersion = parseInt(ifMatchHeader, 10);

if (existingSettings.version !== requestVersion) {
  throw new ConflictException('Settings version conflict. The settings have been modified by another request.');
}

// Update with version increment
await this.prisma.userSettings.update({
  where: { id: existingSettings.id },
  data: {
    value: mergedSettings,
    version: { increment: 1 },
  },
});
```

---

### 3. JSONB Merge Strategy

Settings service implements spread-based merge for nested objects:

```typescript
// In UserSettingsService.update()
private mergeSettings(existing: UserSettings, update: Partial<UserSettings>): UserSettings {
  return {
    ...existing,
    ...update,
    profile: {
      ...existing.profile,
      ...update.profile,
    },
  };
}
```

**Rules**:
- `undefined` = don't change (field not included in PATCH body)
- `null` = clear field, for `profile.customImageUrl` only

**Example**:
```typescript
// Existing
{
  theme: 'dark',
  profile: {
    displayName: 'Alice',
    useProviderImage: true,
  },
}

// PATCH body
{
  profile: {
    customImageUrl: 'https://example.com/avatar.png',
  },
}

// Merged result
{
  theme: 'dark',  // ← Preserved (undefined in PATCH)
  profile: {
    displayName: 'Alice',  // ← Preserved (undefined in PATCH)
    useProviderImage: true,  // ← Preserved (undefined in PATCH)
    customImageUrl: 'https://example.com/avatar.png',  // ← Added
  },
}
```

---

### 4. Display Name Sync

User settings service automatically syncs display name to users table:

```typescript
// In UserSettingsService.update()
async update(userId: string, dto: Partial<UserSettings>, ifMatchHeader?: string) {
  // ... version check and merge logic ...

  // Sync display name to users table
  if (dto.profile?.displayName !== undefined) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { displayName: dto.profile.displayName || null },
    });
  }

  // Update settings
  const updated = await this.prisma.userSettings.update({
    where: { userId },
    data: {
      value: mergedSettings,
      version: { increment: 1 },
    },
  });

  return updated;
}
```

**Why sync?**
- Display name is frequently accessed (user menus, chat headers, admin user tables)
- Storing in users table enables database-level queries (filter, sort)
- Settings remain source of truth (single write path)

---

### 5. Audit Logging for System Settings

System settings changes are audited as described under [Audit Trail](#audit-trail).

Audit events enable:
- Compliance tracking (who changed what and when)
- Rollback capability (can reconstruct previous state from audit log)
- Debugging (identify cause of unexpected behavior changes)

---

## File Inventory

### Backend Files

| File | Purpose |
|------|---------|
| `apps/api/src/settings/settings.module.ts` | NestJS module |
| `apps/api/src/settings/user-settings/` | Controller and service (GET/PUT/PATCH, display name sync) |
| `apps/api/src/settings/system-settings/` | Controller and service (GET/PUT/PATCH, audit) |
| `apps/api/src/settings/dto/` | Request and response DTOs |
| `apps/api/src/common/schemas/settings.schema.ts` | Stored shape, defaults and ranges |
| `apps/api/src/common/types/settings.types.ts` | Types and default settings |
| `apps/api/prisma/schema.prisma` | UserSettings and SystemSettings models |
| `apps/api/prisma/seed.ts` | Seeds permissions and the default settings row |

### Frontend Files

| File | Purpose |
|------|---------|
| `apps/web/src/config/userSettingsSections.ts`, `adminSections.ts` | Card declarations |
| `apps/web/src/pages/settings/` | User settings hub and card pages |
| `apps/web/src/pages/admin/` | Administration hub and card pages |
| `apps/web/src/components/settings/` | Theme, profile and default model components; page shell |
| `apps/web/src/components/admin/` | System settings forms |
| `apps/web/src/hooks/useUserSettings.ts`, `useSystemSettings.ts` | State and API calls |

### Test Files

| File | Purpose |
|------|---------|
| `apps/api/test/settings/user-settings.integration.spec.ts` | User settings API integration tests |
| `apps/api/test/settings/system-settings.integration.spec.ts` | System settings API integration tests |
| `apps/api/src/settings/**/*.spec.ts` | Service and DTO unit tests |
| `apps/web/src/__tests__/components/settings/`, `components/admin/` | Component tests |

---

## Testing

### Backend Integration Tests

#### User Settings Tests

File: `apps/api/test/settings/user-settings.integration.spec.ts`

**Coverage**:

**GET /api/user-settings**
- ✅ 401 if not authenticated
- ✅ Creates default settings on first access
- ✅ Returns existing settings
- ✅ Settings include version number

**PUT /api/user-settings**
- ✅ 401 if not authenticated
- ✅ Replaces settings
- ✅ Increments version
- ✅ Syncs displayName to users table
- ✅ 409 on version conflict
- ✅ 400 on validation error (invalid theme enum)

**PATCH /api/user-settings**
- ✅ 401 if not authenticated
- ✅ Partial update preserves other fields
- ✅ Nested partial update (profile.displayName only)
- ✅ 409 on version conflict
- ✅ Sync displayName on partial update

**Run**:
```bash
cd apps/api && npm test -- user-settings.integration
```

---

#### System Settings Tests

File: `apps/api/test/settings/system-settings.integration.spec.ts`

**Coverage**:

**GET /api/system-settings**
- ✅ 401 if not authenticated
- ✅ 403 for non-admin users
- ✅ Returns global settings for admin
- ✅ Creates default settings if missing

**PUT /api/system-settings**
- ✅ 401 if not authenticated
- ✅ 403 for non-admin users
- ✅ Replaces settings for admin
- ✅ Increments version
- ✅ Sets updatedByUserId
- ✅ Logs audit event
- ✅ 409 on version conflict
- ✅ 400 on validation error

**PATCH /api/system-settings**
- ✅ 401 if not authenticated
- ✅ 403 for non-admin users
- ✅ Partial update preserves other fields
- ✅ Nested partial update (features flag only)
- ✅ Nested partial update (dataAgent.openai.temperature only)
- ✅ 409 on version conflict
- ✅ Logs audit event

**Run**:
```bash
cd apps/api && npm test -- system-settings.integration
```

---

### Frontend Component Tests

#### ThemeSettings Tests

File: `apps/web/src/__tests__/components/settings/ThemeSettings.test.tsx`

**Coverage**:
- ✅ Renders toggle button group
- ✅ Shows current theme selected
- ✅ Calls onChange when theme clicked
- ✅ Displays icons for each theme

---

#### ProfileSettings Tests

File: `apps/web/src/__tests__/components/settings/ProfileSettings.test.tsx`

**Coverage**:
- ✅ Renders display name input
- ✅ Renders profile image radio group
- ✅ Disables custom URL when "Use provider image" selected
- ✅ Enables custom URL when "Custom image" selected
- ✅ Calls onChange when fields change
- ✅ Shows avatar preview

---

#### Web Search Page Tests

File: `apps/web/src/__tests__/pages/admin/SystemSettingsPages.test.tsx`

**Coverage**:
- ✅ Shows the stored value on the switch
- ✅ Saves `features.webSearchEnabled` with Save Changes

---

#### DataAgentSettings Tests

File: `apps/web/src/__tests__/components/admin/DataAgentSettings.test.tsx`

**Coverage**:
- ✅ Renders provider accordions
- ✅ Shows model select dropdown
- ✅ Shows temperature slider
- ✅ Shows reasoning level select (OpenAI)
- ✅ Shows reasoning mode select + budget input (Anthropic)
- ✅ Calls onChange when fields change
- ✅ Validates temperature range (0-2)
- ✅ Validates thinking budget range (1000-100000)

---

### Manual Testing Scenarios

1. **User Settings**:
   - Login as user
   - Navigate to `/settings`
   - Change theme → Verify UI updates immediately
   - Set display name → Save → Verify name appears in user menu
   - Upload custom avatar → Save → Verify image appears in header
   - With two or more models: Settings → AI model → choose one → Verify a new question names it in its box and in its answer

2. **System Settings**:
   - Login as admin
   - Navigate to `/admin/settings`
   - Open Web search → turn on Allow web search → Save Changes → Verify the chat offers web search
   - Configure OpenAI reasoning level to "high" → Create Data Agent chat → Verify LLM uses reasoning_effort=high
   - Configure Anthropic thinking budget to 4096 → Create Data Agent chat → Verify thinking budget applied

3. **Conflict Resolution**:
   - Open settings page in two browser tabs
   - Change theme in Tab 1 → Save
   - Change display name in Tab 2 → Save → Verify 409 conflict toast
   - Review changes → Retry → Verify successful save

---

## Configuration

### Environment Variables

No new environment variables required. Settings framework uses existing database configuration. The seed writes the default system settings row (`ui` and `features`) once and never overwrites an existing one.

### Database Migration

Run migration to create `user_settings` and `system_settings` tables:

```bash
cd apps/api && npm run prisma:migrate:dev
```

Or in production:

```bash
cd apps/api && npm run prisma:migrate
```

### Seed Permissions

Permissions are automatically seeded when running:

```bash
cd apps/api && npm run prisma:seed
```

This creates:
- `user_settings:read` → All roles (Viewer, Contributor, Admin)
- `user_settings:write` → All roles (Viewer, Contributor, Admin)
- `system_settings:read` → Admin only
- `system_settings:write` → Admin only

And creates default system settings row:

```typescript
await prisma.systemSettings.upsert({
  where: { key: 'global' },
  update: {},
  create: {
    key: 'global',
    value: {
      ui: { allowUserThemeOverride: true },
      features: {},
    },
    version: 1,
  },
});
```

---

## Summary

The Settings feature provides a production-ready, type-safe configuration framework with:

- **Flexible Schema**: JSONB storage enables schema evolution without migrations
- **Type Safety**: Zod validation + TypeScript types prevent invalid configurations
- **Concurrency Control**: Version-based optimistic locking prevents lost updates
- **Audit Trail**: System settings changes logged for compliance and debugging
- **Deep Partial Updates**: PATCH endpoints support nested object merging
- **User Preferences**: Theme, profile, and default AI model
- **Admin Control**: Web search, UI overrides, and Data Agent configuration
- **Data Integrity**: Display name synced between settings and users table

This specification serves as both documentation and a blueprint for extending the settings framework with new configuration options.
