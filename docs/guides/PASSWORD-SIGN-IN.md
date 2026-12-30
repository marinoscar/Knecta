# Password sign-in: deployment guide

This guide shows how to deploy Knecta with email and password sign-in, with single sign-on only, or with both. It starts from an empty database. Design and security details are in [SECURITY-ARCHITECTURE.md](../SECURITY-ARCHITECTURE.md), "Password sign-in". Routes are in [API.md](../API.md).

---

## Overview

Knecta has three sign-in methods:

| Method | Switched on by | Default |
|---|---|---|
| Email and password | The **super administrator**, in **Administration > Authentication** (system setting `auth.password.enabled`). Always on when neither Google nor Microsoft is configured | off |
| Google | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (both) | off when unset |
| Microsoft | `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` (both) | off when unset |

- Any mix is valid. There is always at least one way in: with no provider configured, password sign-in is on and cannot be turned off.
- Turning password sign-in on or off needs no server access and no restart. Google and Microsoft stay environment variables because they need secrets.
- The email is the user name. One person has one account however they sign in.
- Knecta sends no email for passwords: no reset link, no invitation mail, no notice. An administrator creates passwords and hands them over.
- The email allowlist applies to every method.

Pick a mode:

| Mode | Use it when |
|---|---|
| [Password only](#mode-1-password-only) | There is no outside identity provider, or the network is closed (air-gapped) |
| [Single sign-on only](#mode-2-single-sign-on-only) | Today's behaviour. Nothing to do on an existing deployment |
| [Mixed](#mode-3-password-and-single-sign-on-together) | Some people use Google or Microsoft, others use a password |

Variables referenced below live in `infra/compose/.env` (template: `infra/compose/.env.example`).

| Variable | Default | Meaning |
|---|---|---|
| `INITIAL_ADMIN_EMAIL` | none | The first administrator, who is also the super administrator |
| `INITIAL_ADMIN_AUTH` | `sso` | How the first administrator signs in: `sso` or `password` |
| `INITIAL_ADMIN_PASSWORD` | unset | First password of the first administrator when `INITIAL_ADMIN_AUTH=password`. Remove it after the first sign-in |

---

## Switching password sign-in on and off

![Authentication administration page with the Email and password switch, the provider status and the password rules](../ux/screenshots/web-admin-authentication-desktop-dark.png)

*Administration > Authentication (sample data).*

Only the **super administrator** can switch it: the active user with the Admin role whose email equals `INITIAL_ADMIN_EMAIL` (case-insensitive). Other administrators see the switch read-only. With `INITIAL_ADMIN_EMAIL` unset, nobody can switch it.

1. Sign in as the super administrator (a browser session; a personal access token is refused).
2. Open **Administration > Authentication** (`/admin/settings/authentication`).
3. Use the switch on the **Email and password** row. It takes effect on the sign-in page and for new users without a restart. Turning it off asks for confirmation and names how many users sign in only with a password.

Turning it off:

- does not end existing sessions;
- makes password sign-in and every password route answer 404 from then on. Stored passwords are kept and work again when it is turned on;
- is refused while no single sign-on provider is configured (409 `NO_OTHER_SIGN_IN_METHOD`; the switch is locked on);
- is refused while the super administrator has no Google or Microsoft identity (409 `WOULD_LOCK_OUT_SUPER_ADMIN`). Sign in once with single sign-on as `INITIAL_ADMIN_EMAIL` first;
- suspends the "must change" mark: a user marked "must change" who signs in with single sign-on is not asked for a new password while passwords are off. The mark applies again when password sign-in is turned back on.

The route behind the switch is `PUT /api/admin/auth/password-sign-in` `{ "enabled": true }` ([API.md](../API.md)). Each change is audited as `auth.password_sign_in_switched`. `PATCH /api/system-settings` cannot change it (400 `USE_SIGN_IN_METHOD_ROUTE`).

---

## Mode 1: password only

No Google, no Microsoft. This works with no outbound network for sign-in: the hash runs inside the API, and no step needs an identity provider or an email server.

Air-gapped note: sign-in needs nothing from outside. Other features have their own needs (for example the Data Agent calls a language-model provider you configure), so check those separately.

### Steps, from an empty database

1. **Prepare the services.** An external PostgreSQL server is required, and the `devnet` Docker network must exist (`docker network create devnet`). See the README.
2. **Copy the environment file.**
   ```bash
   cp infra/compose/.env.example infra/compose/.env
   ```
3. **Set the first administrator** in `infra/compose/.env`. No variable switches password sign-in on: without a provider it is always on.
   ```bash
   INITIAL_ADMIN_EMAIL=admin@example.com
   INITIAL_ADMIN_AUTH=password
   INITIAL_ADMIN_PASSWORD=choose-a-long-temporary-password
   ```
   Remove (or leave empty) `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, which the template fills with placeholders. A provider is on only when both its id and secret are set.
   The temporary password follows the password rules: at least 12 characters, not a common password, not the email.
4. **Set the other required variables** (database, `JWT_SECRET`, `ENCRYPTION_KEY`, `APP_URL`). See the template.
5. **Start the stack** from `infra/compose`:
   ```bash
   docker compose -f base.compose.yml -f prod.compose.yml up -d
   ```
   Use `dev.compose.yml` instead of `prod.compose.yml` for development.
6. **Apply the migrations.** The API does not migrate by itself. On a fresh database run, in the API container, `npm run prisma:migrate` (in development, `node scripts/run-migrations.mjs`). Then restart the API if it stopped for lack of tables.
7. **Check the start.** On first start the API creates the user `INITIAL_ADMIN_EMAIL` with the Admin role and the password, marked "must change at next sign-in", and turns the `auth.password.enabled` setting on. If a variable is wrong, the API stops and names it (see [Troubleshooting](#troubleshooting)).
8. **First sign-in.** Open `APP_URL`. The sign-in page shows the email and password form and no provider buttons. Sign in with `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD`. Knecta asks you to choose your own password before anything else. Choose one that meets the rules. You land in the app as Admin.
   ![Sign-in page with only the email and password form and the Forgot password link](../ux/screenshots/web-login-password-only-desktop-dark.png)

   *The sign-in page with no provider configured.*
9. **Remove the temporary password.** Delete `INITIAL_ADMIN_PASSWORD` from `infra/compose/.env` and restart the API. Keep `INITIAL_ADMIN_AUTH=password`. Once the administrator has a password, the variable is ignored and never overwrites it, but it is a plain-text secret and should not stay in the file.
10. **Add users.** See [Adding users](#adding-users).

---

## Mode 2: single sign-on only

This is the default: the password switch is off. Set Google, Microsoft or both:

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_CALLBACK_URL=https://knecta.example.com/api/auth/google/callback
INITIAL_ADMIN_EMAIL=admin@example.com
```

Leave the password switch off. `INITIAL_ADMIN_AUTH` stays `sso` (or unset). The first person who signs in with Google or Microsoft as `INITIAL_ADMIN_EMAIL` becomes Admin. Every password route answers 404 and the web shows no password field.

With `INITIAL_ADMIN_AUTH=sso`, the API refuses to start when no provider is on and the first administrator does not exist yet.

Steps from an empty database are as in mode 1, with the variables above and no password. After the first sign-in, add people from the allowlist or by invitation (see [Adding users](#adding-users)).

---

## Mode 3: password and single sign-on together

Configure at least one provider, then switch password sign-in on in the panel:

```bash
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
INITIAL_ADMIN_EMAIL=admin@example.com
INITIAL_ADMIN_AUTH=sso            # or password
```

With `sso`, sign in as `INITIAL_ADMIN_EMAIL`, open **Administration > Authentication** and turn **Email and password** on. With `password`, giving the first administrator a password turns it on at start.

- The sign-in page shows the provider buttons and the email and password form.
- Choose how the first administrator signs in:
  - `sso`: nothing is created at start. The first person who signs in with the provider as `INITIAL_ADMIN_EMAIL` becomes Admin.
  - `password`: as in mode 1 (set `INITIAL_ADMIN_PASSWORD`; the switch is turned on at start; change the password at first sign-in, remove it from the file).
- One account can have both. A user with a password who signs in with Google or Microsoft with the same email lands in the same account. A single sign-on user gets a password only when an administrator sets one or the user sets one in **Settings > Sign-in and security**.
- A deployment that can use single sign-on should prefer it for administrators: there is no multi-factor authentication for passwords.

---

## Adding users

All of this is in **Administration > Users** (`/admin/settings/users`), for a user with the `users:write` permission (Admin). It needs a web session; a personal access token is refused.

**Add an email and password user** (offered when password sign-in is on):

![Add user dialog with email, role, a generated password and the require-new-password switch](../ux/screenshots/web-admin-add-user-password-desktop-dark.png)

*Adding an email and password user (sample data).*

1. Choose **Add user** and the email and password option, then enter the email and role.
2. Type a password, or generate one. Knecta shows the password once.
3. Leave "Require a new password at next sign-in" on (the default).
4. Choose **Add user**. The password is shown once in the dialog. Hand it to the person yourself (in person, by phone, by a password manager). Knecta sends nothing.
5. The person signs in and must choose their own password first.

**Invite a single sign-on user** (offered when Google or Microsoft is on): choose the single sign-on option, enter the email and role, and choose **Invite**. The email goes on the allowlist with that role. The person signs in with their provider and gets the role the first time. No password is created.

Emails added through the Allowlist page keep working and get the default role.

---

## Resetting a forgotten password

There is no email reset. The "Forgot password" page on the sign-in page tells the person to ask an administrator.

The administrator opens **Administration > Users**, opens the row menu of the user and chooses **Set a new password**, then types or generates a new one, with "Require a new password at next sign-in" on. This:

- clears a lock and the failure count;
- signs the user out of every device;
- records who set it and when (ids only, never the password).

An administrator cannot use this on their own account. They use **Settings > Sign-in and security > Change password**, which asks for the current password. If the only administrator is locked out of everything, see [Troubleshooting](#troubleshooting).

Other actions in the row menu: **Unlock account** (shown while locked), **Require a new password at next sign-in**, **Sign out of all devices**.

---

## Lockout and unlock

![Sign-in page showing the too many attempts message with the Sign in button disabled](../ux/screenshots/web-login-locked-desktop-dark.png)

*A locked sign-in (sample data).*

- After 5 wrong passwords in a row for one email, password sign-in for that email is locked for 15 minutes. The sign-in page says "Too many attempts. Try again in N minutes, or ask an administrator."
- An email that does not exist locks the same way, so the lock tells nobody whether an account exists.
- The lock is on password sign-in only. Single sign-on for the same user still works.
- An administrator can unlock at once from **Administration > Users** (row menu, **Unlock account**), or by setting a new password.
- A separate limit of 10 sign-in attempts per minute per client address answers 429 and a `Retry-After` header.
- Locks of unknown emails are kept in the database, as those of accounts: every API process sees them and a restart does not clear them.

Change the threshold and duration in the `auth.password` system settings (below).

---

## Password rules and settings

The rules apply to every password that is set (by an administrator, by the user, and for `INITIAL_ADMIN_PASSWORD`):

- at least `minLength` characters (default 12) and at most 128;
- not on the bundled list of common passwords (when `blockCommon` is on);
- not equal to the email;
- no composition rules, no periodic expiry.

Settings (`PATCH /api/system-settings`, block `auth.password`; see [SETTINGS.md](../specs/SETTINGS.md)):

| Key | Default | Bounds |
|---|---|---|
| `minLength` | 12 | 8-128 |
| `blockCommon` | true | on or off |
| `lockoutThreshold` | 5 | 3-20 |
| `lockoutMinutes` | 15 | 1-1440 |

Example:

```bash
curl -X PATCH https://knecta.example.com/api/system-settings \
  -H "Authorization: Bearer <administrator token>" \
  -H "Content-Type: application/json" \
  -d '{ "auth": { "password": { "minLength": 14 } } }'
```

Changes apply at once. **Administration > Authentication** (`/admin/settings/authentication`) shows which methods are on, the variable that switches each, user counts (with password, with single sign-on, locked, must change) and the state of the first administrator.

---

## Upgrading an existing deployment

`AUTH_PASSWORD_ENABLED` is no longer read: if it is set, the API only logs a warning at start, so remove it.

The setting that replaces it, `auth.password.enabled`, starts **off**. What that means:

| Your deployment | After the upgrade |
|---|---|
| Single sign-on only | No change |
| Password only (no provider configured) | No change: password sign-in is forced on |
| Password and single sign-on | **Password sign-in is off** until the super administrator turns it on |

For a mixed deployment, plan this before you upgrade:

1. Check that `INITIAL_ADMIN_EMAIL` is set, that this user is an active Admin, and that they can sign in with Google or Microsoft with that email. People already signed in stay signed in.
2. Upgrade and restart.
3. Sign in as the super administrator with single sign-on and turn **Email and password** on in **Administration > Authentication**.

A restart does not turn it on by itself: `INITIAL_ADMIN_AUTH=password` switches it on only at the moment the bootstrap gives the first administrator a password. If the super administrator cannot use single sign-on, see [Troubleshooting](#troubleshooting).

Migrations only add. Users, stored passwords, sessions, personal access tokens, connected apps and the allowlist are kept.

---

## Switching modes

Password sign-in is switched in the panel. Providers are variables in `infra/compose/.env`; restart the API after editing them (`docker compose ... up -d`).

| From | To | Change |
|---|---|---|
| Single sign-on only | Mixed | Turn **Email and password** on. Add password users from Users, or set a password for an existing user |
| Mixed | Single sign-on only | Turn it off. Passwords stay stored but cannot be used. Users without a provider identity cannot sign in |
| Mixed or single sign-on | Password only | First set a password for the administrators (or use `INITIAL_ADMIN_AUTH=password`), then remove the provider ids and secrets. Password sign-in is then forced on. Users without a password cannot sign in until an administrator sets one |
| Password only | Mixed | If the setting is on (the bootstrap turned it on), just add the provider. If it is off (`GET /api/admin/auth-status`, `methods.password.setting`), password sign-in goes off when the provider is added: the super administrator then signs in with single sign-on and turns it on. The switch is locked while no provider is configured |
| Single sign-on only, first administrator | Password for the first administrator | Set `INITIAL_ADMIN_AUTH=password` and `INITIAL_ADMIN_PASSWORD`. If that user exists without a password, they only get the credential, and password sign-in is switched on. Remove the variable after the first sign-in |

Before you switch a method off, make sure at least one administrator can still sign in with a method that stays on.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The API logs a warning about a password environment variable that is no longer read | Remove that variable. Use the switch in **Administration > Authentication** |
| The API stops with a message naming `INITIAL_ADMIN_AUTH`, `INITIAL_ADMIN_PASSWORD` or `INITIAL_ADMIN_EMAIL` | `INITIAL_ADMIN_AUTH` is not `sso` or `password`; or `password` without `INITIAL_ADMIN_EMAIL`, or without `INITIAL_ADMIN_PASSWORD` while the administrator has no password; or the password fails the rules (the message lists which); or `sso` with no provider on and the administrator not created yet. Fix the named variable |
| `POST /api/auth/login`, `/api/users/password/generate` or another password route answers 404 | Password sign-in is off. The super administrator turns it on in **Administration > Authentication**. The invitation route answers 404 when no Google or Microsoft provider is on |
| The switch on the Authentication page is disabled | You are not the super administrator, or `INITIAL_ADMIN_EMAIL` is unset, or no provider is configured (forced on) |
| The super administrator cannot sign in because password sign-in is off and single sign-on does not work for them | Remove the provider ids and secrets and restart: password sign-in is forced on. Sign in with the password and fix the cause. To keep passwords on after you restore the providers, the stored setting must be on; the switch is locked while forced, so call `PUT /api/admin/auth/password-sign-in` `{ "enabled": true }` with your web session's access token first. With no password, set `INITIAL_ADMIN_AUTH=password` and `INITIAL_ADMIN_PASSWORD` |
| `/api/auth/google` or `/api/auth/microsoft` answers 404 | That provider is off: set both its client id and secret |
| The sign-in page shows no password form | Password sign-in is off (`GET /api/auth/providers` shows `password.enabled: false`) |
| "The email or password is not correct." | One message for every failure: wrong password, unknown email, disabled user, email not on the allowlist, or no password set. Check the allowlist and Users, then set a password |
| "Too many attempts. Try again later, or ask an administrator." (423) | The email is locked. Wait for the time shown or unlock it from Users |
| 429 on sign-in | More than 10 attempts per minute from one address. Wait and retry. Behind a proxy, check that it forwards the client address in `X-Forwarded-For` |
| After a restart the administrator's temporary password no longer works | It was changed at the first sign-in. The variable is ignored once a password exists; it never resets it. Another administrator can set a password. If none can sign in, see below |
| A user is told to choose a new password and cannot use other pages | The password is marked "must change". They finish the change on the page shown. When an administrator marks a password "must change" during a live session, it takes effect at that session's next refresh, within 15 minutes |
| The only administrator forgot the password | There is no email reset. Another administrator sets a new one. With none, start `INITIAL_ADMIN_AUTH=sso` with a provider, or ask your database administrator to remove the administrator's row in `user_credentials` and set `INITIAL_ADMIN_AUTH=password` with a new `INITIAL_ADMIN_PASSWORD` (it applies only while that user has no password), then restart and remove the variable after sign-in |
