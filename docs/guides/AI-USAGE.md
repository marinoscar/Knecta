# AI usage and daily token caps: administrator guide

See who uses AI and how much, and set how many tokens a person can use in a day. Knecta counts tokens only, never money.

For developers: [the specification](../specs/AI-USAGE.md) and [the API](../API.md#ai-usage).

**No cap is the default.** A new or upgraded Knecta limits nobody until you set a cap.

---

## See usage

Open **Administration > AI usage** (`/admin/settings/ai-usage`). It is for administrators.

- Choose the days with **From** and **To**, and filter by person, feature or model. Days are in UTC.
- The top of the page shows total tokens, model calls, active people and how many are at their cap today.
- Tokens are split into five types: input, cached input, output, reasoning and embeddings.
- Below are tokens per day, tokens by feature, by model and by person.
- Click a person to see their page.

![Administration > AI usage](../ux/screenshots/web-admin-ai-usage-desktop-dark.png)

*Administration > AI usage (sample data).*

Each person sees their own figures in **Settings > AI usage**. It shows today, the cap if there is one, and the past days.

## Set a cap for a person

1. Open **Administration > Users**.
2. In the person's row menu, choose **Set daily token cap**.
3. Enter **Tokens per day**, from 1,000 to 2,000,000,000. Leave it empty for no cap of their own.

A change takes effect at once, at the next model call. You can also set it from the person's usage page.

A person's own cap replaces the default cap. It can be higher or lower. There is no way to give one person "no limit" while a default cap is set: give that person a high cap.

## Set a default cap

Open **Administration > AI > Token budgets** (`/admin/settings/token-budgets`).

| Field | What it does |
|---|---|
| **Default daily cap (tokens)** | The cap of everyone without a cap of their own. Empty means no limit |
| **Warn people at (% of the cap)** | 50 to 95, 80 at first. A person near their cap sees a notice |
| **Keep usage for (days)** | 365 at first. See [Retention](#retention) |

Choose **Save Changes**.

![Administration > Token budgets](../ux/screenshots/web-admin-token-budgets-desktop-dark.png)

*Administration > Token budgets (sample data).*

## What a cap counts

- Every token type counts: input, cached input, output, reasoning and embeddings. Cached input counts in full.
- The day starts at 12:00 AM UTC, for everyone.
- Administrators are capped like anyone else.
- Benchmarks are recorded, but never counted toward a cap and never refused. They have their own spend limit.

## What people see at the cap

Near the cap, a notice appears above the question box. At the cap, it says when the person can ask again, and the question box is off. API and MCP requests are refused with the time the count starts again.

![A chat at the daily cap](../ux/screenshots/web-chat-budget-reached-desktop-dark.png)

*A chat at the daily cap (sample data).*

- An answer that is already running finishes.
- A background job (a semantic model run, synonym suggestions, an ontology build) stops before its next model call. What it finished is kept. The person starts it again after 12:00 AM UTC, or after you raise the cap. It does not restart by itself.
- Business concepts can still be read and edited. Business search still answers, by matching words instead of meaning.

## Download the figures

On **Administration > AI usage**, choose **Export**. Pick a level of detail, then CSV or JSON:

- **Daily totals per person**
- **Daily totals with feature and model**
- **Every model call**

The file uses the filters on the page. A file of every call holds at most 100,000 calls, the newest ones; the page tells you when it was cut. Each export is written to the audit log.

From a terminal, `app ai-usage export` does the same.

## Retention

A job runs every night and deletes usage records older than **Keep usage for (days)**: 7 to 3650 days, or 0 to keep everything. It never deletes today's records, so it never changes what someone has used today.

## Limits to know

- A cap is checked before work starts, so a person can pass it by the size of one answer, or of the calls already running.
- Token counts are the ones each provider reports. When a provider reports none, Knecta estimates one token for every four characters.
- A failed or stopped call is recorded only when the provider had already reported its tokens.
- Calls made before this feature was installed are not recorded.
- Usage records hold who, when, which feature, provider and model, and token counts. They never hold a question, an answer, a prompt, SQL or data.
