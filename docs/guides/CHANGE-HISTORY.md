# Change history: see who changed what, and restore it

Knecta records every change to a semantic model and to the business ontology of an ontology. This guide is for the people who change them and for the administrators who run Knecta.

For developers: [the specification](../specs/CHANGE-HISTORY.md) and [the API](../API.md).

**History is never rewritten.** A restore adds a new version. The version you came from stays in the list.

## Who can do what

| You have | You can |
|---|---|
| `semantic_models:read` or `ontologies:read` | Read the history, open a version, compare two versions |
| `semantic_models:write` or `ontologies:write` | Also preview and run a restore, and pin or unpin a version |
| `system_settings:read` or `write` | Open Administration > Change history, or also change how long history is kept |

No AI tool, connected app or background job can restore anything.

## See who changed what

- **A semantic model:** open the model and choose the **History** tab.
- **A business ontology:** open the ontology and choose the **History** tab.

Each row shows the version, what changed, who did it, when, and how many elements it touched. You can filter by person, kind of change, period and element name. The list shows the last 90 days unless you choose another period. Times are in your time zone.

![The History tab of a semantic model](../ux/screenshots/web-semantic-model-history-desktop-dark.png)

*The History tab of a semantic model (sample data).*

Some rows have a mark:

| Mark | Meaning |
|---|---|
| **Current** | The version in use now |
| **Before import**, **Before restore** | The state just before that import or restore. Such a version is never deleted by age |
| **Ontology built** | An ontology graph was built from this version. Never deleted by age |
| **Pinned** | A person gave it a name. Never deleted by age |

Connecting data to a business ontology has two rows of its own: "Connected the semantic model ..." when someone chooses the model, and "Connected ... to data" when the matches are confirmed. See [Connect the data](BUSINESS-FIRST-ONTOLOGY.md#connect-the-data).

A row by **Knecta** was made by the system, not by a person. A row by **Deleted user** was made by a person whose account is gone. "History starts here" marks the first recorded version of something that existed before history.

## Look at one version, or compare two

Choose **View** on a row. You see each element that changed, before and after. Elements that were only affected (their check went back to "Not checked") are listed apart.

![One version with a metric before and after](../ux/screenshots/web-semantic-model-version-desktop-dark.png)

*One version (sample data).*

**Compare two versions** shows the difference between any two versions that are still kept. To follow one element, choose **History of this metric** (or field, dataset, relationship, concept) in its panel.

![The history of one metric](../ux/screenshots/web-semantic-model-element-history-desktop-dark.png)

*One metric through time (sample data).*

## Restore one element

1. Open the version, or the history of the element.
2. Choose **Restore this metric** (or field, and so on), or **Restore this one**.
3. Read the preview. It shows what will change and what else it touches. Nothing is written yet.
4. Add a reason if you want one, and confirm.

![The preview of restoring one metric](../ux/screenshots/web-semantic-model-restore-element-desktop-dark.png)

*The preview of a restore (sample data).*

In a semantic model, Knecta checks the restored relationship, metric or field on the data source first, read-only. If the check fails, the element comes back as **Needs review**, not accepted. A check that cannot run is shown as not run, never as passed.

A restore can be refused. The preview says why, for example:

- The dataset of a field is not in the model. Restore the dataset first.
- The table or column no longer exists on the data source.
- Another element now has the old name.

A dataset that you restore keeps the fields it has now. A removed dataset comes back with the fields it had, but not its business domain. Relationships and metrics are restored one by one. The ends of a relationship are not translated if a dataset was renamed since.

To undo a restore, choose **Undo** in the notice that follows it. It is offered when the element was in the model before.

## Restore a whole model or business ontology

Use this to undo a bulk review, an import that replaced the model, or a regeneration. Choose **Restore the whole model to version N** (or **Restore the whole business ontology to version N**) on a version, or **Restore** on a row marked "Before import".

The preview lists the versions that will be undone and counts what is removed, changed back and added back.

![The preview of a whole-model restore](../ux/screenshots/web-semantic-model-restore-whole-desktop-dark.png)

*The preview of a whole-model restore (sample data).*

- The generation context, the name, the description and the connections of the model stay as they are. Restore the context from its own history entry.
- Nothing is run on the data source. The check results are those of the old version and can be out of date.
- A restore is refused while a regeneration of the model is running.

## Bring back a deleted concept

1. Open the ontology and choose **History**.
2. Open the version that says the concept was deleted.
3. Choose **Restore this concept from version N**.
4. Read the preview and confirm.

The concept comes back with its mapping and its own relationships. The switch **Bring back the relationships of other concepts that named it** is on. One that cannot come back is listed as a warning.

![A deleted concept in the history of an ontology](../ux/screenshots/web-ontology-history-deleted-desktop-dark.png)

*A deleted concept (sample data).*

## After a restore of a semantic model

The ontology that was built from the model shows **out of date**. Nothing is rebuilt by itself, and the Data Agent keeps using the built graph until someone rebuilds it.

- Choose **Rebuild ontology** in the notice, or rebuild from the ontology page. A rebuild also validates the verified queries again.
- Choose **Validate now** to check the verified queries the restore touched. A query that no longer runs is disabled, never deleted. A restore never changes a verified query.

Both need `ontologies:write`.

![The notices after a restore](../ux/screenshots/web-semantic-model-restored-desktop-dark.png)

*After a restore (sample data).*

A restore of a business ontology needs no rebuild and changes no verified query. It never connects or disconnects a semantic model. A restore to a version from before matches were confirmed removes those mappings, so the concepts are without data again.

## Pin a version

Open a version and choose **Pin this version**. Give it a name of up to 120 characters, for example "Before year-end remodel". A pinned version is never deleted by age. **Unpin** removes the name; the version is then kept only as long as the others.

## How long history is kept

History is kept for **365 days** at first. Once a day, older versions are deleted for good. Set it in **Administration > Change history** (`/admin/settings/change-history`):

| Field | What it does |
|---|---|
| **Keep history for (days)** | 30 to 3,650. 0 keeps everything |
| **Full copy every (versions)** | 5 to 200, 25 at first. In between, only the changed elements are stored |

A shorter period asks you to confirm first.

![Administration > Change history](../ux/screenshots/web-admin-change-history-desktop-dark.png)

*Administration > Change history (sample data).*

These are never deleted by age: the current version, pinned versions, versions an ontology was built from, the version where someone connected a semantic model to an ontology, and the version just before an import or a restore. A few others stay so that the remaining history can still be read. See [Retention](../specs/CHANGE-HISTORY.md#retention).

The daily job runs at 05:40 UTC.

## From the command line

After `app auth login`, you can list versions and show one. It only reads.

```bash
app history list --model <id>                # or --ontology <id>
app history show <version> --model <id>      # or --ontology <id>
```

See the [CLI guide](../../tools/app/README.md).

## What is not recorded

- The graph, the value index, chats, answers, verified queries, check-up runs and settings.
- The name, description and status of a model, and its list of connections.
- The status and settings of an ontology, such as whether it is available in the Data Agent.
- The file name of an import into a business ontology, or of a document you pasted.

The generation context of a model **is** recorded.

## Storage, privacy and the first deployment

**History starts at the first write or read after the upgrade.** Knecta then stores the model or business ontology as it is at that moment. Changes made before cannot be shown or restored. There is no migration step to run.

History holds descriptions, formulas, query text and context. It is read only through the History screens and routes, and is never copied into logs or audit rows. Deleting a model or an ontology deletes its history.

The history grows with every change. **Administration > Change history** shows how many versions are stored and how much room they take in the database.

The limits of what was tested are in [Known limits](../specs/CHANGE-HISTORY.md#known-limits).
