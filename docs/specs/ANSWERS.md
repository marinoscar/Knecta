# Answers

**Status:** Built. Epic [#971](https://github.com/marinoscar/knecta/issues/971). Built: the list, summary and one-answer routes (ANS.2, [#973](https://github.com/marinoscar/knecta/issues/973)), the Excel and CSV download routes (ANS.3, [#974](https://github.com/marinoscar/knecta/issues/974)), the feedback switch and history window (ANS.4, [#975](https://github.com/marinoscar/knecta/issues/975)), the Insights route (ANS.7, [#978](https://github.com/marinoscar/knecta/issues/978)), the Answers list (ANS.5, [#976](https://github.com/marinoscar/knecta/issues/976)), the page of one answer (ANS.6, [#977](https://github.com/marinoscar/knecta/issues/977)), the Insights tab (ANS.8, [#979](https://github.com/marinoscar/knecta/issues/979)) the Settings tab with the feedback switch in chats (ANS.9, [#980](https://github.com/marinoscar/knecta/issues/980)) and the end-to-end check with product screenshots (ANS.10, [#981](https://github.com/marinoscar/knecta/issues/981)), with two fixes it led to or ran beside: the Review tab links a saved query to its answer ([#1017](https://github.com/marinoscar/knecta/issues/1017)) and Insights over "All time" ([#1027](https://github.com/marinoscar/knecta/issues/1027)). The fixes of the final review of the epic are in [#1040](https://github.com/marinoscar/knecta/issues/1040). The diagnostics downloads are in [`DATA_AGENT.md`](DATA_AGENT.md#17-diagnostics) §17 and the Review tab in ["Answer feedback and audit"](DATA_AGENT.md#answer-feedback-and-audit-da418-351).

The images are screenshots of the product with sample data: invented people, questions and figures. The [design mocks](../ux/mocks/answers/README.md) the feature was built from are kept apart.

## What it is for

- A rating alone does nothing. "Helpful" and "Not right" are stored and shown, but they change nothing in the agent.
- A **verified query** is what improves answers. It is a question and its SQL that a person approved. The agent then gets it as an example for similar questions.
- **Answers** is where a person reads what was asked, judges the answer, verifies the good ones and measures quality, speed and token use.

It replaced the Administration → Diagnostics page, renamed and extended. The downloadable technical file keeps the name "diagnostics". The feature adds no model call and changes no prompt.

## Who can do what

| Who | Can |
|---|---|
| Admin, with `data_agent:diagnostics` | Open the Answers page: list, any answer, Insights, downloads |
| Contributor, with `ontologies:write` and "Can edit" on the ontology | Open one answer from the ontology's **Review** tab, only when the answer has feedback or a review |
| Viewer | Nothing |

- Every route on one ontology also needs a [level on it](ACCESS-CONTROL.md#8-ontologies): `use` for the administrator routes, `edit` for one answer and for the reviewer routes. Administrators are owner of everything, so this narrows the reviewer only: no access is 404, `use` alone is 403 `ACCESS_LEVEL_REQUIRED`.
- Saving a verified query always needs `ontologies:write`, whoever opens the answer.
- The Settings tab is shown with `system_settings:read`. Saving needs `system_settings:write`.
- The download card on the Settings tab also needs `data_agent:diagnostics`.
- A personal access token works on the Answers routes as it does on the diagnostics routes.

## The screens

What was built differs from the mocks in that it also has the Mode and Model filters, "Diagnostics (Markdown)" and the "Other" history choice: the issues asked for them and the mocks left them out.

The page is at `/admin/settings/answers`, with the tabs **Answers**, **Insights**, **Questions** and **Settings**. **Questions** is described in [QUESTION-USAGE.md](QUESTION-USAGE.md#questions-tab) and is hidden while question usage is off. The tab is kept in the address (`?tab=answers|insights|questions|settings`), as are the ontology, filters and page. The old address `/admin/settings/diagnostics` redirects there and keeps the query string. The Settings tab needs `system_settings:read` besides.

### Answers list

![Answers list with tiles, filters and, for each answer, the question, outcome, rating, verified state, model, tokens and duration (sample data)](../ux/screenshots/web-admin-answers-desktop-dark.png)

- **Tiles:** Answers; Helpful (percent, "N of M rated answers"); Not right (with open reviews); To verify. To verify counts helpful answers that are not yet verified and can be saved as a verified query. It sets the filters `outcome=answer`, `rating=up`, `verified=no` and `savable=yes`, so the list shows exactly what the tile counts. Its caption is "helpful, not verified yet, can be saved". A helpful answer that can never be saved is not counted: a Deep research report, an answer whose verification failed, one that read several connections, or one that ran no query ([#1061](https://github.com/marinoscar/knecta/issues/1061)).
- **Columns:** Question (with who asked and when, and a Follow-up chip); Outcome; Rating (with the reason and "review asked" under "Not right"); Verified ("Verified" or "Not yet", a dash when the outcome is not an answer); Model ("+N" when there are several); Tokens; Duration; Open.
- **Period:** Last 7, 30 or 90 days, All time, or chosen days. The default is 30 days, so an old link without dates shows the last 30 days. An empty period offers "Show all time". Days are those of the display zone (the profile time zone, else the browser's): last N days start at the beginning of today minus N - 1 days, and chosen days run from the start of From to the start of the day after To. The lists, figures and downloads of the page send these instants ([Time zones](TIME-ZONES.md#date-filters)); the address keeps `YYYY-MM-DD`.
- **Filters:** the existing ones (outcome, mode, rating, signal, who asked), plus Verified and Model. Verified "Not yet" returns only rows that read "Not yet": answers of outcome `answer` that are not verified ([#1063](https://github.com/marinoscar/knecta/issues/1063)). There is no free-text search. Signals are a filter, not a column. **Asked by** offers people with an account; a pending invitation is left out, because nobody asked with it. The To verify tile clears the other list filters and sets its four; pressed again it clears them. It shows as pressed only when exactly those four are set, so an old link without `savable` shows the wider list with the tile not pressed. Only the tile and the Insights link set `savable`: nothing in the filter bar does. While the address holds it, the bar shows a remove-only button "Can be saved: Yes" (or "No") next to Verified, on a phone also without opening Filters. A click removes that filter alone; "Clear filters" removes it with the others.
- **Download:** Excel, CSV, Diagnostics (JSONL) and Diagnostics (Markdown). The menu says how many answers the file will hold and shows when it was cut. The diagnostics files hold at most 500 answers, and the Verified, Can be saved and Model filters do not apply to them; the menu's note names Can be saved when that filter is set. Their route has no [history window](#history-window), so when the history cuts the period the page sends its start as `from`. The menu then says from which day the files start, not how many answers they hold, and that older answers marked "keep" are not in them. These two choices wait until the list has loaded.
- **Open** on each row opens that answer ([One answer](#one-answer)).
- When the history cuts the period, "History starts on {date}" is shown.
- A question wraps to at most three lines on desktop.

Below `md` (900 px), so also on a phone, the list is cards.

<img src="../ux/screenshots/web-admin-answers-phone-dark.png" alt="Answers list on a phone, as cards (sample data)" width="300">

### One answer

![One answer with its result, query, conversation, feedback, run facts and the Save as verified query card (sample data)](../ux/screenshots/web-admin-answer-desktop-dark.png)

One page at two addresses:

| Address | Needs | Back link |
|---|---|---|
| `/admin/settings/answers/:ontologyId/:messageId` | `data_agent:diagnostics` (the guard of the Answers card) | "Answers": the list with the filters and page it was left with. A pasted address has none, so the list opens on this ontology |
| `/ontologies/:id/answers/:messageId` | `ontologies:write` (checked by the page; without it nothing is requested) | "Review": `/ontologies/:id?section=review` |

Both mount `components/answers/AnswerDetail.tsx`. It calls `GET /api/ontologies/:id/answers/:messageId`. The list's **Open** and the Review tab's **Open the answer** lead here. The links to other answers of the chat stay on the same address family, and the page itself never links into Administration.

It shows:

- **Header:** the question as the title; who asked, when, the mode and the ontology's name (left out without `ontologies:read`).
- **Answer:** the chat's `ChatMessage` with `readOnly`: no feedback buttons, no "Investigate further", no follow-up suggestions, no way to answer a clarification. A failed answer shows its error.
- **Query:** the final SQL, with copy; "This answer ran no query." without one.
- **Conversation:** the answers of the same chat, oldest first, the current one marked and with a Follow-up chip when it is one. See below.
- **Feedback:** each rating with who, when, reason, comment and whether a review was asked; "No feedback yet" otherwise. A recorded review is summarised under it.
- **Verified query:** see below.
- **Run:** model (all models when several), duration, tokens (prompt and completion), model calls, mode. "Not recorded" for a value that was not stored. An outcome other than an answer is shown as a chip. No cost.
- **More:** the review action, "Download diagnostics" (only with `fullAccess`, see below) and the line "Opening this answer is recorded in the audit log."

From `md` it has two columns; below, one.

**Conversation without administrator access.** The page follows `fullAccess` of the response, not the permission: it is false for a reviewer, and for an administrator while Answers is off. The API then lists only the answers of the chat that have feedback or a review. The page says "Only answers with feedback or a review are listed.", and neither numbers them nor counts them in the heading. With `fullAccess` it lists every answer, numbered, under "Conversation · N questions".

**Review rule.** "Record the correct answer" opens the existing answer review dialog. It is offered only to a user with `ontologies:write`, and only when the answer has feedback or a review, as the API requires. It reads "Edit review" once a review exists. Such a user sees "The correct answer can be recorded once the answer has feedback." otherwise.

**Closed answers.** Each has its own sentence and no retry:

| Response | Title | Sentence |
|---|---|---|
| 403 | You cannot open this answer | You can open an answer of this ontology once someone gave feedback on it or reviewed it. |
| 404 | This answer is not available | It may have been deleted, or it is still being written. |
| 404 `ANSWER_OUTSIDE_HISTORY` (see [History window](#history-window)) | This answer is older than the history | Answers are shown for a limited time. This one was given before that. |

Any other failure shows an error with a retry.

**Audit.** Each time the API returns the answer it writes `data_agent.answer_viewed` (ids only). The page reads it again after a save or a review, so those are recorded too.

The Verified query card, first match wins:

| State | Card |
|---|---|
| An active verified query was saved from this answer | A "Verified" chip, who saved it ("by you" for the viewer) and when, a link to the ontology's Verified queries (`?section=verified`) |
| The verified query saved from this answer is disabled | "The verified query saved from this answer is disabled.", with the same link. No save button. The answer counts as "to verify" |
| The answer used a verified query (`verified: matched`) | "This answer used a verified query.", with the same link |
| It cannot be saved | The reason in words: no query was run, the checks failed, it joined several connections, or it did not finish. A clarification says that Knecta asked a question back. A Deep research report says that it can rest on several queries, so there is no single one to save; Deep research that could not answer says that. |
| It can be saved, but the user lacks `ontologies:write` | "You need permission to manage this ontology." |
| It can be saved, and the user has `ontologies:write` | **Save as verified query**: the existing dialog, prefilled with the question and SQL, with the answer as its source. The person can edit both. The query is checked read-only and dry-run before saving |

The chat's "Save as verified query" and this page share the dialog, request and confirmation (`components/data-agent/useSaveVerifiedQuery.tsx`). A save from the ontology's Review tab also sends the answer as the source ([#1017](https://github.com/marinoscar/knecta/issues/1017)), so that answer counts as verified too. The Review tab offers it under the same rule: each item of its queue carries the same `canSaveVerified`.

Two warnings are built in code (`components/data-agent/verifiedQuery.ts`). They never block saving:

- **Follow-up** (`followUp`: the question is not the first of its chat, as for a reply to a clarification): "This is a follow-up. Rewrite the question so it stands alone."
- **Period** (the question has words such as "last month", "this year", "yesterday" or "recent", and the SQL has a date written out): "The question says a relative period and the query has fixed dates." A date written out is a quoted date, a date built from numbers or a year compared with a number. Comments do not count.

This page shows them in the card and in its dialog. The dialog recomputes them as the question and SQL are edited; the follow-up one stays. The chat's own save dialog shows none, and neither do the dialogs of the Review tab and of Verified queries.

After saving, the card shows the "Verified" state:

![The same answer after it was saved as a verified query (sample data)](../ux/screenshots/web-admin-answer-saved-desktop-dark.png)

### Insights

![The Insights tab with its figures, ratings per week, reasons, quality by dataset and by AI model, unanswered topics and next steps (sample data)](../ux/screenshots/web-admin-answers-insights-desktop-dark.png)

For the ontology and period of the page header (the last 30 days by default), at `?tab=insights`. A period without a first day (All time, or chosen days with no From) sends `allTime=true`; the figures then start at the first answer counted. The figures come from the insights route, which the web asks with the display zone as `timeZone`; the web divides them and builds the lines of text ([Insights](#how-insights-counts) says what is counted).

From top to bottom:

- The days covered, and **Download data**: Excel or CSV of the answers of the period, whatever the list filters.
- **Tiles:** Helpful rate ("N of M rated answers"); Answers rated; Could not answer; Verified queries ("N helpful answers to verify"); Median duration; Tokens per answer (with the period total). No cost.
- **Ratings per week:** stacked columns, helpful and not right, with a table of the same numbers. The chart and its table show the newest 52 weeks at most.
- **Why answers were not right:** one bar per reason, and a link to the list filtered to "Not right". Answers without a reason are counted in a line below.
- **Quality by dataset:** Answers, Rated, Helpful rate, Verified queries.
- **By AI model:** Answers, Helpful rate, Median duration, Tokens per answer, with the rated count of each model below. A registered model is shown by its display name, any other by its recorded name. When two rows would read the same, the provider or the recorded name is added.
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
| Verify N helpful answers | `toVerify` is above 0 | The list, filtered to `outcome=answer`, `rating=up`, `verified=no` and `savable=yes` |
| Review N open requests | `openReviews` is above 0 | The ontology's **Review** section (`/ontologies/:id?section=review`), since the list has no filter for open requests |
| Add verified queries for a dataset | There is a weakest dataset | The ontology's **Verified queries** section (`?section=verified`) |
| Add data for a topic | A missing concept was recorded. Reason codes name no data to add, so they never give this line; the concept with the most questions is taken | The semantic model's datasets (`/semantic-models/:id/datasets`), or the ontology's glossary (`?section=glossary`) when the model is not known or the ontology has none |

States: a skeleton while loading; an error with retry; "No answers in this period" with **Show all time**; "No answers yet" for All time; a notice when the figures are cut (the newest answers only). On a phone the tiles are in two columns, the blocks in one, and the tables are cards.

<img src="../ux/screenshots/web-admin-answers-insights-phone-dark.png" alt="The Insights tab on a phone: tiles in two columns, then the chart, the bars and the tables as cards (sample data)" width="300">

### Settings

![Settings with the three switches, how long the history and usage are kept, a usage rebuild that runs and the download of the whole history (sample data)](../ux/screenshots/web-admin-answers-settings-desktop-dark.png)

The tab is shown with `system_settings:read`. Without `system_settings:write` it says it is read-only, its controls are disabled and there is no Save button. It reads and writes the system settings, not the Answers routes, so it works while Answers is off.

- **Answers for administrators** (`dataAgent.diagnostics.enabled`): on or off.
- **Feedback in chats** (`dataAgent.feedback.enabled`): on or off.
- **History** (`dataAgent.diagnostics.retentionDays`): 30, 90 or 180 days, 1 year, Keep everything, or **Other** with a number of days (0, or 7 to 3650).
- **Download the data:** Excel or CSV for every ontology, at most the newest 10,000 answers. The card says how many answers the file holds, or that it was cut. It is hidden without `data_agent:diagnostics`, and disabled while Answers is off.
- **Record question usage**, **Keep usage for** and **Rebuild usage:** see [QUESTION-USAGE.md](QUESTION-USAGE.md#settings).
- **Always recorded:** each answer stores its duration, tokens, model and outcome as part of the chat. The switches do not change that.

**Saving.** One **Save changes** and one **Discard** cover the switches and the history. Only the changed keys are sent. If the settings were changed elsewhere (409), they are read again, the person's edits stay and an error says to review and try again.

**Shorter history.** Saving asks for confirmation only when the days kept go down (Keep everything counts as the longest). It says the technical record of older answers is deleted for good at the next nightly run.

These controls replace the diagnostics settings on the Agent configuration page, which now links here.

**Answers off.** The Answers and Insights tabs say so and link to Settings; their ontology and period pickers are hidden. The page reads this from `GET /api/data-agent/features` (`diagnostics.enabled`), not from a 404: the Answers routes also answer 404 for an unknown ontology. If the features cannot be read, the tab is treated as on and shows its own error. The ontology's Review tab keeps working.

**Feedback off.** The chat reads `feedback.enabled` from the same route. No answer offers Helpful, Not right or Request review. A rating the owner already gave is shown as text, with no buttons.

## Where each value comes from

A value that was not recorded is shown as "Not recorded", never as 0. The API returns null, and the spreadsheet leaves the cell empty. Older answers have no run context, and a failed Deep research answer stores no tokens or duration.

| Value | Source |
|---|---|
| Question | The last `user` message of the chat at or before the answer. A reply to a clarification comes with the question it completes ([below](#the-question-of-a-reply)) |
| Follow-up | That message is not the first user message of its chat. So the answer to a clarification reply is always a follow-up |
| Outcome | The message status, `metadata.cannotAnswer` and `metadata.error`, as diagnostics derives it |
| Rating | `data_agent_answer_feedback`; any "down" wins |
| Reason | The reason of the newest "down" rating |
| Verified | `saved`: an **active** row of `data_agent_verified_queries` has this answer as `source_message_id`. A disabled one does not count. Else `matched`: `metadata.verifiedQueryUsed` is set. Else not verified |
| Provider | `metadata.diagnostics.context.provider` |
| Model | `metadata.diagnostics.context.modelsByPhase.default.model`; the list of models is the distinct models of all phases |
| Tokens | `metadata.tokensUsed` (prompt, completion, total) |
| Duration | `metadata.durationMs` |
| Model calls | `metadata.llmCallCount` |

### The question of a reply

When Knecta asks a question back, a person may answer only "ship date". That says nothing in a list, and is no question for a verified query. So for an answer with `metadata.resolvedQuestion.isReply`, `questionsOfAnswers` (`apps/api/src/data-agent/answer-question.ts`) gives the question asked before the first clarification of the chain, then one paragraph per reply:

```
Orders by month?

Clarification: ship date
```

- It is the rule of the chat (`askedQuestion` in `apps/web/src/components/data-agent/clarificationReply.ts`, #860): both prefill the same text for "Save as verified query". Keep the two in step.
- A reply sent from the clarification card carries its question already and is shown as it is. So is a reply whose clarification is not right before it, for example after a failed answer.
- It applies to the list, the conversation, one answer, both spreadsheets and the Review tab. The diagnostics files keep the message as it was sent.
- It costs one more read per page, without message text, and only when the page has such an answer.

## Routes

All are tagged `Answers`. While Answers is off they answer 404, with one exception: the one-answer route still serves a caller with `ontologies:write` an answer that has feedback or a review, so the Review tab keeps working.

| Route | Permission | Per user per minute | Audit action | State |
|---|---|---|---|---|
| `GET /api/ontologies/:id/answers` | `data_agent:diagnostics` | 120 | `data_agent.answers_listed` | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/summary?from=&to=` | `data_agent:diagnostics` | 120 | Not audited (counts only) | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/:messageId` | `data_agent:diagnostics`, or `ontologies:write` for an answer with feedback or a review | 20 | `data_agent.answer_viewed` | Built (ANS.2) |
| `GET /api/ontologies/:id/answers/export?format=xlsx\|csv` (list filters) | `data_agent:diagnostics` | 10, one counter with the diagnostics export | `data_agent.answers_exported` | Built (ANS.3) |
| `GET /api/data-agent/answers/export?format=xlsx\|csv&from=&to=` | `data_agent:diagnostics` | 10, the same counter | `data_agent.answers_exported` | Built (ANS.3) |
| `GET /api/ontologies/:id/answers/insights?from=&to=&allTime=&timeZone=` | `data_agent:diagnostics` | 30 | Not audited (counts and names only) | Built (ANS.7) |

The routes under `/api/ontologies/:id` need `use`, and `.../answers/:messageId` needs `edit`. `GET /api/data-agent/answers/export` names no ontology and checks no access: only administrators hold its permission. While a switch is off, a route answers 404 before the access check.

The full contract of the built routes is in [`../API.md`](../API.md#answers-ans2). The code is in `apps/api/src/data-agent/answers/`; the shared download counter is `data-agent/diagnostics/export-limiter.ts`.

**List** (`.../answers`)

- Paged (50 per page, at most 100), newest first. Filters: `from`, `to`, `outcome`, `mode`, `rating`, `signal`, `userId`, `verified=yes|no`, `savable=yes|no` and `model=<name>`. No free-text search.
- `verified=yes` matches an answer whose `verified` is `saved` or `matched`. `verified=no` matches an answer of outcome `answer` that is not verified; a refusal, a clarification, an error and a stopped answer match neither ([#1063](https://github.com/marinoscar/knecta/issues/1063)).
- `savable=yes` matches an answer that can be saved as a verified query: it is complete, it is not a Deep research report, its verification did not fail, it read one connection and it ran a query. `savable=no` matches an answer of outcome `answer` that cannot. It is the rule of `canSaveVerified` of one answer, written once in SQL (`IS_SAVABLE_SQL` in `answers.sql.ts`); the two are kept in step, and a test compares them on stored answers ([#1061](https://github.com/marinoscar/knecta/issues/1061)). The one-ontology download takes the filter too.
- `model` matches exactly, either the name people see (`modelName`: the display name, at that time, of the model that answered, #1393) or the name at the provider (`model`: the default model of the run). At most 200 characters. Filters are audited: a value with spaces, or in another form than a name at a provider, is audited as `display_name` only. In a logged request URL it is redacted.
- `modelName` is null for answers from before it was recorded (#1388); `model` still names them.
- Each item has the question (null when the chat has no user message before the answer), `followUp`, `userName`, mode, outcome, status, tier, duration, model calls, tokens, provider, model, all models, rating, reason, review flags, `verified`, `verifiedQueryId` and signals.
- `userName` is the chat owner's display name, never an email, or null.
- `tokens` is null when none was recorded: absent, or a stored total of 0 (the provider reported no usage). Duration, model and provider are null when not recorded.
- Audit meta: ontology id, filters, page, page size and counts.

**Summary** (`.../answers/summary`)

- `answers`, `rated`, `helpful`, `notRight`, `openReviews`, `cannotAnswer`, `toVerify`: counts of answers for `from` (inclusive) to `to` (exclusive).
- `toVerify` is outcome `answer`, rating `up`, not verified and savable: what the list returns for `outcome=answer&rating=up&verified=no&savable=yes`. A helpful Deep research report is not counted, because it can never be saved ([#1061](https://github.com/marinoscar/knecta/issues/1061)). It counts single answers. The [suggested verified queries](QUESTION-USAGE.md#suggestions) are groups of the same question, rated or not, so the two numbers need not match.

**One answer** (`.../answers/:messageId`)

| Caller | Answers on | Answers off |
|---|---|---|
| `data_agent:diagnostics` and `ontologies:write` | Any answer, whole conversation | An answer with feedback or a review; else 404 |
| `data_agent:diagnostics` only | Any answer, whole conversation | 404 |
| `ontologies:write` only | An answer with feedback or a review, else 403; only such answers in `conversation` | The same |
| Neither | 403 | 403 |

- Returns `fullAccess`, `summary`, `question`, `message` (as the chat returns it), `feedback` (with `userName`), `review`, `conversation` (oldest first, the opened one `current`), `verifiedQuery` (with `createdByUserName`) and `canSaveVerified`.
- `fullAccess` is true when the caller read the answer as an administrator (the "whole conversation" cells above), else false.
- Without `fullAccess`, `message.metadata` has no `diagnostics` and no `activity`, the technical record of the run, unless the chat is the caller's own. `summary` is the same for every caller, with its signal codes, model, tokens and duration.
- `verifiedQuery` is the query saved from this answer. A disabled one is returned with `status: "disabled"` and does not count as verified.
- `canSaveVerified` is `{ allowed, reason, sql }`, with `reason` `already_verified`, `not_finished`, `verification_failed`, `cross_connection` or `no_sql`. `already_verified` comes first: an active verified query was saved from this answer ([#1062](https://github.com/marinoscar/knecta/issues/1062)). A disabled one does not count, nor does an answer that only used a verified query (`verified: matched`). It is the server form of the web's `savableSqlOf`; the two are kept in step. The items of the review queue (`GET /api/ontologies/:id/answer-feedback`) carry it too. A Deep research report is `no_sql`: no single query gives its result.
- 404 for an unknown answer, another ontology, a benchmark chat or an answer still being written.
- 404 `ANSWER_OUTSIDE_HISTORY` for an answer older than the [history window](#history-window) that no review keeps; such answers are also left out of `conversation`.
- Order of checks: access to the ontology (`edit`: 404 without, 403 `ACCESS_LEVEL_REQUIRED` with `use`), permissions, switch, ontology, message, reviewer access, then window. So a reviewer without access gets 403 for an old answer too.

**Also**

- Saving uses the existing `POST /api/ontologies/:id/verified-queries`. A second save from an answer that has an active verified query is 409 `ANSWER_ALREADY_VERIFIED`, with `details.verifiedQueryId` of the existing one; nothing is created. After that one is disabled or deleted, the answer can be saved again. Enabling a disabled one while another from the same answer is active is the same 409.
- The existing `/api/ontologies/:id/diagnostics` routes, the owner's diagnostics routes, the bundle format and the CLI (`app data-agent diagnostics`) do not change.

## Settings

| Key | What it does | What it does not do |
|---|---|---|
| `dataAgent.diagnostics.enabled` (existing, default true) | "Answers for administrators and diagnostics downloads". Closes the administrator's path only: the Answers routes and the diagnostics downloads answer 404. A reviewer with `ontologies:write` can still open an answer that has feedback or a review | It deletes nothing and does not stop recording |
| `dataAgent.feedback.enabled` (new, default true) | Off: no feedback buttons in chats, and saving a rating answers 403 `FEEDBACK_DISABLED` | It keeps stored ratings. They stay visible to reviewers and in Answers, and a person can still remove their own |
| `dataAgent.diagnostics.retentionDays` (existing, default 90; 0 keeps everything; else 7-3650) | Deletes the detailed technical record of older answers, as today, and becomes the **history window** | It never deletes a chat, message, rating or review |

### History window

The window goes back `dataAgent.diagnostics.retentionDays` days from now (`0`: no window). It applies to the list, the summary, one answer, both spreadsheet downloads and Insights. It hides answers and deletes nothing.

- An answer whose review is marked to keep (`keep_traces`) is exempt: it keeps its technical record and stays visible however old it is, when it is inside the period asked for.
- The list's `historyFrom` is the cutoff when it cuts the period asked for (no `from`, or an earlier one), else null. The summary and the downloads leave out the same answers.
- One answer older than the cutoff is 404 `ANSWER_OUTSIDE_HISTORY`, for administrators and reviewers.
- Insights moves `period.from` to the cutoff when it was earlier. A period that ends before the cutoff becomes empty (`period.from` equals `period.to`); kept answers in the period asked for still count. Ratings per week lists every week from `period.from` and, before it, only the weeks with kept rated answers. Without `from`, it asks for the last 30 days.
- Insights with `allTime=true` counts what the list shows without `from`: every answer in the window and the kept ones. `period.from` is the oldest answer counted, so there are no empty years with `0`, and the period ends at `to`, else now; without answers it is empty. Weeks between a kept answer and the cutoff are not listed, as above: their answers are hidden, which is not zero. With `from` it is 400.

The `/diagnostics`, answer-feedback and answer-reviews routes have no window, so the review queue can list an answer that Answers no longer opens.

## The spreadsheet

One row per answer, newest first. Columns, in order:

`asked_at` (ISO 8601, UTC), `asked_by` (display name, else user id; never an email), `question`, `follow_up`, `mode`, `outcome`, `rating`, `reason`, `review_requested`, `verified`, `provider`, `model_name` (the display name), `model` (the name at the provider), `tokens_prompt`, `tokens_completion`, `tokens_total`, `duration_seconds`, `model_calls`, `signals`, `chat_id`, `message_id`.

- The all-ontologies file adds `ontology_id` and `ontology`. It leaves out ontologies that are being deleted.
- The ontology's download takes the list filters without paging; the all-ontologies download takes `from` and `to` only.
- At most 10,000 rows. The response headers say the count, the total and whether it was cut.
- A value that was not recorded is an empty cell.
- Excel (`.xlsx`, the default) or CSV (UTF-8 with a byte order mark, CRLF). A text is never read as a formula: a string cell in Excel, a leading `'` in CSV. The CSV file also gets a `'` before `=`, `+`, `-` or `@` that follows `;`, a tab or a line break inside a text (spaces or quotes may stand between), because a spreadsheet with another separator can start a cell there. So a list item on its own line reads `'- item`. Numbers are not changed.
- An Excel cell holds 32,767 characters; a longer text is cut with a note. The CSV file has it whole.
- Left out: comments, SQL, answer text, review notes and cost.
- File names: `answers-ontology-<ontologyId>.<format>` and `answers-all.<format>`.
- One count of 10 downloads per user per minute for both routes and the diagnostics export of an ontology.
- No request budget: no warehouse or model is reached.

## How Insights counts

- `rated`, `helpful` and `notRight` count **answers**. If an answer has any "down" rating, it counts as not right.
- The API returns counts. The web divides them. A rate over fewer than 5 rated answers shows the counts and "too few to judge".
- Medians and averages ignore values that were not recorded.
- `toVerify` ("N helpful answers to verify") counts as the summary does: outcome `answer`, rating `up`, not verified, and savable as a verified query. The query of Insights reads `savable` for each answer with the SQL rule of the list filter, so the two figures are equal for a period.
- At most 50,000 answers of the period, newest first; beyond that the result says it was cut.

| Block | How it is counted |
|---|---|
| Ratings per week | ISO weeks starting on Monday in the `timeZone` of the request (default `UTC`), each named by its Monday as a calendar day of that zone. The zone changes only this grouping. A week with no rating shows zeros |
| Why answers were not right | By the five reason codes, most first |
| Quality by dataset | By the datasets in the answer's evidence. An answer counts under **each** dataset it read, so rows can add up to more than the total. The lowest helpful rate with at least 5 rated answers is marked "Weakest" |
| Verified queries per dataset | The API counts the ontology's active verified queries whose SQL reads the dataset (the SQL is only read in code, and sent nowhere). A query counts under each dataset it reads. Null when it cannot be told (the semantic model could not be read, or no longer has the dataset), never 0. The total of verified queries ignores the period |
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

## Known limits

- **The review queue has no history window.** The Review tab can list an old rated answer that then opens as "This answer is older than the history".
- **A query of a Deep research answer cannot be saved** from the answer page or the Review tab.
- **Downloads hold at most 10,000 answers**, the newest ones; the diagnostics files of the list hold at most 500.
- **The diagnostics files start at the history's start**, so an older answer that a review keeps is in the list and the spreadsheets but not in them. Its own page still offers its diagnostics.
- **Insights counts at most 50,000 answers** of the period, the newest ones, and says when it was cut.
- **Large downloads are slow:** building the largest Excel file blocks the API process for about 1 second, and 10,000 answers in one single chat take about 25 seconds to build.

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
| ANS.13 | [#1040](https://github.com/marinoscar/knecta/issues/1040) Fixes of the final review of the epic | API, web | ANS.10 |

Order: ANS.1 to ANS.4, then ANS.5 and ANS.7 in either order, then ANS.6, ANS.8, ANS.9, and ANS.10 last.
