# Answers

**Status:** In progress. Epic [#971](https://github.com/marinoscar/knecta/issues/971). Built: the list, summary and one-answer routes (ANS.2, [#973](https://github.com/marinoscar/knecta/issues/973)) the Answers list tab (ANS.5, [#976](https://github.com/marinoscar/knecta/issues/976)) and the Insights tab (ANS.8, [#979](https://github.com/marinoscar/knecta/issues/979)). The open-answer page (ANS.6) and the Settings tab are planned, as are the remaining routes; today's behaviour of the diagnostics downloads and feedback is in [`DATA_AGENT.md`](DATA_AGENT.md#17-diagnostics) §17 and ["Answer feedback and audit"](DATA_AGENT.md#answer-feedback-and-audit-da418-351).

The images are design mocks with invented people, questions and figures ([about the mocks](../ux/mocks/answers/README.md)), except those of Insights, which are screenshots of the product with sample data.

## What it is for

- A rating alone does nothing. "Helpful" and "Not right" are stored and shown, but they change nothing in the agent.
- A **verified query** is what improves answers. It is a question and its SQL that a person approved. The agent then gets it as an example for similar questions.
- **Answers** is where a person reads what was asked, judges the answer, verifies the good ones and measures quality, speed and token use.

It is the Administration → Diagnostics page, renamed and extended. The downloadable technical file keeps the name "diagnostics". The feature adds no model call and changes no prompt.

## Who can do what

| Who | Can |
|---|---|
| Admin, with `data_agent:diagnostics` | Open the Answers page: list, any answer, Insights, downloads |
| Contributor, with `ontologies:write` | Open one answer from the ontology's **Review** tab, only when the answer has feedback or a review |
| Viewer | Nothing |

- Saving a verified query always needs `ontologies:write`, whoever opens the answer.
- The Settings tab is shown with `system_settings:read`. Saving needs `system_settings:write`.
- The download card on the Settings tab also needs `data_agent:diagnostics`.
- A personal access token works on the Answers routes as it does on the diagnostics routes.

## The screens

Where a mock and an issue differ, the issue wins: the mocks leave out the Mode and Model filters, "Diagnostics (Markdown)" and the "Other" history choice.

The page is at `/admin/settings/answers`, with the tabs **Answers**, **Insights** and **Settings**. The tab is kept in the address (`?tab=answers|insights|settings`), as are the ontology, filters and page. The old address `/admin/settings/diagnostics` redirects there and keeps the query string. Today the **Answers** and **Insights** tabs exist.

### Answers list

![Answers list with tiles, filters and, for each answer, the question, outcome, rating, verified state, model, tokens and duration](../ux/mocks/answers/01-answers-list-dark.png)

- **Tiles:** Answers; Helpful (percent, "N of M rated answers"); Not right (with open reviews); To verify. To verify counts helpful answers not yet verified, and sets the filters `rating=up` and `verified=no`.
- **Columns:** Question (with who asked and when, and a Follow-up chip); Outcome; Rating (with the reason and "review asked" under "Not right"); Verified ("Verified" or "Not yet", a dash when the outcome is not an answer); Model ("+N" when there are several); Tokens; Duration; Open.
- **Period:** Last 7, 30 or 90 days, All time, or chosen days. The default is 30 days, so an old link without dates shows the last 30 days. An empty period offers "Show all time".
- **Filters:** the existing ones (outcome, mode, rating, signal, who asked), plus Verified and Model. There is no free-text search. Signals are a filter, not a column. The To verify tile clears the other list filters and sets its two; pressed again it clears them.
- **Download:** Excel, CSV, Diagnostics (JSONL) and Diagnostics (Markdown). The menu says how many answers the file will hold and shows when it was cut. The diagnostics files hold at most 500 answers, and the Verified and Model filters do not apply to them.
- **Open** is hidden until the page of one answer is built (ANS.6).
- When the history cuts the period, "History starts on {date}" is shown.
- A question wraps to at most three lines on desktop.

Below `md` (900 px), so also on a phone, the list is cards.

<img src="../ux/mocks/answers/07-answers-list-phone-dark.png" alt="Answers list on a phone, as cards" width="300">

### One answer

![One answer with its result, query, conversation, feedback, run facts and the Save as verified query card](../ux/mocks/answers/03-answer-dark.png)

One page at two addresses:

| Address | Needs | Back link |
|---|---|---|
| `/admin/settings/answers/:ontologyId/:messageId` | `data_agent:diagnostics` | The list |
| `/ontologies/:id/answers/:messageId` | `ontologies:write` | The ontology's Review tab |

It shows:

- The question, who asked, when, the mode and the ontology.
- **Answer:** as in the chat, read-only.
- **Query:** the final SQL, with copy.
- **Conversation:** the answers of the same chat, the current one marked. A caller without `data_agent:diagnostics` sees only the answers with feedback or a review.
- **Feedback:** each rating with who, when, reason and comment.
- **Run:** model (all models when several), duration, tokens (prompt and completion), model calls, mode. No cost.
- **Verified query:** see below.
- **More:** "Record the correct answer" (the existing answer review) and "Download diagnostics".
- A line that says opening the answer is recorded in the audit log.

The Verified query card:

| State | Card |
|---|---|
| An active verified query was saved from this answer | "Verified", who and when, a link to the ontology's Verified queries |
| The verified query saved from this answer is disabled | "The verified query saved from this answer is disabled", with the same link. No save button. The answer counts as "to verify" |
| The answer used a verified query | Says so, with the same link |
| It can be saved, and the user has `ontologies:write` | **Save as verified query**: the existing dialog, prefilled. The person can edit the question and SQL. The query is checked read-only and dry-run before saving |
| It cannot be saved | The reason: no SQL, verification failed, across connections, not finished, or no permission to manage the ontology |

Two warnings are built in code. They never block saving:

- **Follow-up:** "This is a follow-up. Rewrite the question so it stands alone."
- **Period:** the question holds a relative period and the SQL holds a date literal.

After saving:

![The same answer after it was saved as a verified query](../ux/mocks/answers/04-answer-saved-dark.png)

### Insights

![The Insights tab with its figures, ratings per week, reasons, quality by dataset and by AI model, unanswered topics and next steps (sample data)](../ux/screenshots/web-admin-answers-insights-desktop-dark.png)

For the ontology and period of the page header (the last 30 days by default), at `?tab=insights`. The figures come from the insights route; the web divides them and builds the lines of text ([Insights](#how-insights-counts) says what is counted).

From top to bottom:

- The days covered, and **Download data**: Excel or CSV of the answers of the period, whatever the list filters.
- **Tiles:** Helpful rate ("N of M rated answers"); Answers rated; Could not answer; Verified queries ("N helpful answers to verify"); Median duration; Tokens per answer (with the period total). No cost.
- **Ratings per week:** stacked columns, helpful and not right, with a table of the same numbers. The chart and its table show the newest 52 weeks at most.
- **Why answers were not right:** one bar per reason, and a link to the list filtered to "Not right". Answers without a reason are counted in a line below.
- **Quality by dataset:** Answers, Rated, Helpful rate, Verified queries.
- **By AI model:** Answers, Helpful rate, Median duration, Tokens per answer, with the rated count of each model below. The provider is added to the name only when two rows have the same model.
- **What Knecta could not answer:** missing topic, Questions, People.
- **What to do next:** at most four lines.

Rules of the screen:

- **Too few to judge:** a rate over 1 to 4 rated answers shows the counts ("2 of 3") and "too few to judge", not a percentage. With none rated it says "No ratings" (the Helpful rate tile shows a dash and "No answer rated yet").
- **Weakest:** the dataset with the lowest helpful rate among those with at least 5 rated answers. A tie goes to the one with more ratings. No chip when none has 5 rated answers, or all that do are 100% helpful.
- **Long tables:** the dataset, model and topic tables show 10 rows, then "Show all N". The weakest dataset is shown even when it is not among the first 10.
- **Not recorded:** an unknown number of verified queries of a dataset, a missing model, duration or token count. Never 0.

The next steps, in this order. A line whose number is zero is left out:

| Line | Shown when | Link |
|---|---|---|
| Verify N helpful answers | `toVerify` is above 0 | The list, filtered to `rating=up` and `verified=no` |
| Review N open requests | `openReviews` is above 0 | The ontology's **Review** section (`/ontologies/:id?section=review`), since the list has no filter for open requests |
| Add verified queries for a dataset | There is a weakest dataset | The ontology's **Verified queries** section (`?section=verified`) |
| Add data for a topic | A missing concept was recorded. Reason codes name no data to add, so they never give this line; the concept with the most questions is taken | The semantic model's datasets (`/semantic-models/:id/datasets`), or the ontology's glossary (`?section=glossary`) when the model is not known |

States: a skeleton while loading; an error with retry; "No answers in this period" with **Show all time**; "No answers yet" for All time; a notice when the figures are cut (the newest answers only). On a phone the tiles are in two columns, the blocks in one, and the tables are cards.

<img src="../ux/screenshots/web-admin-answers-insights-phone-dark.png" alt="The Insights tab on a phone: tiles in two columns, then the chart, the bars and the tables as cards (sample data)" width="300">

### Settings

![Settings with the two switches, the history length and the download of the whole history](../ux/mocks/answers/06-settings-dark.png)

- **Answers for administrators:** on or off.
- **Feedback in chats:** on or off.
- **History:** 30, 90 or 180 days, 1 year, Keep everything, or another number of days. A shorter history asks for confirmation.
- **Download the data:** Excel or CSV for every ontology.
- **Always recorded:** each answer stores its duration, tokens, model and outcome as part of the chat. The switches do not change that.

These controls replace the diagnostics settings on the Agent configuration page, which then links here. While Answers is off, the Answers and Insights tabs say so and link to Settings. The ontology's Review tab keeps working.

## Where each value comes from

A value that was not recorded is shown as "Not recorded", never as 0. The API returns null, and the spreadsheet leaves the cell empty. Older answers have no run context, and a failed Deep research answer stores no tokens or duration.

| Value | Source |
|---|---|
| Question | The last `user` message of the chat at or before the answer |
| Follow-up | The question is not the first user message of its chat |
| Outcome | The message status, `metadata.cannotAnswer` and `metadata.error`, as diagnostics derives it |
| Rating | `data_agent_answer_feedback`; any "down" wins |
| Reason | The reason of the newest "down" rating |
| Verified | `saved`: an **active** row of `data_agent_verified_queries` has this answer as `source_message_id`. A disabled one does not count. Else `matched`: `metadata.verifiedQueryUsed` is set. Else not verified |
| Provider | `metadata.diagnostics.context.provider` |
| Model | `metadata.diagnostics.context.modelsByPhase.default.model`; the list of models is the distinct models of all phases |
| Tokens | `metadata.tokensUsed` (prompt, completion, total) |
| Duration | `metadata.durationMs` |
| Model calls | `metadata.llmCallCount` |

## Routes

All are tagged `Answers`. While Answers is off they answer 404, with one exception: the one-answer route still serves a caller with `ontologies:write` an answer that has feedback or a review, so the Review tab keeps working.

| Route | Permission | Per user per minute | Audit action | State |
|---|---|---|---|---|
| `GET /api/ontologies/:id/answers` | `data_agent:diagnostics` | 120 | `data_agent.answers_listed` | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/summary?from=&to=` | `data_agent:diagnostics` | 120 | Not audited (counts only) | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/:messageId` | `data_agent:diagnostics`, or `ontologies:write` for an answer with feedback or a review | 20 | `data_agent.answer_viewed` | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/export?format=xlsx\|csv` (list filters) | `data_agent:diagnostics` | 10, one counter with the diagnostics export | `data_agent.answers_exported` | Planned (ANS.3) |
| `GET /api/data-agent/answers/export?format=xlsx\|csv&from=&to=` | `data_agent:diagnostics` | 10, the same counter | `data_agent.answers_exported` | Planned (ANS.3) |
| `GET /api/ontologies/:id/answers/insights?from=&to=` | `data_agent:diagnostics` | 30 | Not audited (counts and names only) | Planned (ANS.7) |

The full contract of the built routes is in [`../API.md`](../API.md#answers-ans2). The code is in `apps/api/src/data-agent/answers/`.

**List** (`.../answers`)

- Paged (50 per page, at most 100), newest first. Filters: `from`, `to`, `outcome`, `mode`, `rating`, `signal`, `userId`, `verified=yes|no` and `model=<name>`. No free-text search.
- `model` matches the answer's default model exactly. A value with spaces is refused (400), because filters are audited.
- Each item has the question (null when the chat has no user message before the answer), `followUp`, `userName`, mode, outcome, status, tier, duration, model calls, tokens, provider, model, all models, rating, reason, review flags, `verified`, `verifiedQueryId` and signals.
- `userName` is the chat owner's display name, never an email, or null.
- `tokens` is null when none was recorded: absent, or a stored total of 0 (the provider reported no usage). Duration, model and provider are null when not recorded.
- Audit meta: ontology id, filters, page, page size and counts.

**Summary** (`.../answers/summary`)

- `answers`, `rated`, `helpful`, `notRight`, `openReviews`, `cannotAnswer`, `toVerify`: counts of answers for `from` (inclusive) to `to` (exclusive).
- `toVerify` is outcome `answer`, rating `up`, not verified.

**One answer** (`.../answers/:messageId`)

| Caller | Answers on | Answers off |
|---|---|---|
| `data_agent:diagnostics` and `ontologies:write` | Any answer, whole conversation | An answer with feedback or a review; else 404 |
| `data_agent:diagnostics` only | Any answer, whole conversation | 404 |
| `ontologies:write` only | An answer with feedback or a review, else 403; only such answers in `conversation` | The same |
| Neither | 403 | 403 |

- Returns `summary`, `question`, `message` (as the chat returns it), `feedback` (with `userName`), `review`, `conversation` (oldest first, the opened one `current`), `verifiedQuery` (with `createdByUserName`) and `canSaveVerified`.
- `verifiedQuery` is the query saved from this answer. A disabled one is returned with `status: "disabled"` and does not count as verified.
- `canSaveVerified` is `{ allowed, reason, sql }`, with `reason` `not_finished`, `verification_failed`, `cross_connection` or `no_sql`. It is the server form of the web's `savableSqlOf`; the two are kept in step.
- 404 for an unknown answer, another ontology, a benchmark chat or an answer still being written.

**Also**

- Saving uses the existing `POST /api/ontologies/:id/verified-queries`.
- The existing `/api/ontologies/:id/diagnostics` routes, the owner's diagnostics routes, the bundle format and the CLI (`app data-agent diagnostics`) do not change.

## Settings

| Key | What it does | What it does not do |
|---|---|---|
| `dataAgent.diagnostics.enabled` (existing, default true) | "Answers for administrators and diagnostics downloads". Closes the administrator's path only: the Answers routes and the diagnostics downloads answer 404. A reviewer with `ontologies:write` can still open an answer that has feedback or a review | It deletes nothing and does not stop recording |
| `dataAgent.feedback.enabled` (new, default true) | Off: no feedback buttons in chats, and saving a rating answers 403 `FEEDBACK_DISABLED` | It keeps stored ratings. They stay visible to reviewers and in Answers, and a person can still remove their own |
| `dataAgent.diagnostics.retentionDays` (existing, default 90; 0 keeps everything; else 7-3650) | Deletes the detailed technical record of older answers, as today, and becomes the **history window** | It never deletes a chat, message, rating or review |

The history window applies to the list, the summary, one answer, both spreadsheet downloads and Insights:

- A `from` earlier than the cutoff is moved to the cutoff. The list says so with `historyFrom`.
- One answer older than the cutoff is 404 `ANSWER_OUTSIDE_HISTORY`.
- An answer whose review is marked to keep (`keep_traces`) is exempt everywhere: it keeps its technical record and stays in the list, the summary, the downloads and Insights, however old it is.

The `/diagnostics` routes do not apply the window.

## The spreadsheet

One row per answer, newest first. Columns, in order:

`asked_at` (UTC), `asked_by` (display name, else user id; never an email), `question`, `follow_up`, `mode`, `outcome`, `rating`, `reason`, `review_requested`, `verified`, `provider`, `model`, `tokens_prompt`, `tokens_completion`, `tokens_total`, `duration_seconds`, `model_calls`, `signals`, `chat_id`, `message_id`.

- The all-ontologies file adds `ontology_id` and `ontology`.
- At most 10,000 rows. The response headers say the count, the total and whether it was cut.
- Excel (`.xlsx`) or CSV (UTF-8). A text cell is never read as a formula.
- Left out: comments, SQL, answer text, review notes and cost.

## How Insights counts

- `rated`, `helpful` and `notRight` count **answers**. If an answer has any "down" rating, it counts as not right.
- The API returns counts. The web divides them. A rate over fewer than 5 rated answers shows the counts and "too few to judge".
- Medians and averages ignore values that were not recorded.
- At most 50,000 answers of the period, newest first; beyond that the result says it was cut.

| Block | How it is counted |
|---|---|
| Ratings per week | ISO weeks, Monday, UTC. A week with no rating shows zeros |
| Why answers were not right | By the five reason codes, most first |
| Quality by dataset | By the datasets in the answer's evidence. An answer counts under **each** dataset it read, so rows can add up to more than the total. The lowest helpful rate with at least 5 rated answers is marked "Weakest" |
| Verified queries per dataset | The API counts the ontology's active verified queries whose SQL reads the dataset (the SQL is only read in code, and sent nowhere). A query counts under each dataset it reads. Null when it cannot be told (the semantic model could not be read, or no longer has the dataset), never 0 |
| By AI model | By provider and default model. Answers without a recorded model form one row |
| What could not be answered | By missing concept name where recorded, else by reason code. People are distinct chat owners |

## Privacy and audit

- Administrators see the question text. Without it a rating cannot be judged.
- A question, SQL, comment, prompt or data value is **never** written to a log or an audit row.
- Audit rows hold ids, codes, filters, formats and counts:

| Action | When |
|---|---|
| `data_agent.answers_listed` | The list is read |
| `data_agent.answer_viewed` | One answer is opened |
| `data_agent.answers_exported` | A spreadsheet is downloaded |

- Settings changes are audited as system settings are today.
- No MCP tool, share view or public route returns answers, insights or diagnostics.
- Benchmark chats and answers still being written are never listed, counted or exported.

## Rules that stay

- A question, SQL, comment, prompt or data value is never logged or audited.
- No MCP tool, share view or public route returns answers, insights or diagnostics.
- Only a signed-in user with `ontologies:write` creates a verified query.
- Benchmark chats are never listed, counted or exported.
- No prompt, routing, grounding or query changes, and no model call is added, so no answer benchmark is needed. Each pull request says so.

## Decisions and reasons

Owner decisions of 2026-12-25.

| Decision | Reason |
|---|---|
| The page is named **Answers**; the technical file keeps the name "diagnostics" | "Diagnostics" says something is broken; the file name is accurate |
| Administrators see the question text in the list | Without it a rating cannot be judged. They can already download the full record of any answer |
| Listing, opening and downloading answers is audited, with ids, filters and counts only | Question text is sensitive; the audit shows who looked |
| A person still approves every verified query | One mistaken thumbs up must not teach the agent a wrong answer |
| Contributors keep the ontology's Review tab, which opens the same answer page for answers with feedback | Diagnostics permission is Admin only; reviewers must not be shut out |
| Model, tokens and duration are shown; **cost in money is not** | Owner's choice |
| Download as Excel and CSV, one row per answer, without comments, SQL or cost | For analysis in a spreadsheet; the diagnostics file keeps the detail |
| Two switches: Answers for administrators, and Feedback in chats | "Turn it off completely" means both; each has its own use |
| History length limits what Answers, Insights and downloads show, and deletes the detailed technical record as today. It never deletes a chat or a rating | Chats belong to the people who asked |
| No new settings key for the page switch or the history; one new key, `dataAgent.feedback.enabled` | Fewer settings to explain; nothing to migrate |
| New routes under `/api/ontologies/:id/answers`; the `/diagnostics` routes and the CLI do not change | Scripts that use them keep working |

## Out of scope

- Cost in money, on any screen or in any file of this feature.
- Verified queries created without a person.
- Free-text search over questions.
- Comparing two periods in Insights; alerts; scheduled reports.
- Changes to the diagnostics bundle, its routes or `app data-agent diagnostics`.
- Deleting chats, messages or feedback by age.

## Build order

| Step | Issue | Area | Needs |
|---|---|---|---|
| ANS.1 | [#972](https://github.com/marinoscar/knecta/issues/972) Design: spec, mocks and README section | Docs | none |
| ANS.2 | [#973](https://github.com/marinoscar/knecta/issues/973) Answers API: list and one answer | DB, API | ANS.1 |
| ANS.3 | [#974](https://github.com/marinoscar/knecta/issues/974) Excel and CSV download | API | ANS.2 |
| ANS.4 | [#975](https://github.com/marinoscar/knecta/issues/975) Feedback switch and history window | API | ANS.2, ANS.3 |
| ANS.5 | [#976](https://github.com/marinoscar/knecta/issues/976) Answers page | Web | ANS.2, ANS.3 |
| ANS.6 | [#977](https://github.com/marinoscar/knecta/issues/977) Answer page with Save as verified query | Web | ANS.2, ANS.5 |
| ANS.7 | [#978](https://github.com/marinoscar/knecta/issues/978) Insights API | API | ANS.2, ANS.4 |
| ANS.8 | [#979](https://github.com/marinoscar/knecta/issues/979) Insights tab | Web | ANS.5, ANS.7 |
| ANS.9 | [#980](https://github.com/marinoscar/knecta/issues/980) Settings tab and the feedback switch in the chat | Web | ANS.4, ANS.5 |
| ANS.10 | [#981](https://github.com/marinoscar/knecta/issues/981) End-to-end proof and product screenshots | Docs, proof | ANS.2 to ANS.9 |

Order: ANS.1 to ANS.4, then ANS.5 and ANS.7 in either order, then ANS.6, ANS.8, ANS.9, and ANS.10 last.
