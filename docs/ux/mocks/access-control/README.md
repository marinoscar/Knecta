# Access control: approved mocks

These pictures show groups, sharing and access review for connections, semantic models and ontologies. They belong to [epic #1372](https://github.com/marinoscar/knecta/issues/1372) and were approved by the owner on 2026-12-29. All are in the dark theme. The people and the data are invented. The pictures were made inside the real Knecta web app with a prototype, so menus and controls are the app's own. Build the flow, layout and content shown here. The component kit and the theme decide the components. Nothing shown here is built yet.

## 01-groups

Administration > Groups lists the teams that things are shared with, and their members. An administrator can create, edit and delete a group.

![01-groups, dark](01-groups.png)

## 02-new-group

A new group has a name, an optional description and members. Members get everything that is shared with the group.

![02-new-group, dark](02-new-group.png)

## 03-share-connection

The owner shares a connection with a person, a group or everyone. A connection has one level, "Can use": browse the tables its login can read and build semantic models, without ever seeing the password.

![03-share-connection, dark](03-share-connection.png)

## 04-ontologies-private

The list shows only what the person can reach, with its owner and their access. A new item is private until it is shared.

![04-ontologies-private, dark](04-ontologies-private.png)

## 05-share-ontology

Sharing an ontology with a group as "Can use" lets its members view it and ask questions. They need no access to the connection, and answers can include any data the ontology reaches.

![05-share-ontology, dark](05-share-ontology.png)

## 06-share-semantic-model

A semantic model shared as "Can edit" can be changed by that person. Adding tables or testing queries also needs access to the connection.

![06-share-semantic-model, dark](06-share-semantic-model.png)

## 07-viewer-home

A Viewer with one shared ontology can ask questions about it. The menu holds only what a Viewer may open.

![07-viewer-home, dark](07-viewer-home.png)

## 08-viewer-nothing-shared

A person with nothing shared sees why the page is empty and whom to ask.

![08-viewer-nothing-shared, dark](08-viewer-nothing-shared.png)

## 09-no-access

A link to something not shared with you looks the same as a page that does not exist.

![09-no-access, dark](09-no-access.png)

## 10-access-removed-chat

After access is removed, the old chat stays readable. A notice replaces the question box.

![10-access-removed-chat, dark](10-access-removed-chat.png)

## 11-edit-without-connection

"Can edit" without the connection allows changes to names, descriptions and synonyms. Actions that need the connection are disabled, and a banner says why and whom to ask.

![11-edit-without-connection, dark](11-edit-without-connection.png)

## 12-access-review

An administrator sees every item that can be shared, its owner and who can reach it, and can export the list. Public chat links can be switched off here.

![12-access-review, dark](12-access-review.png)

## 13-change-owner

An administrator hands an item to a new owner, for example when someone leaves. Access already granted stays as it is.

![13-change-owner, dark](13-change-owner.png)

## 14-share-ontology-phone

On a phone, the share dialog fills the screen.

<img src="14-share-ontology-phone.png" alt="14-share-ontology-phone, dark" width="390">

## 15-access-review-phone

On a phone, access review is a list of cards with the actions in a menu.

<img src="15-access-review-phone.png" alt="15-access-review-phone, dark" width="390">

## Where the pictures and the plan differ

- With "Can edit" but no connection, the actions on the model's Overview that need the connection are disabled too. No picture shows this.
- Sofía has one model, so her question box shows no model name.
- The plan puts a "Who can create connections" switch next to "Public chat links" on the access review page. The pictures show only the second.
- The plan leaves administrators out of the people count of access review. The counts in picture 12 appear to include Javier, an administrator.

## Source

`source/prototype.patch` is the throw-away prototype behind the pictures. It applies to `main` at commit `21fb11e1`, uses fixtures with no API, is never merged and is not a base for the implementation.

To retake the pictures, use a scratch worktree of that commit. The shot names are the picture names. The browser is headful Chromium under a virtual display, never headless.

```bash
npm ci
git apply <path to>/source/prototype.patch
npm -w apps/web run build
UX_SCREENS_OUT=$PWD/out UX_SCREENS_MODES=dark xvfb-run -a node scripts/ux-screens/web.mjs <shot names>
```
