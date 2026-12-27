# Ontology Doctor

For the owner of an ontology. When the source database changes, the Ontology Doctor tells you what broke, what it affects and how to fix it. You find it on the **Doctor** tab of the ontology page. The technical details are in the [specification](../specs/ONTOLOGY-DOCTOR.md). An ontology without a semantic model has nothing to examine yet: the Doctor starts when data is [connected](BUSINESS-FIRST-ONTOLOGY.md#connect-the-data).

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-desktop-dark.png" alt="Doctor tab with the verdict, the four layers examined and the findings by business concept" width="80%">
  <br>
  <sub>All screenshots use sample data.</sub>
</p>

Seeing a diagnosis and exporting it needs `ontologies:read`. Running a check-up, stopping it, acknowledging a finding and changing the schedule need `ontologies:write`. A treatment needs the permission of the screen where you make it.

- [What the Doctor never does](#what-the-doctor-never-does)
- [What a check-up examines](#what-a-check-up-examines)
- [Read the diagnosis](#read-the-diagnosis)
- [Treatments](#treatments)
- [History and acknowledging](#history-and-acknowledging)
- [Schedule and check-ups after a change](#schedule-and-check-ups-after-a-change)
- [Export](#export)
- [Command line](#command-line)
- [The Data Agent and broken elements](#the-data-agent-and-broken-elements)
- [Limits to know](#limits-to-know)

## What the Doctor never does

- It never changes your semantic model, ontology, concepts, mappings or verified queries, and never disables a verified query. It recommends; you decide.
- It never writes to your warehouse. Every query it runs there is read-only.
- It never calls a language model.
- It never keeps a data value, question text or SQL in a diagnosis, its history or its export. These hold names, codes and counts.
- It never calls something healthy that it could not check.

## What a check-up examines

A check-up looks at four layers:

| Layer | What it checks |
|---|---|
| **Source warehouse** | Do the tables and columns of the model still exist, with a compatible type, and can Knecta read them? Are there new ones? |
| **Semantic model** | Is the model valid? Do formulas and computed fields name things that exist? Did a relationship or metric fail its last check, or did that check end without a result? |
| **Business ontology** | Is the graph built and current with the model, and do concept mappings still point at fields that exist? |
| **Verified queries** | Do active queries use tables and columns that exist? |

There are two kinds:

| | Quick check-up | Full examination |
|---|---|---|
| Button | **Run check-up** | **Full examination** |
| Reads | The list of tables and columns in the warehouse, and what Knecta has stored | The same, plus your data |
| Also tests | Nothing on your data | Proves every relationship, and test-runs every metric and active verified query |
| Cost | Reads no row. Each dataset from a query is run once with zero rows | Uses warehouse compute and can take several minutes; asks you to confirm |
| Finds | A removed or changed column or table, lost access, broken references | Also a join that no longer matches, rows without a match, a formula or query the warehouse refuses, a ratio that is empty for some groups |

A quick check-up keeps the results of the last full examination while the semantic model has not changed. Such a finding says "Found by the full examination on" and the date.

When the model uses several connections, each is checked on its own. A connection that cannot be reached is one finding that names it and what stands on it; the others are still checked, and the verdict is **Needs attention** at best. The full examination proves a relationship between two connections by comparing a sample of keys, and does not run a metric that uses data from two.

A dataset built from a query is checked through its query; see [Datasets from a query](SEMANTIC-MODEL-AUTHORING.md#the-ontology-doctor) for what is checked and how to treat each finding.

When a column of a table cannot be carried into a query over several connections, the finding says what to do about that column.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-query-dataset-input-type-desktop-dark.png" alt="Finding for a column type that cannot be carried into a query over several connections, with what to do" width="80%">
</p>

A check-up runs in the background: you can leave or close the page and come back to it. One runs at a time for each ontology.

While it runs, the tab shows its steps: which are done, which one is running and which wait, with a percentage, the time elapsed and who started it (or "Scheduled"). A full examination also counts the relationships, metrics and verified queries it has tested ("86 of 200"). The top of the ontology page shows that a check-up is running when you are on another tab.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-running-full-desktop-dark.png" alt="Doctor tab during a full examination: the percentage, the steps with their counts and Stop the check-up" width="80%">
</p>

**Stop the check-up** asks you to confirm, and the check-up stops within a few seconds in most cases. A stopped check-up has no findings; the earlier diagnosis stays. If Knecta restarts while a check-up runs, it ends as interrupted and is not resumed: run it again. In **History**, open a check-up that was stopped or failed to see the step it stopped at and why.

The **Semantic model** card of a quick check-up may say that some relationships and metrics have never been checked. That does not change the verdict; a full examination tests them.

## Read the diagnosis

The **verdict** at the top is one of:

| Verdict | Meaning | What to do |
|---|---|---|
| **Healthy** | Everything was checked and nothing needs you | Nothing |
| **Needs attention** | Something is weaker than it was, or something could not be checked | Read the findings and the layer cards |
| **Needs treatment** | Something is broken: questions that depend on it can fail or be wrong | Treat the breaking findings first |

Under it, **What was examined** has one card for each layer, with how much was checked and what was left out.

**Findings** are grouped by business concept, so you see that "Customer" or "Shipment" is affected before you read a column name. Each has a severity:

| Severity | Meaning |
|---|---|
| **Breaking** | It no longer works |
| **Degraded** | It works, but may be wrong or weaker |
| **Inconclusive** | It could not be checked. It is never counted as healthy |
| **Info** | Worth knowing, such as a new table |

One cause can break many things. A renamed column is one finding; what follows from it is folded under it, not listed again. A finding marked **New** was not in the check-up before.

Open a finding with **See details** or **See impact and treatment**. The page shows what changed in the source, what it affects layer by layer (fields, relationships, metrics, concepts, verified queries) and the recommended treatment as numbered steps.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-finding-desktop-dark.png" alt="One finding with what changed in the source, what it affects and the steps of the treatment" width="80%">
</p>

## Treatments

The Doctor recommends a treatment for each finding. Its button takes you to the right screen or action; you make the change there. Then run a check-up: a finding stays until a check-up no longer finds it.

| The finding | Treatment |
|---|---|
| A column is gone and one other column looks like its new name | **Review and apply remap** (below). Confirm that it really is the same data: a similar name is only a suggestion |
| A column or table is gone | Remove the field or dataset, edit a computed field, or point the business concept at other data |
| A column changed its type | Regenerate the dataset |
| Knecta may not read a table or column | Copy the grant statement and give it to the database administrator, who replaces `<role>` if it is still there. Knecta never runs it |
| The warehouse cannot be reached | Open **Connections** and test the connection |
| New tables or columns | Add the tables, or regenerate the dataset. Nothing is added by itself |
| A relationship fails or has rows without a match | Review the relationship |
| A metric or computed field does not run | Edit its formula |
| A metric is empty for some groups (**Info**, full examination) | If 0 is the right answer there, edit its formula: see [Add or edit a metric](SEMANTIC-MODEL-AUTHORING.md#add-or-edit-a-metric). If no value is right, change nothing. Only a few fields are tried, so no finding does not prove that every group has a value |
| The last check of a relationship or metric ended without a result | Check it again on its screen, or run a full examination. Keep the relationship if you know the join is right |
| The model is not valid | Open the semantic model and correct it |
| A concept mapping points at something gone | Open the concept mapping |
| A verified query will fail or is disabled | Edit or validate the verified query |
| The graph is out of date or does not match | **Rebuild ontology** |
| Stored values of a field failed | **Refresh stored values** |
| A check could not be decided | Run the check-up again, or a full examination. When the page says to check a relationship by hand, another run would end the same way |

After you change the semantic model, rebuild the ontology so that the graph follows.

### Remap a column

**Review and apply remap** points a field at another column of the same table. It first previews the change and writes nothing: the column and type before and after, what follows the field (relationships, metrics, concepts), and what you still have to edit by hand (formulas it cannot rewrite safely, computed fields, verified queries). After **Apply**, rebuild the ontology and run a check-up. Followed relationships and metrics go back to "Not checked".

When several fields read the missing column, the button is **Open the dataset**: you decide field by field.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-remap-desktop-dark.png" alt="Remap dialog with the preview of what follows the field and what to edit by hand" width="80%">
</p>

## History and acknowledging

**History** lists the check-ups kept, newest first (200 per ontology unless an administrator changed it). Open one to see it as it was recorded then. It offers no actions, because the ontology may have changed since.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-history-desktop-dark.png" alt="History of check-ups with type, who started each, counts and result" width="80%">
</p>

When you know about a finding and cannot treat it now, open it and choose **Acknowledge and snooze** for 1, 7, 14 or 30 days. It moves to the **Acknowledged** group and stops counting in the latest verdict until the date passes. **Remove acknowledgement** brings it back at once. Nothing is fixed by acknowledging, and something that could not be checked still counts against the verdict.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-acknowledged-desktop-dark.png" alt="Diagnosis with the group of acknowledged findings open" width="80%">
</p>

## Schedule and check-ups after a change

The **Schedule** section has four switches for each ontology:

| Switch | Default | When it runs |
|---|---|---|
| Quick check-up, every day | On | At the time an administrator set (06:00 UTC unless changed) |
| Full examination, every week | Off | At the day and time set (Sunday 02:00 UTC unless changed) |
| Quick check-up after a model edit, an import or a rebuild | On | Right after the change |
| Email administrators when a breaking finding appears | Off | After a scheduled or automatic check-up (see [Limits](#limits-to-know)) |

Times are shown in your time zone, with UTC in brackets. Edits made within 5 minutes of an automatic check-up do not start another one: the next scheduled check-up covers them. A rebuild does start one, after a running check-up has ended, unless another rebuild started one in the last 5 minutes.

If you edit the model after a full examination found a breaking or degraded problem, the ontology stays at "Needs attention" until the next full examination, because only that examination can confirm the problem is gone. Ontologies that belong to a benchmark are not checked automatically.

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-schedule-desktop-dark.png" alt="Schedule with four switches for check-ups and email" width="80%">
</p>

An ontology with breaking findings also appears under "Needs your attention" on the home page.

An administrator sets the times, time limits and history size in **Administration > Ontology Doctor**, and can turn the Doctor off there. The stored reports stay readable.

## Export

**Export report** downloads the check-up on the screen as **JSON** (for AI agents and pipelines) or **Markdown** (for people and tickets). The **Export** section also copies the JSON. It holds names of tables, columns and concepts, codes and counts, but no data value, question text or expression: a verified query appears as an id. Check that the names may be shared before you send it outside your organization. The JSON format has a version and a [schema](../specs/schemas/doctor-report-v1.schema.json).

<p align="center">
  <img src="../ux/screenshots/web-ontology-doctor-export-desktop-dark.png" alt="Export section with download and copy buttons and a sample of the JSON" width="80%">
</p>

## Command line

Sign in once with `app auth login`, then:

```bash
app doctor run --ontology <id> --wait          # run a check-up and wait; --full for a full examination
app doctor status --ontology <id>              # latest result and next check-up
app doctor history --ontology <id>             # past check-ups
app doctor report --ontology <id> --format md --out report.md
```

With `--wait`, `run` exits with 1 when breaking findings are open (`--fail-on degraded` also fails on degraded ones) or the run did not complete, so a pipeline can stop on a broken ontology. It does not fail on inconclusive checks; read the warning. All options and exit codes are in the [CLI guide](../../tools/app/README.md#ontology-doctor).

## The Data Agent and broken elements

The Data Agent can refuse a question that needs a broken element, and say what changed, so that it does not fail or answer from other data. This is **off by default**, until it has been measured. An administrator switches it on in **Administration > Ontology Doctor**, under **Answers of the Data Agent**, and sets how old a check-up may be (48 hours unless changed).

With it on, the agent uses the latest completed check-up. Only breaking findings about a table, column, field, relationship or metric make it refuse; acknowledging does not lift this. With no check-up, or one that is too old, it answers as usual and adds a caveat that it could not check.

## Limits to know

- **Email is not sent yet.** No email is sent until the deployment has a working email channel; the current one is a stub, and the switch is disabled while there is none.
- **An email can repeat.** After a run that could not reach the warehouse, the next good run tells again about the same breaking finding.
- **Some ontologies cannot be "Healthy".** A model with fields that have no stored column type cannot be, because a type change in them is not checked. After a full examination, an ontology with relationships to a date table usually cannot either, because such a join cannot be proved. What could not be checked keeps "Needs attention", even when acknowledged.
- **The Data Agent can keep refusing after data was corrected.** If you corrected the data without changing the model, a failure found by a full examination stays until the next full examination.
- **A diagnosis is as old as its check-up.** After a fix, run a check-up.
- **On databases other than PostgreSQL**, a table that Knecta may not read can be reported as removed. Check access before you remove anything.
