# Use Knecta from ChatGPT, Claude and Microsoft Copilot

This guide shows how to connect an AI app to your Knecta workspace. The app signs in to Knecta with OAuth. Nobody copies a token. Knecta asks you what the app may do, and you can take it back at any time.

The technical details (endpoints, token claims, tool schemas) are in [specs/MCP.md](specs/MCP.md).

> **Status.** The vendor steps were written from each vendor's published documentation, read on **2026-12-13** (see [Sources](#sources)). Menus and labels change often. Where a step could not be confirmed from a primary source, it says **Check the vendor's current docs**. Live connection evidence (screenshots) is tracked in issue #103. What CI checks on every change is Knecta's side: see [What CI checks](#what-ci-checks).

## What the AI app can do

Once connected, the AI app can use six tools. All of them act as you, with your permissions. They reach only the ontologies shared with you. Any other ontology is not listed and answers `not_found`. If access is taken away, the app loses it at its next call.

| Tool | What it does, in plain words | Needs this permission |
|---|---|---|
| `list_ontologies` | Lists the ontologies (business data models) you can ask about. Ontologies switched off for the Data Agent are not listed. | See your ontologies |
| `get_ontology` | Shows one ontology: its datasets and how they relate. No data rows. | See your ontologies |
| `get_dataset_schema` | Shows the columns of one dataset: names, types, descriptions, and whether it is a table or built from a query (then the tables it reads, never the query). No sample values. | See your ontologies |
| `list_concepts` | Lists the business concepts of an ontology (Customer, Order, ...) with a one-line summary and data status. Filter by domain or name; results come in pages. | See your ontologies |
| `get_concept` | Shows one business concept: its description, attributes and relationships as plain sentences, rules and data status. | See your ontologies |
| `ask_question` | Asks the Knecta Data Agent a question in plain language. Returns an answer, charts and lineage. It creates a chat in your account. | Ask the Data Agent questions |

An ontology whose **Available in the Data Agent** switch is off (Ontologies page) is hidden from AI apps: it is not listed, and the other tools answer `not_found` for it, as for an id that does not exist. Switch it back on to use it again.

An ontology can also exist before there is any data for it (marked **Business only** in Knecta). It is listed with no datasets. The app can read its concepts and ask what they mean; a question about data gets `status: "cannot_answer"`. See the [business-first guide](guides/BUSINESS-FIRST-ONTOLOGY.md).

`ask_question` is the only tool that changes anything: it creates a chat. The chat name starts with the app's name, for example `[Claude] Top customers by revenue`. A question that takes too long returns a partial result (`status: "partial"`) with the chat id. The answer then appears in that chat. If the Data Agent needs more detail, the result has `status: "clarification_needed"` and a list of `clarificationQuestions`, each with a default assumption. If the ontology has no data for the question, the result has `status: "cannot_answer"`, the reason in the answer and as a code in `reason` (for example `no_matching_data`, `no_data_yet` when the business model defines the concept but no data is mapped to it yet, or `source_changed` when the question needs data that changed in the source or no longer works; an administrator can see that in the Ontology Doctor, `dataset_query_refused` when a dataset built from a query can no longer be read, `read_only` when the question asks to change, add or delete data, or `no_data_for_period` when the data has nothing for the period you asked about: `details` then has the period and the dates the data covers. "Last quarter" is always counted from today) and, when known, `missingConcepts` (the words in your question the data has nothing for). A question about what the data contains or means is answered with `status: "complete"` and no rows.

`ask_question` also takes an optional `model`: the name of an AI model you may use in Knecta, for example when you say "ask Knecta with the model Fast". Without it your default model answers (Settings), else the one your administrator chose. The result says which model answered. If you name one that is not available to you, or a name that two providers share, the app gets the names to choose from.

`ask_question` also takes an optional `mode`. `standard` (the default) answers in seconds. `deep_research` investigates the question in several checked queries and returns a `report` (unless an administrator switched it off on the Deep research card, the agent may also search the ontology again and look at small samples of the data before it answers each part): the answer, each finding with its status (`confirmed`, `inconclusive` or `not_answerable`) and evidence, and what could not be answered. It takes minutes. Knecta waits up to the research time limit plus one minute for the report (`dataAgent.research.maxDurationSeconds` + 60 s, at most 230 s, and never less than the ask-question timeout); a run that takes longer returns `status: "partial"` with the chat id, and the report appears in that chat. An app that gives a tool call less than 230 s stops waiting first; open the chat in Knecta to read the report. A Deep research clarification lists the possible readings of your question as `options`.

**Deep research cost.** Deep research is always available, and a connected AI client can choose it by itself for any question it asks. Each such question takes minutes and can spend up to `dataAgent.research.budgetUsd` (default USD 2) in model calls, and a client can ask many questions. The limits are your control: set the spend, time, query and model call caps on the **Deep research** card (Administration, AI). The spend cap cannot trip for a model with no known price; the other caps still apply.

## Before you start

1. **A public HTTPS address.** ChatGPT, Claude and Copilot call Knecta from their own servers, so Knecta must answer on the internet over `https://`. A server on `localhost` only works with Claude Code, which runs on your computer.
2. **`APP_URL` is exactly that address.** In `infra/compose/.env`, set `APP_URL=https://knecta.example.com` (no trailing slash, no path). Knecta uses it as the OAuth issuer. If it differs from the address people use, sign-in fails. Restart the API after you change it.
3. **MCP is switched on.** Sign in as an admin, open **Administration** → **AI clients (MCP)** → **Access**, and check **MCP enabled**. It is on by default.
4. **These addresses are reachable from the internet.** Do not put them behind a login, a VPN or a firewall rule that blocks the vendor:

   | Path | Used for |
   |---|---|
   | `/api/data-agent/mcp` | The MCP endpoint |
   | `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/data-agent/mcp` | Discovery |
   | `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` | Discovery |
   | `/api/oauth/authorize`, `/api/oauth/token`, `/api/oauth/revoke`, `/api/oauth/register` | OAuth |
   | `/oauth/consent` and `/oauth/error` | The pages you see |

   The bundled nginx already maps `/.well-known/*` to the API. If you use another proxy, keep that mapping. Answer the token endpoint directly: never redirect it with a 307.
5. **A Knecta account.** The app gets at most what your role allows and reaches only what is shared with you. All three roles, Viewer included, can ask questions.

### Preflight

Run these from a machine outside your network. Replace the address.

```bash
BASE=https://knecta.example.com

# 1. The MCP endpoint must answer 401 with a WWW-Authenticate header.
curl -si -X POST "$BASE/api/data-agent/mcp" | head -n 8

# 2. Protected resource metadata. "resource" must be $BASE/api/data-agent/mcp.
curl -s "$BASE/.well-known/oauth-protected-resource/api/data-agent/mcp"

# 3. Authorization server metadata. "issuer" must be exactly $BASE.
curl -s "$BASE/.well-known/oauth-authorization-server"
```

What a good answer looks like:

- Check 1: `HTTP/1.1 401` and a header like `WWW-Authenticate: Bearer resource_metadata="https://knecta.example.com/.well-known/oauth-protected-resource/api/data-agent/mcp", scope="ontologies:read data_agent:read data_agent:write"`.
- Check 2: JSON with `resource`, `authorization_servers` and `scopes_supported`.
- Check 3: JSON with `issuer`, `authorization_endpoint`, `token_endpoint` and `code_challenge_methods_supported: ["S256"]`.

If any check returns HTML or a 404, see [Troubleshooting](#troubleshooting).

## The consent page

Every app sends you to the same Knecta page. It shows:

- the **app name**;
- **Signed in as** your email address;
- **Will return to** the host the app will send your browser back to;
- the **permissions** the app asks for, each with a checkbox;
- **Allow** and **Deny**.

![The consent page](ux/screenshots/web-oauth-consent-desktop-dark.png)

| Permission shown | Scope | What it lets the app do |
|---|---|---|
| See your ontologies and their datasets | `ontologies:read` | Use `list_ontologies`, `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept`, and read the ontology resources. |
| Read your Data Agent chats | `data_agent:read` | Reserved. No tool needs it yet. |
| Ask the Data Agent questions (creates chats) | `data_agent:write` | Use `ask_question`. |

If you are not signed in, Knecta sends you to the login page first, then back to the consent page.

Some apps name themselves (they register on their own, or publish a client document). For those, the page says: "This app named itself. Only continue if you started this connection." Check that **Will return to** shows the host you expect, such as `chatgpt.com` or `claude.ai`.

**Step-up.** You can untick a permission and still allow the app. Later, if the app needs a permission you did not give, it asks again. The same page opens. Permissions you already gave show as "Already allowed". Only the new one needs a decision.

**Remembered consent.** If the app asks only for permissions you already gave, Knecta does not ask again. It shows "Reconnecting…" and returns you to the app. To remove a remembered consent, disconnect the app (see [Once connected](#once-connected)).

If the page says the request expired, close the window and connect again from the AI app. A request lives for 10 minutes and works once.

## Steps per client

Replace `<MCP URL>` with `https://knecta.example.com/api/data-agent/mcp`. You can copy it from **Settings** → **Connected apps**.

![Connected apps in settings](ux/screenshots/web-settings-connected-apps-desktop-dark.png)

### ChatGPT

Version checked: vendor docs as of 2026-12-13. Not yet verified on the live client.

OpenAI has renamed apps and connectors to "plugins". Menu names may differ. **Check the vendor's current docs** for who can add a custom MCP server (plan, role, Developer mode).

1. Open ChatGPT in a browser and sign in.
2. Open the plugins area and choose to add a custom MCP server. OpenAI's current path: **ChatGPT Plugins** → **+** → **Add custom MCP server**. If your workspace requires it, turn on **Developer mode** first.
3. Name it `Knecta`. Paste `<MCP URL>` as the server URL. Choose **OAuth** as the authentication.
4. Leave the client ID and secret empty. ChatGPT identifies itself to Knecta.
5. Choose **Connect**. ChatGPT opens Knecta in a window.
6. Sign in to Knecta if asked. Check **Will return to**: it should be `chatgpt.com`. Choose **Allow**.
7. Start a new chat and switch Knecta on in the tools menu.
8. If you change the tools later, use **Refresh** in the plugin's settings. ChatGPT does not refresh the list itself.

Notes:

- ChatGPT treats a tool without `readOnlyHint` as a write and asks you to confirm it. `ask_question` creates a chat, so ChatGPT asks first. The five other tools are read only.
- If you need to give permission later, ChatGPT shows the sign-in again inside the chat.
- A workspace that restricts domains needs extra setup on the OpenAI side. **Check the vendor's current docs.**

### Claude

Claude on the web (claude.ai), the desktop app and the phone app share one connector.

Version checked: vendor docs as of 2026-12-13. Not yet verified on the live client.

#### claude.ai and Claude Desktop

1. Open claude.ai (or the desktop app) and sign in.
2. Open **Customize** → **Connectors**, choose **Add**, then **Add custom connector**. On a Team or Enterprise plan, an Owner adds it under **Organization settings** → **Connectors**, and each member then connects. **Check the vendor's current docs** for who can add one.
3. Name it `Knecta`. Paste `<MCP URL>` as the remote MCP server URL. Choose **Continue**.
4. Leave the OAuth client setting on Claude's own identity ("Claude's OAuth client" or "Automatic registration"). Leave the client ID and secret empty. Leave request headers empty.
5. Choose **Add**, then **Connect**. Claude opens Knecta.
6. Sign in to Knecta if asked. **Will return to** should be `claude.ai`. Choose **Allow**.
7. In a chat, open the **+** menu, then **Connectors**, and make sure Knecta is on.

Claude gives each tool call up to 240 seconds. Knecta stops waiting for the Data Agent at 120 seconds by default and returns a partial result. A Deep research question waits up to 230 seconds, inside that limit, so Claude still receives the partial result with the chat id; the report then appears in the Knecta chat.

#### Claude Code

Run this in a terminal:

```bash
claude mcp add --transport http knecta https://knecta.example.com/api/data-agent/mcp
```

1. Start Claude Code and type `/mcp`.
2. Choose `knecta`, then **Authenticate**. Your browser opens Knecta.
3. Sign in if asked. **Will return to** is a page on your own computer (`localhost` or `127.0.0.1`). Choose **Allow**.
4. Back in the terminal, `/mcp` shows `knecta` as connected.

Claude Code cannot re-ask for a missing permission on its own. If a tool says it "needs additional permissions", run `/mcp`, choose `knecta`, then **Authenticate** again.

### Microsoft Copilot Studio

Version checked: Microsoft docs as of 2026-11-18 (updated by Microsoft), read on 2026-12-13. Not yet verified on the live client.

Copilot Studio supports the Streamable HTTP transport, and needs generative orchestration turned on. It reads MCP tools and resources. **Check the vendor's current docs** for the current wizard labels.

When you add an MCP server to an agent, Copilot Studio offers OAuth 2.0 in three types. Use either of the first two for Knecta.

#### Option A: Dynamic discovery (simplest)

Copilot Studio finds the endpoints and registers itself. Knecta supports this through dynamic client registration.

1. An admin checks **Administration** → **AI clients (MCP)** → **Access**: **MCP enabled** and **Allow dynamic registration** are on.
2. In Copilot Studio, open your agent. Choose **Tools** → **Add a tool** → **Model Context Protocol**, and create a new MCP server connection.
3. Enter `Knecta` as the name and `<MCP URL>` as the server URL.
4. For authentication, choose **OAuth 2.0** → **Dynamic discovery**.
5. Create the connection, then sign in. Knecta opens its consent page. Choose **Allow**.
6. Add the tools to the agent.

#### Option B: Manual OAuth

Use this if Option A fails, or if dynamic registration is off. You first create a confidential client in Knecta.

1. In Knecta, open **Administration** → **AI clients (MCP)** → **Clients** → **New client**. Choose type **Confidential**. Give it a name such as `Copilot Studio (Finance)`. At least one return address is required, and you do not know Copilot Studio's yet. Enter a temporary one such as `https://global.consent.azure-apim.net/redirect/placeholder` and replace it in step 6.
2. Knecta shows the **Client ID** and **Client secret** once. Copy both now.
3. In Copilot Studio, add the MCP server and choose **OAuth 2.0** → **Manual**.
4. Fill the fields from the **Connect a client** section of the AI clients page:

   | Copilot Studio field | Value |
   |---|---|
   | Server URL | `<MCP URL>` |
   | Client ID | The Client ID from step 2 (looks like `kn_…`) |
   | Client secret | The client secret from step 2 |
   | Authorization URL | `https://knecta.example.com/api/oauth/authorize` |
   | Token URL template | `https://knecta.example.com/api/oauth/token` |
   | Refresh URL | `https://knecta.example.com/api/oauth/token` (same as Token URL) |
   | Scopes | `ontologies:read data_agent:read data_agent:write` |

   ![The AI clients page with the Connect a client section](ux/screenshots/web-admin-ai-clients-desktop-dark.png)

5. Create the connection. Copilot Studio now shows a **Callback URL**. It is created for this connector and looks like `https://global.consent.azure-apim.net/redirect/<id>`. Copy it.
6. In Knecta, open the client you created and choose **Edit redirect URIs**. Replace the temporary address with the callback URL. Save.
7. Back in Copilot Studio, sign in. Choose **Allow** on the consent page.

The callback URL differs for each connector and environment, so Knecta never ships it as a fixed value. If a Microsoft doc shows a different host for the callback, trust what Copilot Studio displays.

### Microsoft 365 Copilot agents

Version checked: Microsoft docs as of 2026-11-16 (updated by Microsoft), read on 2026-12-13. Not yet verified on the live client. **Check the vendor's current docs**, because these pages move often.

Microsoft documents two ways to give an agent an MCP server with sign-in: dynamic client registration and static OAuth. Microsoft's redirect address is the same for every plugin: `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`.

**Dynamic client registration.** Microsoft says the authorization server must issue a client secret when a client registers. Knecta does: a client that registers with `token_endpoint_auth_method` set to `client_secret_post` or `client_secret_basic` gets a secret. Knecta's well-known address must list a `registration_endpoint`, so keep **Allow dynamic registration** on.

1. Build the agent with Microsoft's Agents Toolkit (or the tool Microsoft's current docs name).
2. Point the MCP server action at `<MCP URL>`.
3. Choose OAuth with dynamic client registration.
4. Provision the agent. The toolkit registers the client once, when you provision, not per user.
5. Each user signs in and chooses **Allow** on the Knecta consent page.

**Static OAuth.** Create a confidential client in Knecta (see Option B above), with the redirect URI `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`. Enter its client ID, secret, and the scopes in the agent's OAuth settings.

Microsoft also says no page in the sign-in chain may block `window.opener`. Knecta's consent page does not.

### Any other MCP client

Any client that speaks MCP over Streamable HTTP and OAuth 2.1 can connect.

1. Give it `<MCP URL>`. It should get a `401` and follow the `WWW-Authenticate` header to the discovery documents.
2. The client needs one of these ways to get a client ID:
   - **Client ID metadata document**: the client's ID is an `https://` address that serves a JSON document. Knecta reads it. This is on when **Accept client metadata documents** is on. The client must sign in to the token endpoint with exactly the method its document declares: `none`, or `private_key_jwt` (RS256 or ES256) with a key set in the document. Knecta keeps a document for as long as its cache headers say, and for 5 minutes at least. If a refresh fails, it keeps the last good copy; if the new document is invalid, the client is refused.
   - **Dynamic registration**: `POST /api/oauth/register` with JSON. On when **Allow dynamic registration** is on. A client that asks for `client_secret_post` or `client_secret_basic` gets a secret, shown once. Keys (`jwks`) are not accepted here.
   - **A client you create**: an admin adds it under **AI clients (MCP)**. Use this for tools that ask for a client ID and secret.
3. The client must use PKCE with `S256`, and send the `resource` value `https://knecta.example.com/api/data-agent/mcp`.
4. Redirect addresses must be `https://`, or loopback (`http://127.0.0.1` or `http://localhost`) for apps on a person's own computer. If the admin set a **Redirect host allowlist**, a self-registering client's hosts must be on it, and loopback works only if `localhost` or `127.0.0.1` is listed.
5. Send the access token in the `Authorization: Bearer` header on every request. Never put it in the address.

A client without OAuth support cannot connect to the MCP endpoint, because it accepts only OAuth access tokens made for it.

## Once connected

Try these prompts:

- "List my Knecta ontologies."
- "What datasets are in the Sales knowledge graph, and how are they related?"
- "Show the columns of the orders dataset in the Sales knowledge graph."
- "Using Knecta, what were total sales by region last quarter? Show a chart."

The answer to a question also appears as a chat in Knecta, under **Data Agent**. Open it to see the full run.

If the Data Agent needs more detail, it replies with `clarification_needed` and a short list of questions. Answer them and ask again.

**Allow more later.** Ask for something the app may not do yet. It opens the consent page again, with only the new permission to decide.

**Disconnect.** Open **Settings** → **Connected apps**, find the app, choose **Disconnect** and confirm. This revokes the app's tokens and ends its sessions at once. Its next call fails, and the app offers to sign in again. You can also remove the connector on the vendor's side, but that alone does not revoke Knecta's side.

**What admins see.** Under **Administration** → **AI clients (MCP)**:

- **Access**: switches for MCP, dynamic registration and client metadata documents, the redirect host allowlist, the session idle timeout (5 to 1440 minutes) and the ask-question timeout (10 to 220 seconds). The allowlist applies to apps that register themselves and to client documents, not to clients an admin creates. An empty list allows any `https` host.
- **Clients**: every client with its source (admin, dynamic registration, client document), type, last use and number of active connections. An admin can create, disable and enable clients, edit redirect addresses and rotate secrets. For a client that comes from a client document, an admin can only disable it: its name and return addresses come from the document. Disabling a client disconnects everyone who used it. Turning off dynamic registration stops new registrations; apps that already registered keep working. Turning off client documents refuses those apps, including ones already cached.
- **Connect a client**: the values to copy into Copilot Studio.

Public clients can also be pre-registered at startup with `OAUTH_PRECONFIGURED_CLIENTS` (a JSON array of `{clientId, name, redirectUris, type}`; public clients only, a confidential entry is skipped with a warning). See [specs/MCP.md](specs/MCP.md#13-settings-and-environment) and `infra/compose/.env.example`.

Every connect, step-up, deny, disconnect, client change and tool call is recorded in the audit log. See [Security model](#security-model-in-short).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The app says it cannot reach the server, or a well-known address returns 404 or HTML | The proxy does not map `/.well-known/*` to the API, or a firewall, VPN or login blocks it. | Use the bundled nginx config, or add the same mapping. Run the [preflight](#preflight). Allow the vendor's servers through any firewall. |
| Sign-in fails right after you choose Allow, or the app says the issuer does not match | `APP_URL` is not the public address (wrong host, `http`, trailing path). | Set `APP_URL` to the exact public address. Restart the API. Run preflight check 3: `issuer` must equal that address. |
| Knecta shows "This connection can't continue" (`invalid_redirect_uri`) | The redirect address the app sent is not registered for that client. Vendors sometimes change theirs. | For a client you created, add the address under **Edit redirect URIs**. For Copilot Studio, copy the callback URL shown after you create the connector. Do not add addresses you do not trust. |
| Knecta shows "This app isn't recognised" (`invalid_client`) | The client ID is unknown or the client is disabled. | Check the client under **AI clients (MCP)**. Enable it, or connect again so the app registers anew. |
| Knecta shows "AI app connections are off" (`mcp_disabled`), or the endpoint answers 503 `mcp_disabled` | An admin turned MCP off. | **Administration** → **AI clients (MCP)** → **Access** → switch **MCP enabled** on. |
| A tool answers `not_found` for an ontology you know | It is not shared with you, it is switched off for the Data Agent, or the id is wrong. | Ask the owner of the ontology to share it with you. |
| A tool answers `insufficient_scope: needs data_agent:write` or the app says it needs more permission | The token lacks the permission for that tool. | Approve the new permission when the app asks. In Claude Code run `/mcp` → `knecta` → **Authenticate**. Or disconnect and connect again with the box ticked. |
| A tool fails with `forbidden` (HTTP 403, or a tool error) | The app has the permission, but your Knecta role does not. Approving again does not help: there is no step-up for this. | Ask an admin to change your role. The app never gets more than your role. |
| The app gets 404 "Session not found" | The MCP session expired (idle timeout, default 30 minutes), was closed, or belongs to another user. | The app starts a new session on its own. If it does not, remove the connector and add it again. |
| The app gets 401 "Invalid or expired token" | The access token expired (15 minutes) and the app did not refresh it, or you disconnected the app. | Most apps refresh by themselves. If not, reconnect. A refresh token lasts 30 days by default. |
| The app says "The connection was revoked" after working before | You disconnected the app, an admin disabled the client, or Knecta saw a refresh token used twice and revoked the grant. | Connect again. See the audit log for `oauth.grant_revoked` or `oauth.refresh_reuse_detected`. |
| `ask_question` fails with `model_not_available` or `model_ambiguous` | The app named a model that you cannot use, or a name that several models have. | Ask again with one of the names in the message, or without a model. |
| `ask_question` returns `partial` | The Data Agent took longer than the ask-question timeout (120 s by default, 220 s at most; a Deep research question waits up to its research time limit plus 60 s, at most 230 s). | Open the chat in Knecta to see the answer when it finishes. Or ask a narrower question. |
| Registration answers 429 | More than 20 registrations from one address in an hour (the address is the right-most public one in `X-Forwarded-For`). | Wait an hour, or create a client by hand under **AI clients (MCP)**. |
| Registration or client-document sign-in is refused | **Allow dynamic registration** or **Accept client metadata documents** is off, the redirect host is not in the allowlist, or the client document is invalid or declares a different sign-in method than the app uses. | Turn the switch on, or add the host to **Redirect host allowlist** (add `localhost` or `127.0.0.1` for local apps). An empty allowlist allows any `https` host. Or create the client by hand under **AI clients (MCP)**. |

## Security model in short

- **Registered return addresses.** Knecta sends you back only to an address registered for that client, matched exactly. Loopback addresses match any port. An unknown client or address never redirects: you see an error page on Knecta.
- **You decide.** Nothing is granted until you choose Allow on the consent page. The decision is made with your Knecta sign-in, sent in a header (never a cookie), so another site cannot trigger it.
- **Scoped tokens.** The app gets an access token that works only on the MCP endpoint (`aud` is the MCP address) and carries only the scopes you approved. It does not work on the rest of the Knecta API. A normal Knecta sign-in token does not work on the MCP endpoint.
- **Your role still applies.** The app can do what the token's scopes allow, and only what your role allows now. If your role shrinks, the app loses that power at once.
- **Short tokens, rotating refresh.** Access tokens last 15 minutes. Refresh tokens last 30 days (`OAUTH_REFRESH_TTL_DAYS`), change on every use, and are stored hashed. Using an old refresh token revokes the whole connection and ends its sessions.
- **Revocation.** Disconnecting, disabling a client or deactivating a user stops the app on its next request.
- **Audit.** These events are recorded: `oauth.grant_created`, `oauth.grant_step_up`, `oauth.consent_denied`, `oauth.grant_revoked`, `oauth.refresh_reuse_detected`, `oauth.client_registered`, `oauth.client_created`, `oauth.client_updated`, `oauth.client_disabled`, `oauth.client_secret_rotated` and `mcp.tool_called`. They hold the tool name, the client and the outcome. They never hold tokens, codes, secrets or question text.
- **What the app never sees.** Your Knecta password or sign-in token, database credentials, sample data values (schema tools return metadata only), other users' chats, and anything outside the scopes you approved.
- **Client secrets** for confidential clients are shown once and stored hashed.

## What CI checks

Real AI apps cannot run in CI. Instead, `apps/api/test/mcp-hosted-clients.integration.spec.ts` runs scripted clients (`apps/api/test/helpers/hosted-mcp-client.ts`) that behave the way each vendor documents. The profiles are:

| Profile | How it gets a client ID | Token endpoint sign-in | Return address | Step-up form |
|---|---|---|---|---|
| `claude` | Client document | `none` | `https://claude.ai/api/mcp/auth_callback` | HTTP 403 |
| `claude-code` | Dynamic registration | `none` | Loopback, random port | HTTP 403 |
| `chatgpt` | Client document | `private_key_jwt` (keys fetched through the safe fetcher) | `https://chatgpt.com/connector_platform_oauth_redirect` | Tool result |
| `copilot-studio` | Client created by an admin | `client_secret_post` | `https://global.consent.azure-apim.net/redirect/<id>` | HTTP 403 |
| `m365-copilot` | Dynamic registration with a secret | `client_secret_basic` | `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect` | HTTP 403 |

Each profile runs discovery, client identification, consent with a reduced scope set, `tools/list`, tool calls, step-up, re-consent, token refresh, refresh reuse and disconnect, and checks that every OAuth endpoint answers quickly. Extra cases cover a changing loopback port, a wrong client secret, an unregistered return address, a client document whose `client_id` differs from its URL, MCP switched off, and web and MCP tokens used on the wrong endpoint. Run it with:

```bash
cd apps/api && npx jest --config ./test/jest.config.js mcp-hosted-clients
```

## Sources

Checked on 2026-12-13. Vendor pages change; if a step differs, trust the vendor.

- MCP authorization spec: https://modelcontextprotocol.io/specification/latest/basic/authorization
- ChatGPT, auth: https://developers.openai.com/plugins/build/auth
- ChatGPT, custom MCP server: https://developers.openai.com/api/docs/guides/custom-mcp-server
- ChatGPT, connect and test: https://developers.openai.com/apps-sdk/deploy/connect-chatgpt
- Claude, connector building: https://claude.com/docs/connectors/building/authentication.md
- Claude, custom connectors: https://claude.com/docs/connectors/custom/add-unlisted.md
- Claude, troubleshooting: https://claude.com/docs/connectors/building/troubleshooting.md
- Claude Code: https://code.claude.com/docs/en/mcp.md
- Copilot Studio, add an MCP server: https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent (Microsoft page date 2026-11-18)
- Copilot Studio, troubleshooting: https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-troubleshooting
- Microsoft 365 Copilot, MCP plugins: https://learn.microsoft.com/en-us/plugins/build-mcp-plugins
- Microsoft 365 Copilot, authentication: https://learn.microsoft.com/en-us/plugins/plugin-authentication
- Microsoft 365 Copilot, dynamic client registration: https://learn.microsoft.com/en-us/plugins/plugin-authentication-dynamic-client-registration
