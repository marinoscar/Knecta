# AI models: administrator guide

Choose which AI models answer questions, and who may use each one.

- A **provider** is an address and a key.
- A **model** is one name at a provider, with a name people see. People's questions run on models.

Semantic model generation and AI suggestions run on a provider, not on the model a person picks. They use the model named in the provider's settings; for a server of your own, its default model, else its first model that is on. The provider of the default model is the default provider.

For what each provider needs and how to set it up: [AI providers](AI-PROVIDERS.md). For developers: [the specification](../specs/LLM-PROVIDERS.md) and [the API](../API.md#llm-models). For a model server that you run yourself: [Models in your own network](PRIVATE-MODELS.md).

---

## Add a provider

Open **Administration > LLM providers** (`/admin/settings/llm-providers`) and press **Add provider**. The types are OpenAI, Anthropic, Azure OpenAI, Snowflake Cortex, Databricks and OpenAI-compatible (your own server). You can add several providers of one type, told apart by their names.

When the provider's settings name a model (a model, deployment or serving endpoint), that model is added to its list. On a new installation with no default model and no provider key in the environment, it is on and is the default at once. Otherwise it is off until you test it and switch it on.

![The LLM providers page, one card per provider with its models](../ux/screenshots/web-admin-llm-providers-desktop-dark.png)

*Sample data.*

## Add and test a model

1. In the provider's card, press **Add model**.
2. Enter the exact name at the provider (the deployment name for Azure OpenAI, the serving endpoint for Databricks). It cannot be changed later.
3. Enter the name people see, and a short description.
4. Press **Test**. Connection, structured output and tool calling must all pass before **Add model** is active.
5. Switch the model on in the list when it is to be used. If there is no default model yet, it is switched on and becomes the default when you add it.

![Adding a model after a passed test](../ux/screenshots/web-admin-llm-model-add-desktop-dark.png)

A test calls the model, so it uses tokens. It counts as [AI usage](AI-USAGE.md) and stops at your daily cap. Each person can run 10 model tests a minute.

A model needs a new test after its step settings or its provider's settings change. A model that is already on goes on working until then, but you cannot switch it on or make it the default.

## Who can use a model

| Model | Who can use it |
|---|---|
| The default model | Everyone |
| A new model | Administrators |
| A shared model | The people and groups it is shared with, and administrators |

A model must also be on, and so must its provider. The **Who can use it** column of the providers page shows **Everyone**, **Some people** or **Admins only**.

Only administrators change who can use a model.

1. Open **Administration > LLM providers**.
2. On the model's row, press **Who can use it** (the people icon), or the chip in the **Who can use it** column.
3. To add someone, search in **Person or group**, pick the name and press **Add**.
4. To give the model to everyone who can sign in, set **Everyone else** to **Can use**, and confirm with **Share with everyone**.
5. To stop sharing, press the cross beside a name, or set **Everyone else** to **No access**.
6. Press **Done**. Each change is saved as you make it.

![Who can use a model: a group, a person and no access for everyone else](../ux/screenshots/web-admin-llm-model-access-desktop-dark.png)

*Sample data.*

- **Administrators** can always use every model that is on. They do not need to be added.
- **The default model** is open to everyone. What you set for it has no effect until another model is the default. The dialog says so.
- A model that is off can be shared. It is used once it and its provider are on.

Create groups and set their members in **Administration > Groups** ([guide](ACCESS-CONTROL.md#create-groups)).

**Administration > Access review** lists every model with who can use it: set **Type** to **AI model**. A model has no owner, and the default model shows **Everyone**. **Manage > Share** opens the same dialog ([guide](ACCESS-CONTROL.md#see-who-can-reach-what)).

To automate sharing, use these routes. They need an administrator. A personal access token can read them but cannot change who has access.

| Request | What it does |
|---|---|
| `GET /api/llm/providers?scope=all` | Lists the models with their ids |
| `GET /api/access/subjects?q=<name>` | Finds the id of a person or a group |
| `GET /api/llm/models/{id}/access` | Shows who can use a model |
| `PUT /api/llm/models/{id}/access` | Shares it: `{ "subject": { "kind": "group", "id": "<id>" }, "level": "use" }`. `kind` can be `user`, `group` or `everyone` (no `id`) |
| `DELETE /api/llm/models/{id}/access/{grantId}` | Stops sharing |

More in [access control](../specs/ACCESS-CONTROL.md#llm-models).

## Choose the default model

The default model answers when a person chooses none. Press the star of a model that is on and tested, and confirm. There is exactly one default while any model is on.

Changing the default changes no sharing. People who could use the old default only because it was the default lose it. The question before the change says who keeps it.

![The question before the default model changes](../ux/screenshots/web-admin-llm-model-default-desktop-dark.png)

You cannot switch off or delete the default model or its provider. Choose another default first.

## Settings per step

One answer takes several steps, such as the router, the planner and writing SQL. In the model's dialog, **Step settings (optional)** lets a step use another model of the same provider, with its own effort and temperature. People still pick one model, and the steps follow what you set for it.

A step setting wins over the effort and temperature on **Administration > Agent configuration**. The models themselves are chosen only here.

![Step settings of a model](../ux/screenshots/web-admin-llm-model-steps-desktop-dark.png)

## Prices and context window

**Advanced settings (optional)** of a model holds its context window in tokens and its prices in US dollars per million tokens. Knecta has list prices for some OpenAI and Anthropic models. For any other model, and for a server of your own, state them here.

Semantic model generation and AI suggestions use a stated context window too. With it, Knecta knows how much of a model's context each call can take.

A stated context window also limits the length of an answer: Knecta never asks the model for more than a quarter of the window. A model with 16,384 tokens writes at most 4,096 in one call. Without this, many servers refuse the request. So state the window of a small model, and state it as the server is set up, not as the model was published.

A model without a price has the cost "Unknown", never zero. Knecta's [daily token caps](AI-USAGE.md) count tokens, not money.

## Compare models in a benchmark

A benchmark tells you which models are worth offering. It asks a set of questions with each model and grades the answers in code.

1. Open **Administration > Benchmarks** and start a new benchmark on an installed suite.
2. For each arm, choose a model. A model that is switched off can be measured, so test it before you offer it. A model whose provider is off cannot.
3. Read **Before you start**: trials, estimated spend and time.
4. Start it, then compare the arms.

**A benchmark spends tokens at your provider.** The spend budget cannot stop a model without a price. A price in the system setting `benchmarks.prices` wins over the one stated on the model.

A benchmark keeps the model's steps, context window and prices as they were at the start. A later change does not alter a finished run.

![A new benchmark, choosing among registered models](../ux/screenshots/web-benchmarks-new-models-desktop-dark.png)

The same from the command line: `app benchmarks run --arm "model:<name>"` ([CLI](../../tools/app/README.md)). More in [the benchmarks specification](../specs/BENCHMARKS.md).

## What a person sees

**With two or more models**, the question box shows the name of the model in use. The **+** button opens one menu with Standard or Deep research and the models, grouped by provider. A person can choose a model for each question.

![The list of models beside the plus menu](../ux/screenshots/web-ask-models-desktop-dark.png)

**With one model**, there is no model choice.

**Every answer names its model**, for everyone who can read the answer, shared chats included.

**Their own default:** **Settings > AI model** (shown with two or more models). A new chat starts with it.

![Settings, AI model](../ux/screenshots/web-settings-ai-model-desktop-dark.png)

## When a model is taken away

A model can be switched off, deleted or no longer shared with a person. Their next question is answered by another model they may use: their own default, else the platform's default. The chat says so.

![A chat that says a model is no longer available](../ux/screenshots/web-agent-model-removed-desktop-dark.png)

A person's lost default is reported once. If the model is switched on or shared again, it is their default again. A deleted model does not come back.

A model that fails (a wrong key, a server that is down) ends the question with an error. Knecta never sends the question to another model instead.
