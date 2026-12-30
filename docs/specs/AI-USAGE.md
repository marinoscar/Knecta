# AI usage and token budgets

**Status:** Built. Epic [#984](https://github.com/marinoscar/knecta/issues/984).

The screenshots show the product with sample data. For how to use it, see the [administrator guide](../guides/AI-USAGE.md). The approved [design mocks](../ux/mocks/ai-usage/README.md) are kept as a record.

## What it is for

- **See** how many tokens the AI models used: by person, by feature, by model and by token type.
- **Limit** the tokens one person may use in a day.
- **Download** the figures as CSV or JSON.
- **Choose** how long the figures are kept.

**No cap is the default.** A new Knecta has no default cap and no person has a cap, so nobody is limited. A person is limited only after an administrator sets a cap for them or a default cap for everyone. Administrators are capped like anyone else.

The feature counts tokens only. No screen, file or route of this feature shows cost in money.

## Words

| Word | Meaning |
|---|---|
| Model call | One request to a chat model or to an embedding model |
| Usage row | One row of `ai_usage_events`: one model call, with its token counts and no content |
| Token type | Input, cached input, output, reasoning or embeddings. The five never overlap; their sum is the total |
| Feature | The part of Knecta that made the call (see [Features](#features)) |
| Daily cap | The most tokens a person may use in one UTC day. Empty means no limit |
| Default cap | The cap of everyone who has no cap of their own. Empty means no limit |
| Effective cap | The person's own cap; if empty, the default cap; if that is empty too, no limit |

## Who can do what

| Who | Can |
|---|---|
| Anyone signed in | See their own usage and their own cap: Settings → AI usage, `GET /api/ai-usage/me` |
| Admin, with `ai_usage:read` | See everyone's usage and download it: Administration → AI usage |
| Admin, with `users:write` | Set one person's daily cap, on Administration → Users |
| Admin, with `system_settings:write` | Set the default cap, the warning level and the retention, on Administration → Token budgets (`system_settings:read` to see them) |

- `ai_usage:read` is given to the Admin role only.
- A personal access token works on the read and export routes, as it does on the benchmark export.
- No MCP tool reads usage, exports it or changes a cap.

## The screens

The features and models in the screenshots are sample data: the real lists are in [Features](#features) and come from the usage rows.

### Administration → AI usage

A card in the **AI** group of Administration, at `/admin/settings/ai-usage`, shown with `ai_usage:read`.

![Administration, AI usage: filters and Export, totals, the token types, tokens per day, and the breakdowns by feature, by model and by person (sample data)](../ux/screenshots/web-admin-ai-usage-desktop-dark.png)

- **Filters:** From and To (UTC days, the last 30 days at first), Person, Feature, Model. They are kept in the address.
- **Tiles:** Total tokens (with the change against the period of the same length before); Model calls (with tokens per call); Active people (of all people with an account); At their cap today (with how many more are past the warning level).
- **Token types:** one tile each for Input, Cached input, Output, Reasoning and Embeddings, with its share of all tokens.
- **Tokens per day:** stacked bars, one colour per token type, with "Tokens per day as a table" under it.
- **By feature** and **By model:** one bar per row, largest first. Benchmarks is marked "not counted toward caps". A registered model is shown by its display name with its provider's name; any other by the recorded model name and provider. Two rows that would read the same also show the recorded name, or the provider, so no two models look alike. The Model filter lists recorded names.
- **By person:** calls, the five token types, the total, and today's use against the person's cap ("No limit" without one). A chip says "Near cap" or "Cap reached". A name opens that person's page.
- Calls of a deleted account, or that nobody started, are one row, "No person". The last row is everyone.
- An empty period shows "No AI usage in this period".

### The Export menu

![AI usage with the Export menu open (sample data)](../ux/screenshots/web-admin-ai-usage-export-desktop-dark.png)

- **Contents:** Daily totals per person; Daily totals with feature and model; Every model call.
- **Download as:** CSV or JSON.
- The file follows the filters. It holds token counts only: no prompt, no answer, no question.
- A file of every call holds at most the newest 100,000; the page then says how many there were.
- Every export is written to the audit log. At most 20 exports per person per minute.
- When the period is longer than the usage kept, the page says from which day the file starts.

### AI usage of one person

At `/admin/settings/ai-usage/users/:userId`, with the back link "← AI usage".

![AI usage of one person (sample data)](../ux/screenshots/web-admin-ai-usage-person-desktop-dark.png)

- Today's use against the cap, the days at the cap in the period, tokens per day (with the cap as a line when there is one), by feature and by model (named as above).
- The same Export menu, for this person only.
- **Set daily cap** opens the same dialog as the Users page (needs `users:write`).

### Administration → Users: the daily cap

![Users: setting one person's daily token cap (sample data)](../ux/screenshots/web-admin-users-token-cap-desktop-dark.png)

- A column **Daily token cap**: the person's own number, the default cap marked "(default)", or "No limit" when there is neither.
- A row-menu action **Set daily token cap**. The dialog has one field, "Tokens per day". Empty means no limit. A change takes effect at once.
- The dialog says how much the person used today and when the count starts again.
- Invitations (rows that are not users yet) have no cap action.
- With the field empty and a default cap set, the dialog says that the default cap applies. For a person who still has a cap of their own it reads the default from the system settings (`system_settings:read`).
- In the web: `apps/web/src/components/admin/UserList.tsx` and `users/DailyTokenCapDialog.tsx` (#995). The dialog saves by itself, so another page can open it.

### Administration → Token budgets

A second card in the **AI** group, at `/admin/settings/token-budgets`, shown with `system_settings:read`.

![Token budgets: the default daily cap, the warning level and the retention (sample data)](../ux/screenshots/web-admin-token-budgets-desktop-dark.png)

| Field | Setting | Default | Allowed |
|---|---|---|---|
| Default daily cap (tokens) | `aiUsage.defaultDailyTokenCap` | empty (no limit) | empty, or 1,000 to 2,000,000,000 |
| Warn people at (% of the cap) | `aiUsage.warnAtPercent` | 80 | 50 to 95 |
| Keep usage for (days) | `aiUsage.retentionDays` | 365 | 0 (keep everything), or 7 to 3650 |

In the web: `TokenBudgetsPage.tsx` and `TokenBudgetsForm.tsx` (#995). The web keeps these limits, which are the API's, once in `apps/web/src/config/aiUsageLimits.ts`.

### Settings → AI usage

A card in the **AI** group of a person's Settings, at `/settings/ai-usage`. Everyone has it.

![Settings, AI usage: a person's own use and cap (sample data)](../ux/screenshots/web-settings-ai-usage-desktop-dark.png)

- **Today:** use against the cap, what is left and when the count starts again. An alert shows near the cap and at it.
- Without a cap the page says "No daily limit" and shows no meter and no alert.
- **Period:** the last 7, 30 or 90 days, kept in the address: the token types, tokens per day, and by feature and by model (named as in Administration).
- A person sees only their own figures, and nobody else's: the page asks only for `GET /api/ai-usage/me`.

In the web: `AiUsageSettingsPage.tsx` (#997), from the parts in `apps/web/src/components/ai-usage/`.

### Reaching the cap

![The warning in the chat (sample data)](../ux/screenshots/web-chat-budget-warning-desktop-dark.png)

![The chat at the daily cap (sample data)](../ux/screenshots/web-chat-budget-reached-desktop-dark.png)

![Home at the daily cap (sample data)](../ux/screenshots/web-home-budget-reached-desktop-dark.png)

| Where | What happens |
|---|---|
| Chat and Home, past the warning level | A notice above the question box, once a day, that can be closed. Work goes on |
| Chat and Home, at the cap | The answer under way finishes. The question box is switched off, with the time the count starts again |
| Work in the background | The job stops at its next model call, with the reason `TOKEN_BUDGET_EXCEEDED`. It keeps what that kind of job already keeps when it stops. The person starts it again with the job's own retry action. It does not continue by itself |
| Starting a new job at the cap | Refused before it starts |
| CLI | Two lines: the figures, and when the count starts again. Exit code 1 ([Command line](#command-line)) |
| API | HTTP 429 with the code `TOKEN_BUDGET_EXCEEDED` |
| AI clients (MCP) | The tool answers with the error `budget_exceeded` and the time the count starts again |

A person without a cap sees none of this.

In the web app (`useAiBudget`, `apps/web/src/hooks/useAiBudget.ts`):

- The budget is read when a page with a question box opens, when an answer ends, after a refusal, and once when the count starts again. It is not polled. When it cannot be read, nothing is shown or switched off.
- The notice is `AiBudgetNotice` (`apps/web/src/components/ai-usage/`). It is on the chat, Home and the first-run view, and links to **Settings, AI usage**. A closed warning comes back on the next UTC day.
- At the cap the follow-up and starter questions are off too. A refused question goes back into the question box, with no error message.
- The cards of a semantic model run, of synonym suggestions, of an ontology build and of the sample data install say "Stopped" and why, in the warning tone. Their retry button is off, with the reason beside it, until the budget is open again.

## How usage is counted

### One row per model call

Every chat model call and every embedding call writes one usage row when it ends. The row is written where the model is built, so no feature can forget it:

- Chat models: `LlmService` attaches a recorder to every model it returns (`apps/api/src/llm/llm.service.ts`, `apps/api/src/ai-usage/ai-usage-callback.ts`). No chat model is built anywhere else.
- Embeddings: `EmbeddingService.getProvider` returns a provider that records each call (`apps/api/src/embedding/embedding.service.ts`).

A row holds: the time, the UTC day, the person (or none), the feature, the kind (`chat` or `embedding`), the provider, the model, the five token counts, the total, whether the row counts toward a cap, whether the counts were estimated, and the type and id of the thing it worked on (an answer, a run, a job). It never holds a prompt, an answer, a question, SQL or a data value.

### Token types

The counts are the ones the provider reports, split so that no token is counted twice:

| Token type | Taken from |
|---|---|
| Cached input | `usage_metadata.input_token_details.cache_read` (0 when not reported). For Anthropic, the count of its own reply |
| Input | `usage_metadata.input_tokens` minus cached input. Tokens written to a cache count as input |
| Reasoning | `usage_metadata.output_token_details.reasoning` (0 when not reported) |
| Output | `usage_metadata.output_tokens` minus reasoning |
| Embeddings | The tokens of an embedding call |
| Total | The sum of the five |

- When a call ends and its provider reported no usage, the row is estimated at 1 token per 4 characters and marked `estimated`.
- A call that fails or is stopped writes a row only when the provider had already reported usage for it. Nothing is estimated for it.
- Anthropic reports no reasoning count: its thinking is in the output tokens. So its calls have 0 reasoning tokens, and thinking counts as output.
- An embedding call uses the provider's own count when the response carries one, and the same estimate otherwise.
- Every attempt that reported usage is a row, retries included. A failed embedding request reported none, so it has no row.
- A row that cannot be written never fails the call: a warning with an error code is logged.

#### How the embedding count is read

- `EmbeddingService.getProvider` wraps the provider in a `RecordingEmbeddingProvider` (`apps/api/src/ai-usage/recording-embedding-provider.ts`). Its three ways to embed all pass `generateEmbeddingsWithUsage`, which gives the vectors and the token count, or `null` for the count when there is none. Getting a provider without a request records nothing.
- The count is `usage.total_tokens` of the response. The LangChain client (`OpenAIEmbeddings`) gives back the vectors only, so `OpenAIEmbeddingProvider` uses a subclass that reads the response where the client receives it (`embeddingWithRetry`). The requests, the batches and the retries are those of the client.
- `embedInBatches` sends one request per batch, so it writes one row per batch. The client itself splits a call of more than 512 texts; no caller sends that many, and such a call would be one row with the sum.
- Only `apps/api/src/embedding/` may name the client of an embedding provider (`apps/api/test/architecture/ai-usage-embeddings.spec.ts`).

### Who a call belongs to

- A call made inside a request belongs to the signed-in person.
- A call made by work in the background belongs to the person who started the work.
- A call made for an AI client (MCP) belongs to the person the client acts for.
- A call made by a benchmark belongs to the person who started the benchmark or the suite operation.
- Embedding calls have the context of the work that needs them:
  - An ontology build: the person who started it, `ontology_build`, source `ontology_build` with the id of the ontology (a build has no other id).
  - A projection of business concepts outside a build: the signed-in person of the request (`BusinessUsageInterceptor`, on every route of the business layer; the MCP tool `get_concept` for its person), `ontology_build`. Inside an answer the answer keeps it.
  - The question of an answer (grounding) and the business search of Deep research: the answer. The search route: the signed-in person, `business_search`.
  - The component checks of a benchmark suite, and an ontology that a benchmark job builds: `benchmarks`.
- A call nobody started (none exists today) has no person and the feature `unattributed`. It is counted in the totals and toward no cap.

The person, the feature and the source travel with the work in a context (`apps/api/src/ai-usage/ai-usage-context.ts`, an `AsyncLocalStorage`). The model itself knows none of them: one model can serve several phases.

- `startAiUsage` replaces the context. It stands at the top of a piece of work: a service method that a controller calls, or the work function of a background job (inside `JobRunner.start`, with `checkEachCall: true`).
- `withAiUsageDefault` sets a context only when there is none, so an outer one wins. `executeAgent` uses it: an answer that a benchmark asks for stays `benchmarks`. A generation run that is part of another job (`partOfJob`, a benchmark suite that generates its semantic model) uses it for the same reason.

| Work | Feature | Source |
|---|---|---|
| An answer, Standard or Deep research | `data_agent` or `deep_research` | `data_chat_message` |
| Generation or regeneration run | `semantic_model_generation` | `semantic_model_run` |
| Suggestions for an element or for fields of a dataset | `semantic_model_suggestions` | `semantic_model` |
| Bulk synonym job | `semantic_model_suggestions` | `semantic_model_suggestion_job` |
| Draft of an element or a dataset query | `semantic_model_drafts` | `semantic_model` |
| Domain suggestions | `domain_suggestions` | `semantic_model` or `ontology` |
| Install of the sample data: the ontology, then the verified questions | `ontology_build`, then `verified_queries` | `sample_data_install` |
| Provider test | `provider_test` | `llm_provider` |
| Benchmark trial, control arm included | `benchmarks` | `benchmark` |
| The developer benchmark runner | `benchmarks` | none |
| Suite operation: install, generated semantics, public pack | `benchmarks` | `benchmark_suite_job` |

### Features

| Code | Shown as | What it covers |
|---|---|---|
| `data_agent` | Data Agent | Answers in a chat, from Home and through MCP, with their grounding search |
| `deep_research` | Deep research | Deep research answers |
| `semantic_model_generation` | Semantic model generation | Generation runs |
| `semantic_model_suggestions` | Synonyms and descriptions | Suggestions for one element and the bulk job |
| `semantic_model_drafts` | Dataset and query drafts | Drafts of a dataset and of a dataset query |
| `domain_suggestions` | Domain suggestions | Domain suggestions for a semantic model and for an ontology |
| `ontology_build` | Ontology build | Embeddings of an ontology build and of the business concepts |
| `business_search` | Business search | The search over business concepts |
| `verified_queries` | Verified queries | The embedding of a verified query |
| `provider_test` | Provider test | "Test" on an LLM provider |
| `benchmarks` | Benchmarks | Everything a benchmark runs. Never counted toward a cap |
| `unattributed` | Other | A call with no known feature |

A new feature that calls a model adds its code here and in `apps/api/src/ai-usage/ai-usage-features.ts`. `apps/api/test/architecture/ai-usage-ledger.spec.ts` fails on a chat model built outside `apps/api/src/llm/`, on another writer of the table, and on a file that gets a chat model and is not listed there with its feature.

## Daily caps

- **Unit:** tokens. Every token type counts: input, cached input, output, reasoning and embeddings.
- **Day:** a UTC day. The count starts again at 12:00 AM UTC.
- **Effective cap:** the person's own cap; without one, the default cap; without that, no limit.
- **Check, interactive work:** once, when the work starts: an answer, a Deep research answer, a suggestion, a draft, a provider test. Work that started always finishes, so a person can pass their cap by the size of one answer.
- **Check, work in the background:** when the job starts, and again before each of its model calls. A model call is never cut off halfway.
- **A refused call uses no tokens** and writes no usage row.
- **Benchmarks** are never refused and never counted. They keep their own spend limit (`budgetUsd`, [`BENCHMARKS.md`](BENCHMARKS.md)).
- **Business concepts** are never refused: they can be read and edited at the cap. The embeddings a read or an edit makes on the side are counted.
- **Business search** at the cap makes no call and answers with `mode: "lexical"`, as it does when meaning search is unavailable.
- **Saving a verified query** is counted, not checked: its one embedding is a side effect of the save. The questions that an install of the sample data adds are checked, as work in the background.
- **Administrators** have no exemption.
- A change to a cap takes effect at the next model call.
- Retention never changes today's count.

The refusal:

```json
{
  "statusCode": 429,
  "code": "TOKEN_BUDGET_EXCEEDED",
  "message": "You reached today's AI budget. You can try again at 12:00 AM UTC.",
  "details": { "limit": 2000000, "used": 2000000, "resetsAt": "2026-12-26T00:00:00.000Z" }
}
```

The answer has a `Retry-After` header with the seconds until the count starts again.

**In the code:** `TokenBudgetService` (`apps/api/src/ai-usage/token-budget.service.ts`) reads a budget and refuses at the cap. Without a cap it does not read the usage rows. The rules are pure functions in `token-budget.ts` (`effectiveCap`, `budgetState`, `utcToday`, `nextUtcMidnight`, `tokenBudget`), so code that shows many people computes them the same way.

`TokenBudgetService` registers itself as the gate of the usage context when the application starts (`setAiBudgetGate`, `ai-usage-context.ts`), because the functions there have no dependency injection. A process without the service, such as the developer benchmark runner, refuses nothing.

| Function | What it does |
|---|---|
| `assertAiBudget(ctx)` | Refuses now. In every route that starts work in the background, an answer or an MCP question, before anything is created |
| `startAiUsage(ctx, fn)` | Refuses before `fn` starts, once. With `checkEachCall` it does not: the calls are checked instead |
| `assertAiBudgetForCall()` | Refuses a model call inside a `checkEachCall` context. Called by the recorder of chat models and by `RecordingEmbeddingProvider`, before the request is sent |
| `withAiUsageDefault(ctx, fn)` | Never refuses |

A context with `countOnly: true` is counted and never refused (`BusinessUsageInterceptor`, the search route, the MCP tool `get_concept`). A context that does not count (`benchmarks`, or no person) is never refused either.

Where a job that calls a model is refused before it starts:

| Route | Check | What stops it later |
|---|---|---|
| `POST /semantic-models/runs` | `SemanticRunJobs.start`, before the run is stored | `progress.errorCode` `TOKEN_BUDGET_EXCEEDED`; the run is `failed` and no model is saved |
| `POST /semantic-models/:id/runs` | `SemanticModelRegenerationService.createRun`, before the context of the request is saved | The same; the model is unchanged |
| `POST /semantic-models/:id/suggestions/synonyms` | `SynonymJobsService.start` | `progress.errorCode` `TOKEN_BUDGET_EXCEEDED`; the answered batches are kept |
| `POST /ontologies` | `OntologiesService.createInBackground` | The embedding step fails with `TOKEN_BUDGET_EXCEEDED`; the build is `partial`, the ontology `ready`; retry goes on from that step |
| `POST /ontologies/:id/rebuild` | `OntologiesService.rebuildInBackground` | The same |
| `POST /ontologies/:id/build/retry` | `OntologiesService.retryBuild` | The same |
| `PUT /ontologies/:id/semantic-model` | `OntologiesService.connectSemanticModel`, before the model is set | The same |
| `POST /sample-data/install` | `SampleDataService.install`, after its 409s and before the job is stored; only when the ontology or a question has to be embedded | `progress.errorCode` `TOKEN_BUDGET_EXCEEDED`; what was made stays, and another install goes on |
| `POST /data-agent/chats/:chatId/messages/:messageId/stream` | `AgentStreamController`, after the claim and before the stream opens; the message ends `failed` with `budget_exceeded` | Nothing: an answer that started finishes |
| MCP `ask_question` | `McpToolsService.askQuestion`, before the chat is created; the error is `budget_exceeded` | Nothing |

The routes of benchmarks and their suites are never refused. The jobs that call no model (value index refresh, Ontology Doctor, data imports, deletions, the removal of the sample data) have no check. A new job that calls a model calls `assertAiBudget` in its start and gives its work `checkEachCall: true`; code that turns model errors into another result lets `TokenBudgetExceededException` through.

## Data

### `ai_usage_events`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | Primary key |
| `occurred_at` | timestamptz | When the call ended |
| `usage_date` | date | The UTC day of `occurred_at` |
| `user_id` | uuid, null | The person; set to null when the person is deleted |
| `feature` | varchar(40) | A code of [Features](#features) |
| `kind` | varchar(10) | `chat` or `embedding` |
| `provider` | varchar(30) | |
| `model` | varchar(100) | |
| `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_tokens`, `embedding_tokens` | integer, default 0 | Never negative |
| `total_tokens` | integer | The sum of the five |
| `counts_toward_cap` | boolean | False for benchmarks and for rows without a person |
| `estimated` | boolean | True when the provider reported no usage |
| `source_type` | varchar(40), null | [Who a call belongs to](#who-a-call-belongs-to) lists them |
| `source_id` | uuid, null | Not a foreign key: the row outlives what it points to |

Indexes: `(user_id, usage_date)`, `(usage_date)`, `(occurred_at)`. Rows are only added, and deleted by the retention job.

### `users.daily_token_cap`

Integer, null. Null means the person has no cap of their own. A CHECK allows 1,000 to 2,000,000,000.

## API

All under `/api/ai-usage`, tag "AI usage". `from` and `to` are UTC days (`YYYY-MM-DD`), both included, at most 366 days in all; left out, they are the last 30 days.

| Route | Needs | Answers |
|---|---|---|
| `GET /api/ai-usage/summary?from&to&userId&feature&model` | `ai_usage:read` | Totals, the previous period's total, calls, active people, people with an active account, the five token types, per day, per feature, per model, and how many people are at their cap or past the warning today. With `userId`, also `person`: who it is, their budget and `daysAtCap` |
| `GET /api/ai-usage/users?from&to&feature&model&page&pageSize` | `ai_usage:read` | A page of people (25, at most 100), largest total first: calls, token types, total, today's use, the effective cap and its state. The calls without a person are one last item |
| `GET /api/ai-usage/export?from&to&userId&feature&model&detail&format` | `ai_usage:read` | A file. `detail`: `daily`, `daily_feature_model` or `calls`. `format`: `csv` or `json` |
| `GET /api/ai-usage/me?from&to&feature&model` | signed in | The caller's own summary and budget |
| `GET /api/ai-usage/users/:userId/budget` | `ai_usage:read` | One person's budget, in the same shape as `me/budget` |
| `GET /api/ai-usage/me/budget` | signed in | The caller's budget only: `limit`, `source` (`user`, `default` or `none`), `used`, `remaining`, `resetsAt`, `warnAtPercent`, `state` (`none`, `ok`, `warning` or `reached`) |
| `PATCH /api/users/:id` | `users:write` | Existing route; it gains `dailyTokenCap` (a whole number from 1,000 to 2,000,000,000, or null) |

The three settings are read and saved through the existing system settings routes (`aiUsage` group, [`SETTINGS.md`](SETTINGS.md)).

### The figures

`AiUsageStatsService` (`apps/api/src/ai-usage/ai-usage-stats.service.ts`) reads the ledger only. No figure is stored.

- The totals and the figures per day, feature and model come from one query, so they always agree. `byDay` has every day of the period, days without usage included.
- The period before has the same number of days and the same filters.
- `historyStartsOn` is the day of the oldest usage row in the ledger, when the period starts before it. It is the same day for everyone, in `me` too.
- Active people are those with a call that matches the filters. People at their cap or past the warning today, `today` in the list of people, and `daysAtCap` are not narrowed by `feature` or `model`.
- `daysAtCap` compares each day of the period with the cap of today.
- A list of people reads the settings and today's counts once and applies the rules of `token-budget.ts` to each person, so it shows what `users/:userId/budget` shows.
- `usageWhere` turns the filters into the condition on the rows, and `dto/ai-usage-query.dto.ts` holds the query rules. New routes over the ledger use both.

- **Names (#1395).** The ledger keeps the provider's type and the model's name there. When figures are read, `ModelNamesService` (`apps/api/src/llm/model-names.service.ts`) looks up the registered models of today, those that are off too: each item of `byModel` has `displayName` and `providerName` when exactly one matches the type and the name, else null, and always null for embeddings. Two providers of one type with a model of the same name are therefore not told apart. No stored row changes, and `byModel` is still grouped by type and name.

### The export file

| `detail` | One row per | Columns |
|---|---|---|
| `daily` | Person and day | `date`, `user_email`, `calls`, `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_tokens`, `embedding_tokens`, `total_tokens` |
| `daily_feature_model` | Person, day, feature, provider and model | The same, with `feature`, `provider` and `model` after `user_email`, and `model_display_name` and `provider_name` last |
| `calls` | Model call | `occurred_at`, `user_email`, `feature`, `kind`, `provider`, `model`, the five token columns, `total_tokens`, `counts_toward_cap`, `estimated`, `model_display_name`, `provider_name` |

- `daily` and `daily_feature_model` are ordered by date, then email (in the order of the bytes); `calls` newest first.
- `model_display_name` and `provider_name` are the names above, empty (`null` in JSON) when no registered model, or more than one, matches. They stand last, so a reader that goes by position still finds the older columns. `daily` has no model and is unchanged.
- A deleted person's rows, and calls nobody started, have an empty `user_email` (`null` in JSON). They come first in their day.
- `calls` holds at most 100,000 rows, the newest; the other two are never cut. Every file has the headers `X-AI-Usage-Count` (rows in the file), `X-AI-Usage-Total` (rows that matched) and `X-AI-Usage-Truncated` (`true` or `false`).
- JSON holds the same fields in camelCase in `rows`, with `from`, `to`, `detail`, `generatedAt`, `filters` (`userId`, `feature` and `model`, `null` when not set) and `truncated` before them.
- CSV cells are written with `csvCell` (`apps/api/src/common/utils/csv.ts`), as in the benchmark export, so a cell cannot be read as a formula. Lines end with CRLF.
- The file name is `knecta-ai-usage-<detail>-<from>-to-<to>.<csv|json>`.
- An unknown `userId` is a 404, as in `summary`.

**In the code:** `AiUsageExportService` (`apps/api/src/ai-usage/ai-usage-export.service.ts`) counts the rows, writes the audit row and then reads at most 5,000 rows at a time, each batch from the last row of the one before. A batch is read only when the client took the one before, and a client that leaves ends the reads. Calls that end after the export started are not in the file. When a read fails, the connection is broken off, so a short file never looks whole.

## Command line

| Command | Does |
|---|---|
| `app ai-usage me [--from --to --json]` | The caller's use today, cap, when the count starts again, totals by token type and top five features (`GET /api/ai-usage/me`) |
| `app ai-usage summary [--from --to --user --feature --model --json]` | The administrator's totals by token type, feature and model (by its display name when it is a registered one), and the first 25 people with today's use and cap (`GET /api/ai-usage/summary` and `/users`). With `--user`, that person's budget in place of the people |
| `app ai-usage export [--detail --format --out --force] [filters]` | Saves the export file, prints its path and number of rows, and says when it was cut |

- `--user` takes an id, or a whole email address, which is looked up with `GET /api/users?search=` (`users:read`). No match, or several, is an error; a near match is never taken.
- The CLI checks days, codes and, when both days are given, the length of the period before it asks the API. A new feature code is also added to `FEATURES` in `tools/app/src/commands/ai-usage.ts`; a CLI test compares the two lists.
- Without `ai_usage:read`, `summary` and `export` print the API's 403 sentence. With an email in `--user`, the lookup comes first, so the sentence can name `users:read`.

A command that the API refuses with `TOKEN_BUDGET_EXCEEDED` prints, in place of the code:

```
Daily AI budget reached (2,000,000 of 2,000,000 tokens).
You can try again at 12:00 AM UTC, in 2 h 14 min.
```

This is done once, in the CLI's API client (`tools/app/src/lib/api-client.ts`, text in `token-budget.ts`), so it covers every command, a download or a stream included. Today no command starts work that a cap refuses: the CLI has no command to ask a question or to start a generation, and benchmarks are never refused. Another 429 prints as before. Options and examples: `tools/app/README.md`, "AI usage".

## Retention

A job runs every night (05:20, in the API process's time zone; `apps/api/src/ai-usage/retention/`, #994). It deletes usage rows older than `aiUsage.retentionDays` days, in batches, and writes how many it deleted to the audit log (`ai_usage.purged`). With 0 it deletes nothing. It never deletes a row of the current UTC day.

- **Cut-off:** rows with a `usage_date` before today in UTC minus `retentionDays`. With 365, a row of 366 days ago is deleted and a row of 365 days ago is kept.
- **Today's rows** are protected twice: the shortest period is 7 days, and each delete also checks the day on the database's own clock. So a run never changes how much of today's budget a person has used.
- **The setting is read as stored.** Nothing stored means 365. When the settings cannot be read, or the stored value is not 0 or 7 to 3650, nothing is deleted and a warning is logged.
- **Batches:** 5,000 rows per statement, at most 200 statements per run (1,000,000 rows). The rest waits for the next night.
- **Audit:** one `ai_usage.purged` event per run that deleted something, with no actor and meta `{ cutoff, deleted }`; `cutoff` is a UTC day, and the rows of earlier days were deleted.
- An error is logged by class and code, and the run ends. The batches before it stay deleted and are audited.

## Audit and privacy

| Event | When | Meta |
|---|---|---|
| `ai_usage.exported` | An export | Detail, format, filters, row count |
| `ai_usage.purged` | A retention run that deleted something | Cut-off day, rows deleted |
| `user:update` (existing) | A person's cap changes | The new value |
| `system_settings:patch` (existing) | A setting changes | As today |

- A usage row, a log line and an audit row never hold a prompt, an answer, a question, SQL or a data value.
- A person's usage is shown to that person and to people with `ai_usage:read` only.
- Usage rows are kept apart from traces: deleting an answer, a run or its traces does not delete usage.

## Out of scope

- Cost in money, on any screen, in any file or route of this feature.
- Caps per role, per team, per feature or per model; weekly or monthly caps.
- A cap in a person's own time zone.
- A person with "no limit" while a default cap is set. The way to give one person more is a larger cap of their own.
- Continuing a stopped job automatically after the count starts again.
- Email or push notices about caps.
- Filling in usage from the time before this feature.
- Changing how benchmarks limit their spend.

## Decisions

| Decision | Reason | Decided by |
|---|---|---|
| The cap is in tokens, never in money | Prices change often and are hard to follow | Owner, 2026-12-25 |
| No cap is the default: a person is unlimited until a cap is set | Owner's choice | Owner, 2026-12-25 |
| Administrators are capped like anyone else | Owner's choice | Owner, 2026-12-25 |
| Usage has a retention setting (365 days at first, 0 keeps everything) | Owner asked for a setting; the values follow the trace retention settings | Owner, 2026-12-25; values proposed in the design |
| Administrators can download the figures | Owner's request | Owner, 2026-12-25 |
| A usage table of its own, not the traces | Traces have no person, hold prompts, miss cached, reasoning and embedding tokens, and are deleted with their answer or run | Design |
| An optional default cap for everyone, empty at first | One step to cap everyone; changes nothing until set | Design, shown in the approved mock |
| The cap is set on the Users page | People are managed there | Design, shown in the approved mock |
| The warning level is a setting (80) | Knecta's settings pages show limits with their ranges | Design, shown in the approved mock |
| Every token type counts toward the cap, cached input in full | One number to explain. **Not yet confirmed by the owner** | Design |
| The count starts again at 12:00 AM UTC | One clock for everyone, no time zone setting. **Not yet confirmed by the owner** | Design |
| A stopped job is retried by the person | No job continues by itself today. **Not yet confirmed by the owner** | Design |
| Benchmarks are counted in the statistics and never toward a cap | They are administrator work with their own limit | Design |
