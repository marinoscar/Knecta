# Access control: decide who can reach what

Knecta checks access to each connection, semantic model, ontology and AI model. This guide is for administrators.

For developers: [the specification](../specs/ACCESS-CONTROL.md) and [the API](../API.md#sharing).

**Everyone who can use an ontology sees all the data it reaches.** Knecta does not limit rows, datasets or fields per person. If two audiences must see different data, read [Separate two audiences](#separate-two-audiences).

## Two checks: role and access

A person needs both.

1. **The role** says what a person may do.
2. **The access** says on which items.

| Role | Can do |
|---|---|
| Viewer | Read, and ask questions |
| Contributor | Also build semantic models and ontologies, and import files |
| Administrator | Everything, on every item. Administrators do not need to be given access |

| Access | Ontology | Semantic model | Connection |
|---|---|---|---|
| **Can use** | Read it and ask questions | Read it and build an ontology on it | Read its tables and build a semantic model on it |
| **Can edit** | Also change it | Also change it | Not offered |
| **Owner** | Also share and delete it | Also share and delete it | Also test, share and delete it |

An AI model has only **Can use**, and no owner: administrators manage it. See [who can use a model](AI-MODELS.md#who-can-use-a-model).

- "Can edit" does not make a Viewer an editor: the role still limits.
- "Can edit" on a semantic model does not open its connection. Without "Can use" on the connection, a person changes texts and reviews only.
- A new item is private. Only its owner and administrators reach it until someone shares it.
- A change of access counts from the next request. Nobody needs to sign in again.
- A data import is visible to the person who made it and to administrators. It cannot be shared. Its connection can.

## First steps after the update

What Knecta did with items that existed before:

- **The person who created an item owns it.** An item without a known creator has no owner, and administrators manage it.
- **Everyone keeps access.** Semantic models and ontologies are shared with everyone as "Can edit", connections with everyone as "Can use".
- **Viewers can ask questions** on the ontologies shared with them. This can use more AI tokens. The default daily cap is no limit; to set one, see [AI usage and daily token caps](AI-USAGE.md).
- **Public chat links stay on.** On a new installation they are off.
- **Only administrators create connections and change their settings**, until you allow Contributors.

What people can no longer do with items of others:

- Edit, test or delete a connection they do not own. They can still use it.
- Delete a semantic model or an ontology. Only its owner or an administrator deletes it.
- See the data imports of other people. Only the creator and administrators see them.

What to do:

1. Create a [group](#create-groups) for each team.
2. Open **Administration > Access review**. Choose Owner **No owner** and give each item an owner. This includes items made while some servers still ran the earlier version.
3. Choose Shared **With everyone**. For each item, decide who needs it: choose **Manage**, then **Share**, add the groups, and set **Everyone else** to **No access**. Do this for the semantic model and the connection too, not only for the ontology.
4. Decide on the two [switches](#the-two-switches).
5. To limit what questions cost, set a daily token cap ([AI usage and daily token caps](AI-USAGE.md)).

On a new installation every item starts private, so only steps 1, 4 and 5 apply.

## Create groups

Open **Administration > Groups**. You need `users:read` to see groups and `users:write` to change them.

![Groups in Administration](../ux/screenshots/web-access-groups-desktop-dark.png)

*Groups in Administration (sample data).*

- **New group:** a name, an optional description, and up to 500 members.
- **Members get everything that is shared with the group.** A person you add has it at once. A person you remove loses it, unless they have it in another way.
- **Deleting a group** takes its access away. Knecta says first how many items are shared with it. The people and the items stay.
- Sharing with a group is easier to keep right than sharing with each person.

## Share an item

The owner or an administrator opens a semantic model or an ontology and chooses **Share**. For a connection, use the share button on its row in **Connections**.

![The Share dialog of an ontology](../ux/screenshots/web-access-share-ontology-desktop-dark.png)

*The Share dialog of an ontology (sample data).*

1. Search a person or a group and choose the level.
2. Choose **Add**. Each change is saved at once.
3. **Everyone else** gives access to every person who can sign in, also those who join later.

**Access travels with what is built.** A person who can use a semantic model can build an ontology on it, own that ontology and share it. The access review shows it.

## See who can reach what

Open **Administration > Access review**. You need `rbac:manage`.

![Access review in Administration](../ux/screenshots/web-access-review-desktop-dark.png)

*Access review (sample data).*

Each row is one ontology, semantic model, connection or AI model, with its owner, who has access, and how many people reach it. Administrators reach everything, so they are not counted.

| To find | Use |
|---|---|
| What one person can reach | **Who can reach it**, or **Users**, the row menu, **What this person can access** |
| What a group can reach | **Who can reach it** |
| Items without an owner | **Owner**, **No owner** |
| Items open to everyone | **Shared**, **With everyone** |
| Who can use each AI model | **Type**, **AI model** |

**AI models** have no owner, so **Manage** offers only **Share**. The default model always shows **Everyone**, whatever it is shared with. Models that are off are listed too.

The address of the page keeps the filters, so you can send it to another administrator.

**Manage** has two actions:

- **Share** opens the same dialog as on the item.
- **Change owner** gives the item to another person, who must be active and have a role that can change such items. Other access stays. The earlier owner keeps only the access they have in another way.

**Export** makes an Excel or CSV file of what the filters show. It has one row for each way a person has access to an item, at most 100,000 rows. Knecta says when the file is cut. The file has names and email addresses: keep it safe.

### When a person leaves

Open **Users**. When you disable a person who owns items, Knecta says how many and links to them. Disabling does not change the owner: give the items to someone else with **Change owner**.

## The two switches

Both are at the top of **Access review**. You need `system_settings:write` to change them.

### Public chat links

A public link shows one chat, with its answers and data, to **anyone who has the link, without signing in**.

- **On:** Contributors and administrators can make links to their own chats. Viewers cannot.
- **Off:** nobody can make a link, and every existing link stops working. Nothing is deleted. The links open again when you turn the switch on, unless they were removed or have expired.
- A link also stops working while the person who made it is disabled or has no access to the ontology.

Keep it off if chats can show data that must stay inside your organization.

### Contributors can create connections

Off, only administrators create connections and change where they point. On, Contributors can do this for their own connections.

**With it on, Knecta's server connects to the addresses that Contributors choose**, also to systems that only your network reaches. Limit with network rules what the server can reach before you turn it on.

Importing a file works for Contributors with the switch on or off.

## Separate two audiences

Example: Finance must not see payroll data that Human resources uses.

**When the data is in different tables:**

1. Make two semantic models, each with only the tables of its audience.
2. Build one ontology on each.
3. Share each ontology with its group only.
4. Keep the semantic models and the connection private, or share them only with people who may see all the data.

**When the data is in the same tables:**

1. In your database, create two read-only logins. Each one can read only what its audience may see.
2. Make one connection for each login, then a semantic model and an ontology on each connection.
3. Share each ontology with its group only.

The second way is stronger, because your database also enforces the limit. A person who can use a connection can read everything its login can read.

Check the result: open **Access review** and filter by one person of each group.

## Good to know

- An ontology keeps working when its owner loses access to the semantic model or the connection below it. To close it, change its access or its owner.
- When access is taken away, people keep their old chats and can read them. They cannot ask new questions.
- Connected AI apps and personal access tokens have the access of their user, not more. They cannot share anything.
- Every change of access, owner, group and switch is in the audit log, without content.
