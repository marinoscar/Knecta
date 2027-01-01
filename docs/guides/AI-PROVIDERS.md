# AI providers: setup guide

Connect Knecta to the AI service that answers questions. This guide says what each provider needs, what to type, and what to do when a test fails.

- A **provider** is an address and a key. This guide covers providers.
- A **model** is one name at a provider, with a name people see. Adding models, sharing them, the default model and prices are in [AI models](AI-MODELS.md).

For developers: [the specification](../specs/LLM-PROVIDERS.md) and [the API](../API.md#llm-providers).

---

## Contents

- [The providers](#the-providers)
- [How a question reaches a provider](#how-a-question-reaches-a-provider)
- [Two ways to configure](#two-ways-to-configure)
- [OpenAI](#openai), [Anthropic](#anthropic), [Azure OpenAI](#azure-openai), [Snowflake Cortex](#snowflake-cortex), [Databricks](#databricks), [your own server](#your-own-server)
- [Search by meaning needs an OpenAI key](#search-by-meaning-needs-an-openai-key)
- [Test a provider](#test-a-provider)
- [What is sent to the provider](#what-is-sent-to-the-provider)
- [Troubleshooting](#troubleshooting)

## The providers

| Provider | Web search | Reasoning effort | Environment variables | Embeddings |
|---|---|---|---|---|
| OpenAI | Yes | Yes, for models that reason | Yes | Only through `OPENAI_API_KEY` ([below](#search-by-meaning-needs-an-openai-key)) |
| Anthropic | Yes | Yes, for models that support it | Yes | No |
| Azure OpenAI | Yes | Yes, for models that reason | Yes | No |
| Snowflake Cortex | No | Not sent | No | No |
| Databricks | No | Not sent | No | No |
| Your own server (OpenAI-compatible) | No | Only when you switch it on | No | No |

Web search is also a system setting, off by default: **Administration > Web search**. It needs a model on a provider that has it.

## How a question reaches a provider

```mermaid
flowchart LR
  Q[Question] --> M{Registered model<br/>for this question?}
  M -->|yes| P[Saved provider of that model]
  M -->|no| E[Environment variables,<br/>or a saved provider without models]
  P --> A[Provider API]
  E --> A
  Q -. search by meaning .-> K{OPENAI_API_KEY<br/>in the server environment?}
  K -->|yes| O[OpenAI embeddings]
  K -->|no| W[Matching by words only]
```

Search by meaning is separate from the model that answers. It uses the same route whichever provider you choose.

## Two ways to configure

**On the screen (recommended).** Open **Administration > LLM providers** (`/admin/settings/llm-providers`) and press **Add provider**. Only administrators can. Keys are stored encrypted, so `ENCRYPTION_KEY` must be set in the server environment.

1. Choose the **Provider type**.
2. Check the **Name**. It starts as the type's name and must be unique.
3. Fill in the fields of your provider (below).
4. Press **Test**.
5. Press **Add provider**.

Then add, test and switch on models: see [AI models](AI-MODELS.md#add-and-test-a-model).

![The LLM providers page with one card per provider and its models](../ux/screenshots/web-admin-llm-providers-desktop-dark.png)

*Sample data.*

**With environment variables.** OpenAI, Anthropic and Azure OpenAI can also be set in the server environment (`infra/compose/.env`). Restart the API container after a change.

| Provider | Variables |
|---|---|
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` (default `gpt-6.1-terra`) |
| Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` (default `claude-sonnet-5-6`) |
| Azure OpenAI | `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT` (all three), `AZURE_OPENAI_API_VERSION` (default `2024-02-01`) |

`LLM_DEFAULT_PROVIDER` (`openai`, `anthropic` or `azure`; default `openai`) says which one to use.

Rules for the environment route:

- The variables are a fallback. A saved provider takes the place of the variables of its type.
- Questions use a registered model when there is one. The variables answer only when there is none.
- A provider set only by variables does not appear on the LLM providers page. It has no model list, sharing or test button.
- If a key is already in the environment, a provider you add on a new installation does not become the default at once. Test its model, switch it on, and choose it as the default.

## OpenAI

**You need:** an OpenAI API key.

| Field | What to enter |
|---|---|
| API key | Your key. It is never shown again |
| Model for semantic models (optional) | A model name. Knecta generates semantic models with it. Empty means `gpt-6.1-terra`, or `OPENAI_MODEL` when it is set. A new provider also starts with this model in its list |

![The Add provider dialog filled for OpenAI](../ux/screenshots/web-admin-llm-provider-openai-desktop-dark.png)

*Sample data. The key is made up.*

Things to know:

- The default model is `gpt-6.1-terra`. An existing `.env` with `OPENAI_MODEL=gpt-4o` still wins over the default: change it (or remove the line) and restart the API container.
- `gpt-6.1-terra` is a reasoning model. Knecta sends it no temperature, and it uses more tokens than `gpt-4o`.
- A saved OpenAI provider always calls `api.openai.com`. For another address, use [your own server](#your-own-server).
- A saved OpenAI provider does **not** give search by meaning. See [below](#search-by-meaning-needs-an-openai-key).

### The Responses API switch

The providers page has a section **OpenAI API**.

| Switch | Default | When on | When to change it |
|---|---|---|---|
| Use the Responses API for OpenAI | On | Chat calls use the Responses API | Switch it off if calls to OpenAI fail. Web search and some other features still use the Responses API |
| Use the Responses API for Azure OpenAI | Off | Chat calls go to `<endpoint>/openai/v1`, and the saved API version is not used | Switch it on for newer deployments that need it. Then run **Test** |

The Responses API path has not been verified against a real OpenAI account, nor tested on a real Azure deployment.

The change applies to new questions and jobs. Older Azure models, such as GPT-4 and GPT-3.5, and some private or government endpoints may not work with the Azure switch on.

![The two Responses API switches under the providers](../ux/screenshots/web-admin-llm-openai-api-desktop-dark.png)

*Sample data.*

## Anthropic

**You need:** an Anthropic API key.

| Field | What to enter |
|---|---|
| API key | Your key |
| Model for semantic models (optional) | A Claude model name. Empty means `claude-sonnet-5-6` |

![The Add provider dialog filled for Anthropic, after a passed test](../ux/screenshots/web-admin-llm-provider-anthropic-desktop-dark.png)

*Sample data. The key and the test result are made up.*

### Claude models

- The default model is `claude-sonnet-5-6`.
- **Opus 5.6:** Anthropic requires 30-day data retention for it for most organizations ([migration guide](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide#data-retention)). Prompts can hold values from your warehouse. Decide this before you choose it. Knecta does not check it.
- Knecta was tried against the real Anthropic API with these models only:

| Model | Tried |
|---|---|
| `claude-sonnet-5-6`, `claude-haiku-4-5` | Plain and structured replies, tool use, streaming and more |
| `claude-sonnet-4-6`, `claude-sonnet-5`, `claude-opus-4-8` | Plain replies, structured replies and tool use |

- Other Claude models were not tried. Run **Test** before you use one. A full question run and an answer benchmark with Claude were not done.
- A retired or unknown model name fails with a message that says so (see [Troubleshooting](#troubleshooting)). Choose a current model.

## Azure OpenAI

**You need:** an Azure OpenAI resource, its endpoint address, a key and a deployment.

| Field | What to enter |
|---|---|
| API key | The key of the resource |
| Endpoint URL | The resource address, for example `https://sample.openai.azure.com`. Leave out a trailing `/` |
| Deployment name | The name of your deployment |
| API version (optional) | Empty means `2024-02-01` |
| Model behind the deployment (optional) | The model name, for example `gpt-4o`. It tells Knecta what the deployment can do. Leave it empty when the deployment has the name of its model |

![The Add provider dialog filled for Azure OpenAI](../ux/screenshots/web-admin-llm-provider-azure-desktop-dark.png)

*Sample data. The key is made up.*

Things to know:

- When you [add a model](AI-MODELS.md#add-and-test-a-model), enter the **deployment name**, not the model name.
- The API version is used only while the Azure Responses API switch is off.
- In environment variables there is no field for the model behind the deployment.

## Snowflake Cortex

**You need:** your Snowflake account identifier and a personal access token.

| Field | What to enter |
|---|---|
| Account identifier | `orgname-accountname`: the part of your account URL before `.snowflakecomputing.com` |
| Personal access token | A token from Snowflake |
| Model for semantic models (optional) | A Cortex model your account offers. Empty means `claude-3-7-sonnet` |

- Only the screen. There are no environment variables.
- The Knecta server must be able to reach `<account>.snowflakecomputing.com`.
- This provider is separate from a Snowflake data connection. A connection does not give you a provider, and the reverse.

## Databricks

**You need:** your workspace host, a personal access token and a model serving endpoint.

| Field | What to enter |
|---|---|
| Workspace host | For example `my-workspace.cloud.databricks.com`, **without** `https://` |
| Personal access token | A token of the workspace |
| Serving endpoint | The endpoint name. Knecta uses it as the model name. There is no default |

- Only the screen. There are no environment variables.
- Enter the host without `https://`. Knecta does not remove it for you.
- Reasoning effort settings are not sent to Databricks.

## Your own server

A model server in your own network that follows the OpenAI API format. Questions and results then stay away from outside AI services, with one exception: search by meaning.

Setup, required endpoints, certificates and time limits are in [Models in your own network](PRIVATE-MODELS.md).

## Search by meaning needs an OpenAI key

Knecta also finds tables, columns, business concepts and verified questions by meaning. It does this with OpenAI embeddings (`text-embedding-3-small`).

**Only the environment variable `OPENAI_API_KEY` gives it.** A saved OpenAI provider does not, even when it is the default. No other provider offers it.

To turn it on:

1. Set `OPENAI_API_KEY` in the server environment (`infra/compose/.env`).
2. Restart the API container.
3. For ontologies that were built without it, rebuild them.

While the key is set, the names and descriptions of your tables, columns, metrics, business concepts and verified questions, and people's questions, are sent to OpenAI. This also happens when another provider answers.

Without the key:

| Feature | What happens |
|---|---|
| Finding data for a question | By matching words only |
| Verified queries | Not used as examples in answers |
| Saving a verified query | Fails: "Could not embed the question; check the embedding provider and try again" |
| Building an ontology | The embedding step is skipped: "No embedding provider is set up: ask your administrator to add one, then rebuild." |
| Business search | Matches words only |
| Sample data | Installs without the ontology and its questions |
| Benchmark suite install | Fails with `embeddings_unavailable` |

## Test a provider

Press **Test** in the dialog, or the test button on the provider's card. A test calls the model, so it uses tokens.

| Check | What it asks | If it fails |
|---|---|---|
| Connection | A one-word reply | The provider does not work |
| Structured output | A reply in a fixed form | The Data Agent cannot use it |
| Tool calling | A call of a tool | Deep research cannot explore business concepts |

- Each check may take 30 seconds, and the whole test 45 seconds.
- The card shows **Passed**, **Partly passed** or **Failed**. Select it to see each check.
- A model has its own test. All three checks must pass before it can be switched on ([AI models](AI-MODELS.md#add-and-test-a-model)).
- After you change a provider's settings, its models need a new test.
- To change a setting later, leave the key field empty to keep the stored key. When you change the address, enter the key again.

![The details of a partly passed test](../ux/screenshots/web-admin-llm-provider-checks-desktop-dark.png)

*Sample data.*

## What is sent to the provider

Treat anything a question or a semantic model run reads as data that can reach the provider.

| When | What can be sent |
|---|---|
| A question | The question, earlier messages of the chat, table and column names and descriptions, metric formulas, business concepts, stored column values (value index), query results |
| Semantic model generation | Table and column names and types, profile figures, sample values of text columns with few distinct values, your notes and uploaded context files, and what is read from view definitions and SQL files |
| Suggestions and drafts | The part of the semantic model they work on, and its context |
| Web search (when on) | Search terms the model writes |
| A test | A short fixed question. No data of yours |
| Search by meaning | See [above](#search-by-meaning-needs-an-openai-key) |

Your provider's terms decide how long it keeps data. OpenAI describes this in [Data controls](https://developers.openai.com/api/docs/guides/your-data). For Anthropic Opus 5.6 see [above](#claude-models). For Azure, Snowflake and Databricks, check your agreement. To keep model calls inside your network, use [your own server](PRIVATE-MODELS.md).

Some [settings](../specs/SETTINGS.md) reduce what is sent, for example `semanticModel.profiling.maxSampleValues` (0 sends no sample values) and `dataAgent.valueIndex.enabled`.

## Troubleshooting

| Message | Meaning | What to do |
|---|---|---|
| "No AI provider is configured. The Data Agent needs one to answer questions." | There is no usable provider | Add one, or set the environment variables |
| `LLM_NOT_CONFIGURED` | Same, for a semantic model run or a draft | Same |
| "Another provider is already called ..." | The name is taken | Choose another name |
| "... API key not configured", "... not fully configured" | A field or variable is empty | Fill in every required field. For Azure, all three variables |
| "No reply within 30 seconds." | The provider was too slow | Check the address and the network from the API container, then test again |
| "Not run: the connection failed." | The first check failed, so the others were skipped | Fix the connection message |
| "The model did not reply in the requested structure." | The model cannot return a fixed form | Choose another model. For your own server, see the proposal in the result |
| "This model does not support function tools." or "The model did not call the tool it was asked to call." | No tool calling | Choose another model |
| "The reply was cut at 2000 output tokens before it was complete." | The test reply was too long | Try another model or a lower reasoning effort |
| "Anthropic does not offer the model \"...\": it is retired or its name is not known." | The model name is wrong or retired | Choose a current model |
| "The endpoint did not answer at its v1 address (/openai/v1/responses) ..." | Azure endpoint without the v1 address | Switch off the Azure Responses API |
| "The model must pass its test first." | A model was switched on without a passed test | Test it, then switch it on |
| "This is the default model. Choose another default model first." | You tried to switch off or delete the default | Choose another default first |
| "Too many model tests. Try again in a moment." | More than 10 model tests in a minute | Wait a minute |
| "The model of this question is switched off. No data was queried. ..." | The model was switched off after the question was sent | Choose another model |
| "The AI provider refused the key." | A semantic model run could not sign in | Check the key on the providers page |
| "The AI provider could not be reached or did not answer." | A semantic model run failed to get a reply | Test the provider, then try again |
| "Web search is on, but the provider of this model has no web search ..." | Snowflake, Databricks or your own server | Use a model of OpenAI, Anthropic or Azure OpenAI |
| "Web search is on, but the provider of this model refused it ..." | The account or model does not allow search | Check the account, or turn search off |

Provider error messages are shown with the key hidden.
