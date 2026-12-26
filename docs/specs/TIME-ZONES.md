# Time zones

**Status:** Built. Epic [#1145](https://github.com/marinoscar/knecta/issues/1145). Where the build changed a decision, see [Decisions changed during the build](#decisions-changed-during-the-build). The deprecated schedule keys are removed by [#1203](https://github.com/marinoscar/knecta/issues/1203), after the next release.

The screenshots are the product with invented people and dates. The pictures drawn before the build are under [Design mocks](#design-mocks).

## What it is for

- **Store** every time in UTC, as today.
- **Show** every time to each person in the time zone of their profile.
- **Cut** date filters at that person's midnight.
- **Set** administrator schedules as a clock time in a time zone, not in UTC.
- **Count** the Data Agent's "today" on the asker's day.

The change history design (epic [#1146](https://github.com/marinoscar/knecta/issues/1146)) depends on this one: its screens show who changed what and when.

## Words

| Word | Meaning |
|---|---|
| Instant | A point in time. Stored and sent as ISO 8601 in UTC, for example `2026-12-26T15:14:00.000Z` |
| Time zone | An IANA zone id, for example `America/Mexico_City`, or `UTC`. Never a fixed offset such as `-06:00` |
| Profile time zone | The zone a person saved in their settings. It may be empty |
| Display zone | The zone the web app formats with: the profile time zone, else the browser's zone |
| Calendar day | A day written `YYYY-MM-DD` in one zone |
| UTC day | A calendar day of UTC. The daily AI cap and AI usage use it |
| Schedule zone | The zone stored with an administrator's schedule |

## The rules

| What | Rule |
|---|---|
| Store | UTC. Every timestamp column is already `timestamptz`. Nothing stored is rewritten when a person changes their zone |
| Transport | The API takes and returns ISO 8601 instants with `Z` (an input may carry another offset; it is read as that instant). No response field is formatted text |
| Show | In the display zone, through one module. Daylight saving time comes from the zone's rules. The exact local time and the UTC time are one hover, focus or tap away |
| Filter | "Today", "Last 7 days" and From/To days are cut at the person's midnight and sent as UTC instants |
| Schedule | A clock time and a zone are stored. The server works out the instant of each run |
| Export | Files, downloads and JSON hold UTC |
| UTC days by design | The daily AI cap and AI usage stay UTC days, and the screen says "UTC day" |
| Warehouse data | A date or time that is a value of the user's data is never converted |

## Findings

Read on 2026-12-26, **before the build**: they describe the code as it was then, line numbers included.

| # | Finding | Evidence |
|---|---|---|
| 1 | Every timestamp column is `timestamptz` (180); the one other date column is a calendar day, `usage_date` | `apps/api/prisma/schema.prisma:2254` |
| 2 | No setting, route or screen holds a time zone | `apps/api/src/common/schemas/settings.schema.ts:14-36` |
| 3 | `PATCH /api/user-settings` merges field by field and the response is built field by field: a new key is dropped unless it is added to both | `apps/api/src/settings/user-settings/user-settings.service.ts:94`, `:142` |
| 4 | A Profile page exists at `/settings/profile` (name and picture only) | `apps/web/src/config/userSettingsSections.ts:22`, `apps/web/src/pages/settings/ProfileSettingsPage.tsx` |
| 5 | `GET /api/auth/me` is shaped in one method and has no settings in it except sign-in data | `apps/api/src/auth/auth.service.ts:804`, `apps/api/src/auth/auth.responses.ts` (`CurrentUser`) |
| 6 | The web app has no shared date helper: dozens of formatting calls in more than 60 files, in the browser's zone, with the browser's locale in some and `en-GB` in others | [Sweep plan](#sweep-plan) |
| 7 | "Today" and "yesterday" are worked out four times in the browser's zone | `apps/web/src/pages/ChatsPage.tsx:37-90`, `components/data-agent/ChatSidebar.tsx:64-83`, `components/shell/workInProgressText.ts:123-124`, `components/ontologies/doctor/doctorTime.ts:3-25` |
| 8 | Answers periods are cut at the browser's midnight, not at a chosen zone | `apps/web/src/components/answers/useAnswersAddress.ts:44-66`, `apps/web/src/services/diagnostics.ts:95-110` |
| 9 | Insights groups answers into ISO weeks of UTC | `apps/api/src/data-agent/answers/insights.ts:170-173`, `:302` |
| 10 | AI usage takes and returns UTC days | `apps/api/src/ai-usage/dto/ai-usage-query.dto.ts:15-37`, `apps/web/src/components/ai-usage/period.ts` |
| 11 | The only schedule an administrator sets is the Ontology Doctor's: `quickTimeUtc`, `fullWeekday`, `fullTimeUtc` | `apps/api/src/common/schemas/settings.schema.ts:905-915` |
| 12 | Its slots are computed in UTC and read by one task, every 15 minutes | `apps/api/src/ontologies/doctor/doctor-schedule.ts:35-42`, `doctor-schedule.task.ts:67` |
| 13 | The other `@Cron` tasks have fixed expressions in code and no `timeZone` option, so they run on the server process's clock (UTC in the shipped containers) | `auth/tasks/token-cleanup.task.ts`, `oauth/oauth-cleanup.task.ts:27`, `ai-usage/retention/ai-usage-retention.task.ts:10`, `data-agent/diagnostics/trace-retention.task.ts:14` and six more |
| 14 | The Data Agent's "today" is the UTC day the run started | `apps/api/src/data-agent/agent/agent.service.ts:487-488`, `prompts/output-rules.prompt.ts:35-52` |
| 15 | No prompt tells the model to write literal dates, so SQL may use the warehouse's `CURRENT_DATE`; code evaluates `CURRENT_DATE` as "today" | `apps/api/src/data-agent/agent/utils/date-expression.ts:334-338` |
| 16 | Period coverage takes the day of a stored range from the UTC text of its refresh time | `apps/api/src/data-agent/agent/utils/period-coverage.ts:448` |
| 17 | MCP's `ask_question` description says "today (UTC)" | `apps/api/src/mcp/mcp-tools.service.ts:152` |
| 18 | No email is sent today: the email channel is a stub that throws and reports itself off. The only caller of `notify` is the Doctor alert, one call per administrator | `apps/api/src/notifications/channels/email.channel.ts:8-16`, `apps/api/src/ontologies/doctor/doctor-alert.service.ts:61-75` |
| 19 | The CLI prints local text in six commands and UTC text in two | `tools/app/src/commands/{benchmarks.ts:197,users.ts:106,storage.ts:51,auth.ts:130,sync.ts:25,allowlist.ts:72}`; `doctor.ts:199`, `data-agent.ts:333` |
| 20 | Exports write ISO 8601 UTC or say "UTC" | `data-agent/usage/usage-export.ts:54`, `data-agent/answers/answers-export.ts:32`, `ai-usage/ai-usage-export.service.ts:198`, `ontologies/doctor/doctor-export.ts:608-761` |
| 21 | The PAT dialog previews the expiry with local calendar arithmetic; the server uses UTC arithmetic. They can differ by an hour across a clock change | `apps/web/src/components/pat/patExpiry.ts:12-30`, `apps/api/src/pat/pat-expiry.ts:17-35` |
| 22 | Neither the API, the web app nor the CLI depends on a date library. The API image is `node:20-slim` (full ICU), so `Intl` has every zone | `apps/api/Dockerfile:8`, the three `package.json` files |
| 23 | `Intl.supportedValuesOf('timeZone')` does not list `UTC`, and may list an old name and not the new one (`Asia/Calcutta`, not `Asia/Kolkata`) | Checked on Node 22.24 |
| 24 | The platform packages are not adopted: epic [#786](https://github.com/marinoscar/knecta/issues/786) was closed as not planned | Issue state; no `@marinoscar/*` dependency |

### Why a small module of our own

Another console of the same owner takes its zone store from the shared package `@marinoscar/platform-web/timezone/headless` and adds three small files on top (`ui/time.ts`, `ui/RelativeTime.tsx`, date filters in `components/runFilters.ts`).

**Knecta writes the same small module itself** and does not add the package:

- `@marinoscar/platform-web` (`0.1.0-next.47`) has peer dependencies on React 19, MUI 9, Zod 4 and React Router 7, and the platform needs Node 24. Knecta has React 18, MUI 5, Zod 3, React Router 6 and Node 20.
- The adoption epic (#786) was closed as not planned. Adding one package for dates would reopen that work.
- What is needed is a zone store and a few `Intl` functions, about 200 lines.

The names and behaviour follow that console's, so a later adoption is a change of import. One difference: "yesterday" is the previous calendar day, not "now minus 24 hours", which is wrong on a day with a clock change.

## The profile time zone

### Data model

One optional key in the user's settings JSON (`user_settings.value`). No migration.

```ts
// userSettingsSchema
timeZone?: string;   // an IANA zone id or "UTC"; absent: not chosen
```

| | |
|---|---|
| Default | Absent |
| Shown when absent | The browser's zone, with a notice on the Profile page |
| Server when absent | UTC (Data Agent, emails) |
| Changed by | The person only, through their own settings. No administrator route sets it |

### Which values are accepted

`isValidTimeZone(value)` accepts:

1. `UTC`;
2. a name in `Intl.supportedValuesOf('timeZone')`;
3. another name of the form `Area/Place` that `Intl.DateTimeFormat` accepts and resolves to `UTC` or to a name in that list. This accepts `Asia/Kolkata` and `Asia/Calcutta` alike (finding 23).

Everything else is **400**: an offset (`+02:00`), an abbreviation (`CST`), a name `Intl` refuses, an empty string, more than 64 characters. The value is stored as sent.

### API

| Route | Change |
|---|---|
| `GET /api/user-settings` | Returns `timeZone` when set |
| `PATCH /api/user-settings` | `timeZone: "America/Bogota"` sets it; `timeZone: null` removes it; an absent key keeps it. 400 for an unknown zone |
| `PUT /api/user-settings` | Takes `timeZone`; a body without it removes it, as with every optional key. 400 for an unknown zone |
| `GET /api/auth/me` | Adds `timeZone: string \| null`, so the web app and the CLI have it in one call |

`If-Match` and the permissions do not change. A change of settings is not audited, as today.

### Profile screen

![Settings, Profile in the dark theme: the display name and picture, a notice that the browser's time zone is used, the zone search with each zone's offset and time now, the preview in local and UTC time, and where the zone is used](../ux/screenshots/web-settings-profile-desktop-dark.png)

*Settings → Profile before a zone is chosen.*

<img src="../ux/screenshots/web-settings-profile-saved-phone-dark.png" alt="The Profile page on a phone with a saved time zone: the chosen zone first in the list, no notice, and the preview" width="320">

*On a phone, with a saved zone.*

The page at `/settings/profile` keeps the display name and picture it has today and adds, below them:

- **Notice**, only when no zone is saved: "Knecta is using your browser's time zone. You have not chosen one yet. Detected: America/Mexico_City (UTC−6)." and the button **Use this time zone**, which saves the detected zone at once.
- **Time zone** card. A field "Search a city or a zone" and a list. Each row: the zone id, its offset now and the time there now. The chosen zone is listed first, so it is in sight without scrolling. `UTC` is last, under a divider, and always listed. Text: "Daylight saving time is applied by the zone, so a time is right in summer and in winter."
  - The search ignores case, treats `_` as a space and matches the zone id. Where the browser can list the zones of a country (`Intl.Locale.prototype.getTimeZones` or `timeZones`), it also matches the English country name, so "mex" finds `America/Tijuana`. Elsewhere it matches ids only.
  - The list shows at most 50 rows and says how many more match.
- **Preview** card: "Your time" and "UTC, as stored" for the current moment in the selected zone, and "How a list shows it": three example times in the relative format.
- **Where it is used** (a side panel on a desktop, below on a phone): every date on screen; recent times read naturally; date filters; schedules; files and the API stay in UTC. "Changing it later only changes how times are shown. Nothing stored is rewritten."
- **Save**, inside the **Time zone** card, stores the selected zone. The app then reads `/auth/me` again, so every time on screen follows without a reload.

The card description becomes "Your display name, picture and time zone."

### The notice

No banner appears on other pages. Until a person chooses a zone:

- the Profile page shows the notice above;
- the line over a list of times (below) says "your browser's time zone" instead of "your time zone".

## The shared time module

Web only. Files:

| File | Holds |
|---|---|
| `apps/web/src/ui/timeZone.ts` | The display-zone store and the zone math |
| `apps/web/src/ui/time.ts` | The formatters |
| `apps/web/src/ui/DateTime.tsx`, `RelativeTime.tsx`, `TimeZoneNote.tsx` | The components |
| `apps/web/src/components/shell/TimeZoneSync.tsx` | Feeds the store from the signed-in user |

All are exported from `apps/web/src/ui/index.ts`.

### Zone store and math

```ts
export function browserTimeZone(): string;                       // "UTC" when the browser gives none
export function setPreferredTimeZone(zone: string | null): void; // null or invalid: the browser's zone
export function getDisplayTimeZone(): string;
export function useDisplayTimeZone(): string;                    // re-renders on change
export function isValidTimeZone(zone: string): boolean;
export function listTimeZones(): string[];                       // supportedValuesOf, then "UTC"

export type DateInput = string | number | Date | null | undefined;
export function toValidDate(value: DateInput): Date | null;
export function zonedDateKey(value: DateInput, zone?: string): string | null; // "2026-12-26"
export function addDays(dayKey: string, days: number): string;
export function zoneOffsetMinutes(zone: string, at: DateInput): number;       // Madrid in December: 60
export function zonedTimeToInstant(dayKey: string, time: string, zone: string): Date; // time "HH:mm"
export function startOfZonedDay(dayKey: string, zone: string): Date;
export function dayRangeInstants(range: { from?: string | null; to?: string | null }, zone: string): { from?: string; to?: string };
```

`zonedTimeToInstant` follows the [daylight saving rule](#daylight-saving) of schedules. `startOfZonedDay(day)` is `zonedTimeToInstant(day, '00:00')`; where midnight is skipped, the day starts at the first instant after the gap. `dayRangeInstants` returns `from` = start of the first day (included) and `to` = start of the day after the last day (excluded).

The signed-out pages (sign-in, a shared chat, device activation) use the browser's zone.

### Formatters

Locale `en-US`, 24-hour clock. The words are English. An empty or invalid value gives `n/a` and never throws. An unknown zone falls back to UTC.

```ts
export const NO_DATE = 'n/a';
export interface FormatOptions { timeZone?: string; }
export function formatDateTime(value: DateInput, o?: FormatOptions): string;
export function formatDate(value: DateInput, o?: FormatOptions): string;
export function formatMonth(dayKey: string, o?: { year?: boolean }): string;   // a group heading, never converted
export function formatDayMonth(value: DateInput, now?: DateInput, o?: FormatOptions): string;
export function formatTime(value: DateInput, o?: FormatOptions & { seconds?: boolean }): string;
export function formatUtc(value: DateInput): string;
export function formatRelative(value: DateInput, now?: DateInput, o?: FormatOptions): string;
export function formatDayTime(value: DateInput, now?: DateInput, o?: FormatOptions): string;
export function formatOffset(zone: string, at?: DateInput): string;
export function formatZoneLabel(zone: string, at?: DateInput): string;
export function formatCalendarDay(dayKey: string, o?: { year?: boolean }): string; // never converted
export function formatFileDay(value: DateInput, o?: FormatOptions): string;        // for a file name
```

Examples for the instant `2026-12-26T15:14:07Z`, zone `America/Mexico_City`, now `2026-12-26T18:14:00Z`:

| Function | Result |
|---|---|
| `formatDateTime` | `Dec 26, 2026, 09:14` |
| `formatDate` | `Dec 26, 2026` |
| `formatMonth('2025-11-04', { year: true })` | `November 2025` (`November` without the year) |
| `formatDayMonth` | `Dec 26` (`Dec 26, 2025` in another year) |
| `formatTime` | `09:14`; with seconds `09:14:07` |
| `formatUtc` | `Dec 26, 2026, 15:14 UTC` |
| `formatRelative` | `2 h ago` (2 h 59 min ago, rounded down) |
| `formatDayTime` | `today 09:14` |
| `formatOffset` | `UTC−6` (a minus sign, U+2212); `UTC+5:30`; `UTC+0` |
| `formatZoneLabel` | `America/Mexico_City (UTC−6)` |
| `formatCalendarDay('2026-12-25')` | `Dec 25, 2026` in every zone |
| `formatFileDay` | `2026-12-26` |

**`formatRelative`**, in this order:

| Case | Text |
|---|---|
| Less than a minute away | `just now` |
| Less than an hour away (also across midnight) | `5 min ago`, `in 5 min` |
| Same calendar day | `3 h ago`, `in 3 h` (rounded down) |
| The previous calendar day, in the past | `yesterday 17:40` |
| The next calendar day, in the future | `tomorrow 09:00` |
| Same year | `Dec 22, 16:20` |
| Another year | `Dec 22, 2025, 16:20` |

**`formatDayTime`** is for a moment where the clock time matters, such as a next run: `today 19:00`, `yesterday 17:40`, `tomorrow 06:00`, else `Dec 22, 16:20` (with the year when it differs).

Days are calendar days of the zone: yesterday means the person's yesterday.

### Components

`<RelativeTime value prefix? interactive? />` and `<DateTime value format="dateTime"|"date"|"time"|"dayTime" interactive? />` render a `<time dateTime="…Z">`.

- **Pointing at it, focusing it, or tapping it on a phone** shows a tooltip with two lines: the exact local time and the UTC time (`Dec 26, 2026, 09:14` / `Dec 26, 2026, 15:14 UTC`).
- It is focusable (`tabIndex=0`), the tooltip describes it (`aria-describedby`; the visible text stays its name), Escape closes it, and a tap keeps it open for four seconds.
- Inside a link or a button, pass `interactive={false}`: no focus stop and no tap handling, and the two lines are the `title`. A screen with such a row shows the exact time on the page it opens.
- An empty or invalid value renders `n/a`, with no tooltip.
- Relative text refreshes once a minute from one timer shared by all instances, which stops while the tab is hidden.
- Both re-render when the display zone changes.

A string that is built outside React (a chart label, a file name) uses a formatter; the component that shows it calls `useDisplayTimeZone()`.

`<TimeZoneNote />` is one line: "Times are shown in your time zone, **America/Mexico_City (UTC−6)**, and stored in UTC. Point at a time to see it in UTC. **Change time zone**" (a link to `/settings/profile`). Without a saved zone it says "your browser's time zone"; on a phone, "Tap a time". It stands above the change history list (epic #1146), the Answers list and the Ontology Doctor history.

![Administration, Users: the Added column in the reader's time, and a tooltip on one time showing the local time and the UTC time](../ux/screenshots/web-list-time-tooltip-desktop-dark.png)

*A time in a list, pointed at: the reader's zone is `America/Bogota`, so 16:34 local is 21:34 UTC.*

### The test that forbids other formatting

`apps/web/src/__tests__/architecture/date-formatting.test.ts` reads the project with the TypeScript compiler API (already a dev dependency), so it can tell a date's `toLocaleString()` from a number's. It fails on, outside `ui/time.ts` and `ui/timeZone.ts`:

- `toLocaleString`, `toLocaleDateString`, `toLocaleTimeString` on a `Date`;
- `toDateString`, `toTimeString` on a `Date`;
- `new Intl.DateTimeFormat`, `Intl.DateTimeFormat(...)`, `Intl.RelativeTimeFormat`;
- the local getters and setters of a `Date` (`getFullYear`, `getMonth`, `getDate`, `getDay`, `getHours`, `getMinutes`, `setDate`, `setMonth`, `setHours`);
- `toISOString().slice(` (a hand-made UTC day).

One list sits in the test, **`ALLOWED`**: file, the rules it may break and the reason, for code that is not formatting (the UTC days of AI usage; the UTC arithmetic of the PAT expiry preview, listed with no rule). The test fails on an entry whose file is gone or whose reason is empty. During the sweeps a second list, `PENDING`, held the files not yet converted; it ended empty and was removed.

The CLI has its own scan of the same kind, `tools/app/test/time-scan.spec.ts`: only `utils/time.ts` formats a date (and `lib/token-budget.ts` keeps its "12:00 AM UTC").

Durations and countdowns (`Elapsed`, `formatDuration`, `formatTimeUntil`) are not dates and stay.

## Sweep plan

Each batch was one issue; this is the plan they worked from. Files are under `apps/web/src/`.

| Batch | Files |
|---|---|
| **Everyday screens** | `pages/HomePage.tsx` (the greeting uses the hour of the display zone), `components/home/{AttentionList,RecentChats,OntologyStatusLine}.tsx`, `pages/ChatsPage.tsx`, `components/data-agent/{ChatSidebar,ChatHeader,EvidenceReceipt,ShareDialog}.tsx`, `components/shell/workInProgressText.ts`, `ui/StepProgressCard.tsx`, `pages/settings/{SignInSecurityPage,ConnectedAppsPage,AccessTokensPage}.tsx`, `components/pat/{patExpiry.ts,CreatePatDialog.tsx}`, `components/user/UserProfileCard.tsx` |
| **Build screens** | `pages/{ConnectionsPage,DataImportsPage,SemanticModelsPage,SemanticModelDetailPage,OntologiesPage}.tsx`, `components/semantic-models/{AgentLog.tsx,runs/RunStatusLine.tsx,runs/runReport.ts,regeneration/SchemaDriftDialog.tsx}`, `services/semanticModelSuggestions.ts` (`formatContextDate`), `components/ontologies/{AnswerFeedbackReviewPanel,AnswerReviewSummary,VerifiedQueriesPanel,ValueIndexStatus}.tsx`, `components/ontologies/deletion/deletionText.ts`, `components/ontologies/graph/{graphPng.ts,useGraphPng.tsx}`, `components/ontologies/doctor/{doctorTime.ts,DoctorHistory,DoctorFindingMarks,DoctorFindingDetail,DoctorFindingCard,DoctorVerdictCard,DoctorAcknowledgement}.tsx` |
| **Administration screens** | `components/admin/{UserList,AllowlistTable,LlmProviderTestChecks}.tsx`, `pages/admin/{SystemSettingsFrame,AboutPage,BenchmarkDetailPage}.tsx`, `components/oauth/OAuthClientsSection.tsx`, `components/benchmarks/{format.ts,suite/SuiteLayerCards.tsx,compare/CompareSideCards.tsx,ComponentChecksSection.tsx}`, `components/answers/{format.ts,AnswerDetail,AnswersDownloadMenu,AnswersListTab,AnswersSettingsTab,ElementsUsed,QuestionGroups,SuggestedVerifiedQueries,insightsView}`, `components/ai-usage/{period.ts,AiBudgetNotice.tsx,HistoryNotice.tsx}`, `pages/admin/AiUsagePersonPage.tsx`, `pages/settings/AiUsageSettingsPage.tsx` |
| **With the schedule screen** | `components/ontologies/doctor/{doctorScheduleTime.ts,DoctorScheduleSection.tsx}`, `components/admin/OntologyDoctorSettingsForm.tsx` |

The architecture test, not this table, is the complete list. `utils/formatRelativeTime.ts` is deleted. `components/data-agent/PeriodCoverageSection.tsx` prints dates of the data and does not change.

Format changes people will see: one style everywhere (`Dec 26, 2026, 09:14`), where screens used the browser's locale or `en-GB` before. Tests that assert the old text are updated.

## Date filters

| Filter | Where | Rule |
|---|---|---|
| Last 7, 30, 90 days (Answers list, Insights, Questions) | `useAnswersAddress.periodFromParams`, `services/diagnostics.filterParams` | From the start of (today − N + 1) in the display zone; no end |
| Choose days (the same screens, From and To) | The same | `dayRangeInstants`: start of From (included) to start of the day after To (excluded) |
| All time | The same | No change |
| Download of answers and diagnostics from those screens | `AnswersDownloadMenu` | The same instants as the list |
| Download of every answer (Answers → Settings) | `AnswersSettingsTab` | No date filter; no change |
| `GET /api/ontologies/:id/diagnostics`, `.../answers`, `.../answers/summary`, both exports | `from`, `to` | Already instants with an offset. No change |
| `GET .../answers/insights` | `from`, `to`, `allTime` | Instants as before. **New `timeZone`** (optional, validated, default `UTC`): the zone ISO weeks are cut in. The response echoes it; `weekStart` is the Monday as a calendar day of that zone |
| Question usage routes and suggestions (`.../answers/usage/*`, `.../suggestions`) | `from`, `to` | Already instants; the default stays "the last 30 (or 90) times 24 hours". The web sends day boundaries of the display zone. No API change |
| "Today", "Yesterday", "Previous 7 days" groups of chats | `ChatsPage`, `ChatSidebar` | Calendar days of the display zone |
| "Finished today" of work in progress | `workInProgressText.finishedToday` | Since the start of today in the display zone |
| AI usage From and To, "Today" against the cap, the export | `/api/ai-usage/*` (`from`, `to` as `YYYY-MM-DD`) | **UTC days, unchanged.** Labels say "UTC". The reset time also shows the local clock: "12:00 AM UTC (18:00 for you)"; the bracket is left out when the zone's offset from UTC is 0 |
| Benchmarks, Doctor history, lists with pages | No date filter | Nothing to do |
| Change history "Last 90 days" | Epic #1146 | Uses `dayRangeInstants` |
| CLI `--from`, `--to` | `app data-agent diagnostics`, `app ai-usage` | **Unchanged**: a plain day is midnight UTC (diagnostics) or a UTC day (AI usage), as documented; scripts depend on it |

The address of a page keeps calendar days (`?from=2026-12-01`), so a link means "these days of the reader".

## Schedules

One schedule screen exists today: the Ontology Doctor's two times, system settings for every ontology. The fixed maintenance crons are not administrator settings; the same work pins them to `timeZone: 'UTC'` so a server's `TZ` cannot move them.

![Administration, Ontology Doctor: each schedule with a clock time and a time zone, the UTC time, the next run in the reader's time, a notice on the schedule that is not in the reader's zone, and how schedule times work](../ux/screenshots/web-admin-ontology-doctor-desktop-dark.png)

*Administration → Ontology Doctor. The full examination is set in `Europe/Madrid` by another administrator.*

![The Schedule section of an ontology's Doctor tab: each check-up titled in the reader's time, with the schedule's zone when it differs, the UTC time and the next run](../ux/screenshots/web-ontology-doctor-schedule-desktop-dark.png)

*The same schedules on an ontology's Doctor tab, read only.*

### Data model

`ontologyDoctor.schedule` in the system settings JSON. No migration.

| Key | Default | Allowed |
|---|---|---|
| `enabled` | `true` | boolean |
| `quickTime` | `"06:00"` | `HH:mm`, 00:00-23:59, a clock time in `quickTimeZone` |
| `quickTimeZone` | `"UTC"` | A valid zone |
| `fullWeekday` | `0` | 0-6, 0 is Sunday, a weekday **in `fullTimeZone`** |
| `fullTime` | `"02:00"` | `HH:mm` in `fullTimeZone` |
| `fullTimeZone` | `"UTC"` | A valid zone |
| `quickChangedByUserId`, `quickChangedAt`, `fullChangedByUserId`, `fullChangedAt` | absent | Written by the server only, when the time, weekday or zone of that schedule changes |

### Existing schedules

They keep running at the same instant.

- **Reading.** A stored block with `quickTimeUtc` and no `quickTime` is read as `quickTime = quickTimeUtc`, `quickTimeZone = "UTC"`; the full one the same way. `fullWeekday` needs no change in UTC. Nothing rewrites the row until someone saves.
- **For one release:**
  - responses still carry `quickTimeUtc` and `fullTimeUtc`, computed: the UTC clock of the next slot;
  - a write of `quickTimeUtc` without `quickTime` and `quickTimeZone` sets `quickTime` and zone `UTC` (the same for full); when the new keys are in the body, the old one is ignored;
  - a save also stores `quickTimeUtc` and `fullTimeUtc` computed, so a rollback runs at the right time.
- Limit of a rollback: the old code reads `fullWeekday` as a UTC weekday. A full schedule whose zone puts it on another UTC day runs one day off until it is saved again.
- `fullWeekday` in responses is the stored weekday, in `fullTimeZone`; the only client is the web app.
- The next release removes the old keys.
- A schedule entered in UTC stays in UTC until a person changes its zone. A profile change never moves a schedule.

### Which zone a change gets

- A schedule is "default" when it has no `…ChangedAt` and its time, weekday and zone are the defaults (06:00 UTC, Sunday 02:00 UTC). A stored key alone does not count: any save of the system settings writes the whole resolved block (`system-settings.service.ts`, `patchSettings`). A schedule changed before this work is "set", with no name and date.
- When an administrator changes the **time or weekday of a default schedule** and names no zone, it gets the administrator's profile zone, else `UTC`. The screen switches the zone field to their zone as they type, so they see it before saving.
- A set schedule keeps its zone unless the write names another.
- The screen sends only the keys the person changed.

### The next run

Each calendar day of the schedule zone has one slot (the quick one), and each matching weekday one (the full one).

```
today  = zonedDateKey(now, zone)
day    = today                              (quick)
         today - ((weekday(today) - fullWeekday + 7) % 7)   (full)
since  = zonedTimeToInstant(day, time, zone)
if since > now: day = day - period          (period: 1 day or 7 days)
since  = zonedTimeToInstant(day, time, zone)
next   = zonedTimeToInstant(day + period, time, zone)
```

The period is added to the calendar day, not as hours, so the clock time holds across a clock change. What is due, the catch-up after downtime, the retry and the 15-minute tick do not change (`isDue`).

### Daylight saving

| Case | Rule | Example |
|---|---|---|
| Ordinary day | The one instant with that clock time | `Europe/Madrid` 02:00 on 2026-12-27 is 01:00 UTC |
| The time does not exist (clocks go forward) | Run at the time plus the length of the gap | `Europe/Madrid` 02:30 on 2027-03-28 runs at 03:30 local, 01:30 UTC |
| The time occurs twice (clocks go back) | Run once, at the **first** occurrence | `Europe/Madrid` 02:30 on 2026-10-25 runs at 00:30 UTC, not again at 01:30 UTC |
| West of UTC, going forward | The same rule | `America/New_York` 02:30 on 2027-03-14 runs at 03:30 local, 07:30 UTC |
| West of UTC, going back | The same rule | `America/New_York` 01:30 on 2026-11-01 runs at 05:30 UTC |
| A zone without daylight saving | The UTC time is the same all year | `America/Mexico_City` 06:00 is 12:00 UTC |
| Half-hour zone | No special case | `Asia/Kolkata` 06:00 is 00:30 UTC |

### API

| Route | Permission | Answer |
|---|---|---|
| `GET /api/ontology-doctor/schedule` (new) | `system_settings:read` | `{ enabled, quick, full }`; each `{ time, timeZone, source: "default"\|"set", changedBy: { id, displayName }\|null, changedAt, nextRunAt, utcTime }`, `full` also `weekday` and `utcWeekday` |
| `GET /api/ontology-doctor/schedule/preview?time=&timeZone=&weekday=` (new) | `system_settings:read` | `{ nextRunAt, utcTime, utcWeekday, adjusted: "none"\|"skipped"\|"repeated" }`; `weekday` absent: daily. 400 for a bad value |
| `PATCH` and `PUT /api/system-settings` | as today | Take the new keys; 400 for an unknown zone or a bad time |
| `GET /api/ontologies/:id/doctor/schedule` | as today | Adds `quickTime`, `quickTimeZone`, `fullTime`, `fullTimeZone`; keeps `quickTimeUtc`, `fullTimeUtc` (computed, deprecated). `nextQuickAt`, `nextFullAt` as before |

The server computes every next run; the web app has no scheduling code of its own (the Doctor tab places a clock time only to display it, see "The screen"). `nextRunAt` here is the schedule's next slot; per ontology, the switches and runs still decide (`nextQuickAt`).

### The screen

Administration → Ontology Doctor keeps its switches and limits. The schedule part becomes, for each of the two:

- **Runs at** (time; the full one also a weekday), with "A clock time in the zone beside it."
- **Time zone of this schedule**, with **Change** (the same zone search as the profile). Under it: "Your profile time zone." when it is the reader's zone ("Your browser's time zone." without a saved one), "Not saved yet." for another unsaved choice, else "Set by Lucía Fernández on Dec 3.", or "The default.", "Set on Dec 3." (a change whose account is gone) or "Set before time zones were added." when no name is recorded
- **In UTC, as stored** ("12:00 UTC, every day", "Sunday 01:00 UTC") and **Next run, in your time** (`tomorrow 06:00`), both from the preview route, before saving.
- When the zone is not the reader's: **This schedule is not in your time zone.** "It runs at 02:00 in Madrid, which is Saturday 19:00 for you. Changing your profile never moves a schedule." and **Use my time zone**, which puts the reader's zone in the field, keeps the clock time and saves with Save.
- When the preview says `adjusted`, one line says what happens at the clock change.
- **Change** opens the zone search in a dialog (full screen on a phone); **Use this zone** puts the choice in the field.
- A card **How schedule times work**: a schedule keeps its clock time; it stores the zone and the time; everyone reads it in their own time; existing schedules are kept.

"Scheduled check-ups on" reflects `schedule.enabled`. The Doctor tab of an ontology shows the same times, read only: "Quick check-up, every day at 06:00 (your time)", with the schedule's zone beside it when it differs, and the UTC time. A schedule that is switched off has no next run from the API, so this tab places its next clock time itself, with `zonedTimeToInstant`, only to write it on the reader's clock and in UTC.

## The Data Agent's "today"

The product rule stays: a relative date is counted from today, and no period is moved to match the data. What changes is whose today.

| Run | Zone |
|---|---|
| Web chat, Standard and Deep research | The asker's profile zone, else UTC |
| MCP `ask_question` | The profile zone of the token's user, else UTC (MCP has no browser) |
| Benchmarks, the schema-only control arm, the developer runner | **Always UTC**, so results compare |

- `today` = the calendar day of the run's start in that zone. It is resolved once per run, as now, by code from the user id; a failure to read it gives UTC and a warning with the user id only.
- The line in the prompts:

| Zone | Text |
|---|---|
| None or UTC | `Today is 2026-12-26 (UTC). …` (unchanged, byte for byte) |
| A zone | `Today is 2026-12-26 (the user's local date). …` |
| A zone whose day is not the UTC day | The same, plus: `Write the dates of a relative period as literal dates counted from today; do not use CURRENT_DATE or NOW(), because the database's date is not the user's.` |

- **The zone's name is not sent to the model.** The date is enough.
- Period coverage takes the day of a stored range in the same zone, not from the UTC text (finding 16).
- The message's metadata stores `today: { day, source: "profile" | "utc" }`, so a difference can be explained.
- MCP's tool description says "counted from today in your time zone (UTC when none is set)".
- A web user who never chose a zone is counted in UTC, although their screen uses the browser's zone.

**Limit:** a verified query or a model's SQL that still uses `CURRENT_DATE` is evaluated by the warehouse on its own clock. Within the hours where the two days differ, such a query can take a period one day off.

**Measurement** (`AGENTS.md`: a change to prompts, routing, grounding or verification is measured before merge): the offline specs ran; the component checks (`app benchmarks checks --wait`) were **not run** (they need a running API). The paid answer benchmark was **not run**: the owner provides no LLM key for benchmark runs. Benchmarks use UTC, so their prompts do not change.

## Emails

- The Doctor alert is already built per administrator. Its body gains one line in that person's zone with UTC beside it: `Checked Dec 26, 2026, 06:00 America/Mexico_City (12:00 UTC).` Without a zone: `Checked Dec 26, 2026, 12:00 UTC.`
- No email leaves Knecta today (finding 18). The text is built and tested now and is sent when the channel is built. That channel is not part of this work.

## Command line

- Times print in the profile zone (from `GET /api/auth/me`), else the machine's zone, with the zone named: `2026-12-26 09:14 America/Mexico_City`. A table names the zone once, in the column header.
- A global flag `--utc` prints `2026-12-26 15:14 UTC`.
- `--json` output and report files are as the API gives them: UTC.
- The daily cap refusal keeps "12:00 AM UTC": the day is a UTC day.
- One helper, `tools/app/src/utils/time.ts`; no command formats a date itself.

## Exports and what stays in UTC

Unchanged, on purpose, so two people never read a file differently:

- every API field, export and download (answers, diagnostics, question usage, AI usage, benchmarks, Ontology Doctor, semantic model and ontology documents);
- dates in file names the server makes; a name the web app makes itself (the graph picture) uses the person's day;
- logs and audit rows;
- the daily AI cap, AI usage days and retention cutoffs;
- error messages that name the reset at 12:00 AM UTC;
- benchmarks.

## Security and privacy

- A time zone is personal data of low sensitivity: it hints at where a person is.
- It is stored in the person's settings and deleted with the account.
- Only the person reads it (`/api/user-settings`, `/api/auth/me`). No list of users, diagnostics bundle or export holds it. A schedule's zone is a system setting, visible to who may read system settings.
- It is never logged together with content and never sent to a model provider.
- The preview route takes no free text beyond a validated zone and time.

## Test plan

Every test sets its clock and zone itself; none depends on the machine's `TZ`.

| Level | Cases |
|---|---|
| Unit, web and API | `America/Mexico_City` (west), `Europe/Madrid` (east, daylight saving), `Asia/Kolkata` (half hour), `UTC`; a day across midnight; "yesterday" on the day after a clock change; the gap and the repeated hour of both Madrid and New York; an invalid value and an invalid zone |
| Unit, web | Every formatter against the examples above; `RelativeTime` refreshes and follows a zone change; tooltip on hover, focus and tap; Escape |
| Integration, API | Settings: set, remove, keep, 400; `/auth/me`; old schedule keys read and written; the preview route; the Doctor's due check around a clock change with a fixed clock |
| Data Agent | `relative-dates.spec.ts` unchanged for UTC; new cases for a zone behind and ahead of UTC; benchmarks stay UTC |
| Architecture | The formatting test (web); the same scan for `toLocale` on dates in `tools/app/src` |
| End to end | A headful browser with a set `timezoneId` (`xvfb-run -a`, never headless): choose a zone, read a list, filter "Last 7 days", set a schedule |

## Rollout order

1. The profile setting and the server's zone math (TZ.1).
2. The shared web module and its test (TZ.2). **This unblocks epic #1146**, whose screens need the profile zone and these components.
3. The Profile screen (TZ.3) and the three sweeps (TZ.4-TZ.6), then date filters (TZ.7).
4. Schedules: server (TZ.8), then screen (TZ.9).
5. The Data Agent's today (TZ.10), emails and CLI (TZ.11).
6. Proof, screenshots and rules (TZ.12).

Nothing changes for a person until the sweeps: before they choose a zone the display zone is the browser's, as today.

## Out of scope

- Language or locale of dates: English stays.
- A time zone per ontology, semantic model, connection or warehouse.
- Converting values of warehouse data.
- A default zone for the whole deployment.
- Building the email channel.
- Weekly or monthly AI caps, or a cap on a person's own day.

## Decisions changed during the build

| Decision | What changed |
|---|---|
| Saving settings | A stored `timeZone` that is no longer a zone is dropped on `PATCH`, so it cannot block the other settings |
| Profile screen | Two faults found by its tests were fixed: a save refused with 409 no longer loses what was typed, and searching "utc" no longer says that nothing matches |
| Sweeps | `RelationshipCheckView` and `DatasetCheckView`, missing from the sweep plan, were converted with the build screens. `doctorTime.ts` keeps only `formatDuration` |
| Formatters | `formatMonth` was added for the month headings of chats |
| PAT expiry preview | It now uses the API's UTC arithmetic (finding 21) |
| `PENDING` | Empty and removed; `ALLOWED` entries must give a reason |
| Schedule screen | `doctorScheduleTime.ts` is deleted and the web no longer reads `quickTimeUtc`/`fullTimeUtc`. The Doctor tab places the next clock time itself for display, because a switched-off schedule has no next run and `ontologies:read` cannot call the preview. On a default schedule, restoring the original time also restores the original zone |
| Date filters | Suggested verified queries keep the API's window of 90 × 24 hours; no filter was added |
| Data Agent | A zone that is UTC under another name counts as UTC |
| Component checks | **Not run** for the change of "today" (they need a running API); the offline specs ran. The paid answer benchmark was **not run**. Benchmarks use UTC, so their prompts did not change |

## Design mocks

Drawn before the build, with invented people and dates; they are not product screenshots ([how they are made](../ux/mocks/time-zones/README.md)). Where a mock differs from the product, the product and this text are right: the mocks show parts of pages, and their step chip and "Mock · sample data" label are not in the product.

![Design mock: Settings, Profile, with the notice, the zone search, the preview and where the zone is used](../ux/mocks/time-zones/01-profile-time-zone-dark.png)

*Mock 01: choosing a time zone.*

![Design mock: a list with times in the person's zone, the line that names the zone, and the hover card with local and UTC time](../ux/mocks/time-zones/02-times-in-a-list-dark.png)

*Mock 02: times in a list. The list is the History tab of the change history design (epic #1146).*

![Design mock: an Ontology Doctor schedule with a clock time, a time zone, the UTC time, the next run and a notice about another zone](../ux/mocks/time-zones/03-schedule-time-zone-dark.png)

*Mock 03: a schedule in a time zone.*
