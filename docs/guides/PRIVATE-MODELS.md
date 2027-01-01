# Models in your own network: administrator guide

Connect Knecta to a model server that you run yourself, so that questions, schema names and query results are sent to no outside AI service. The server must follow the OpenAI API format.

For developers: [the specification](../specs/LLM-PROVIDERS.md#openai-compatible-server) and [the API](../API.md#llm-providers). Testing models, sharing them and the default model: [AI models](AI-MODELS.md). The other providers: [AI providers](AI-PROVIDERS.md).

Only questions that run on a model of this server stay with it. A person who may use a model of another provider can choose it. To keep everything inside, offer no other model, and give no other provider to semantic model generation.

**Knecta does not ship a model server.** You run it, and you choose the model.

---

## What the server must support

| Request | Needed for |
|---|---|
| `POST <address>/chat/completions`, plain and streamed (`stream: true`) | Every answer |
| A structured reply: `response_format` with `json_schema`, or a forced tool call, or `response_format` with `json_object` | The Data Agent and semantic model generation |
| Function tools (`tools`, `tool_choice`) | Deep research, and switching a model on |
| `GET <address>/models` | Only the test without a model |

Only Chat Completions is used. The model also needs a context window that holds your schema: a question sends up to about 30,000 tokens of schema (`dataAgent.grounding.schemaTokenBudget`), and semantic model generation can send more. Knecta cannot know this window, nor a price: set both on the registered model, under **Advanced settings** of its dialog.

## Add the server

Add a provider of the type **OpenAI-compatible (your own server)** in **Administration > LLM Providers**.

| Setting | Meaning |
|---|---|
| Address (`baseUrl`) | The full address, for example `https://models.example.internal/v1`. It usually ends in `/v1`. No user name, password, `?` or `#` in it |
| API key (`apiKey`) | Optional. Sent as `Authorization: Bearer` |
| Headers (`headers`) | Optional, at most 10, for a gateway in front of the server. A header named `Authorization` replaces the API key. The values are kept like a key |
| Structured replies (`structuredOutput`) | `json_schema` (default), `tool` or `json_object`. The test proposes another one when yours does not work; **Use ...** in its result takes it over |
| Sends a reasoning effort (`sendsReasoningEffort`) | Off by default. Turn it on only when the server accepts `reasoning_effort` |
| Name of the output limit (`maxTokensField`) | `max_tokens` (default) or `max_completion_tokens` |

**The key and the headers go to the saved address only.** When you change the address, enter them again.

The address is called from the Knecta API container, not from your browser. `localhost` there is the container itself.

## Add its models

Press **Add model** in the provider's card and enter each name exactly as your server has it. A model can be switched on only after all three checks pass. Semantic model generation and suggestions on this provider use its default model, else its first model that is on, so add at least one.

## Test it

The test runs three checks. Without a model it only reads the list of models of the server.

| Message | What it means and what to do |
|---|---|
| No server answers at this address and port | Wrong port, the server is not running, or it listens on `127.0.0.1` only |
| The host name of the address was not found | The API container cannot resolve the name. Check the DNS of the container |
| The server cannot be reached from Knecta | A firewall or a missing route between the API container and the server |
| The certificate of the server is not trusted | See [Private certificates](#private-certificates) |
| The address does not answer as expected for its http:// or https:// | `https://` for a server without TLS, or the other way round |
| The address answers with a redirect | Redirects are not followed. Enter the final address, often `https://` in place of `http://` |
| This address is not allowed | A link-local address (`169.254.0.0/16`, `fe80::/10`), by number or by name. Cloud hosts serve their credentials there |
| HTTP 401 or 403 | Wrong or missing key or header |
| HTTP 404 | The address lacks `/v1`, or the name of the model is not exactly the server's |
| The address answers, but not in the OpenAI API format | Another service, or a sign-in page, answers there |
| Structured reply failed, "It works with …" | Choose the proposed way |
| Structured reply failed in every way | The model cannot be used for the Data Agent or semantic models. Choose another model |
| Function tools failed | A model cannot be switched on for the Data Agent without them: turn on tool calling at the server, or choose another model |
| A check is "skipped" | The test ran out of its 45 seconds. A model that is still loading is slow: test again |

The message holds the status and a reason in Knecta's words. What the server wrote is left out, because it can quote a key or a prompt. Look at the log of the server for it.

## Private certificates

When the certificate of the server comes from your own certificate authority, give the API container the certificate of that authority. **There is no switch that turns certificate checks off.**

1. Put the authority's certificate (PEM) on the Docker host, for example `/etc/knecta/company-ca.pem`.
2. Mount it into the API container, with a Compose file of your own:

   ```yaml
   # private-ca.compose.yml
   services:
     api:
       volumes:
         - /etc/knecta/company-ca.pem:/etc/ssl/private-ca/company-ca.pem:ro
   ```

3. Set the path **inside the container** in `.env`:

   ```bash
   NODE_EXTRA_CA_CERTS=/etc/ssl/private-ca/company-ca.pem
   ```

4. Create the container again with that file as one more `-f`, for example `docker compose -f base.compose.yml -f prod.compose.yml -f private-ca.compose.yml up -d api`. Node.js reads the variable only when it starts.

The authority is trusted in addition to the public ones. A file that cannot be read is only a warning in the log of the container, and the certificate stays "not trusted".

## Slow servers and long answers

A server of your own can be slower than an outside service. These limits (`PATCH /api/system-settings`, [all settings](../specs/SETTINGS.md)) end a call:

| Setting | Default | When to change it |
|---|---|---|
| `dataAgent.llm.callTimeoutSeconds` | 120 | **Raise** it when answers end with `llm_timeout` before any text comes: the longest silence of a call, reading a long prompt included |
| `dataAgent.llm.callMaxSeconds` | 300 | **Raise** it when text still arrives and the call is ended: the longest time of a call in all |
| `dataAgent.llm.maxOutputTokens` | 16000 | **Lower** it when the server refuses the request because the prompt and the output limit together are over the context window. First [state the context window](AI-MODELS.md#prices-and-context-window) on the model: the limit is then at most a quarter of it |
| `semanticModel.llm.maxOutputTokens` | 16000 | The same, for semantic models |
| `dataAgent.grounding.schemaTokenBudget` | 30000 | **Lower** it for a small context window. The agent then sees less of the schema at a time |
| `dataAgent.research.maxDurationSeconds`, `dataAgent.research.maxParallel` | 300, 3 | For Deep research: **raise** the time, **lower** the calls at once when the server takes few |

Suggestions and drafts on a semantic model run inside a request, which ends after 50 seconds. No setting changes that.

## Search by meaning is configured apart

This provider answers questions. The embeddings, which find data and concepts by meaning, are another service, and private embedding models are not supported yet.

- They use the environment variable `OPENAI_API_KEY`. **While it is set, questions and the names and descriptions of your data are sent to the public OpenAI address for embedding**, also when all answers come from your own server. To keep everything inside, leave it empty.
- Without it Knecta answers questions, but some things change:
  - Business search and the search for the right tables compare words instead of meaning. Good names, descriptions and synonyms matter more then.
  - An ontology build skips its two embedding steps.
  - **A verified query cannot be saved**: saving one embeds its question, and fails with "Could not embed the question".
  - The sample data is installed without its ontology and questions.

Web search in the Data Agent is not available with this provider.
