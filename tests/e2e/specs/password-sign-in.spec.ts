import { writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';

/**
 * AUTH.11 (#392, epic #381): the password-only lifecycle through the real web
 * UI, on a stack with no single sign-on provider, so email and password
 * sign-in is forced on (#477), started by `node scripts/e2e-password.mjs`.
 *
 *  1. The first administrator signs in with the password from the environment
 *     and must choose their own before anything else.
 *  2. Administration, Users, Add user: email, a generated password, "require a
 *     new password" on. The password is read in the dialog, where it is shown
 *     once.
 *  3. The new user signs in, is forced to change it, and lands in the app.
 *  4. Wrong passwords lock the account (and the form), the administrator sets
 *     a new password, and the user signs in with it and chooses their own.
 *
 * Every password the test uses is written to E2E_SECRETS_FILE so the script
 * can prove none of them reached the API's log.
 */

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? 'ana.root@example.com';
const ADMIN_FIRST_PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? 'amber-falcon-river-4471';
const ADMIN_OWN_PASSWORD = 'copper-lagoon-mesa-9032';
const USER_EMAIL = 'carlos.mendoza@example.com';
const USER_OWN_PASSWORD = 'violet-harbor-canyon-5518';
const USER_FINAL_PASSWORD = 'granite-meadow-ember-7782';

const secrets: string[] = [ADMIN_FIRST_PASSWORD, ADMIN_OWN_PASSWORD, USER_OWN_PASSWORD, USER_FINAL_PASSWORD];
const remember = (value: string) => {
  secrets.push(value);
  if (process.env.E2E_SECRETS_FILE) writeFileSync(process.env.E2E_SECRETS_FILE, JSON.stringify(secrets));
};

/** The sign-in rate limit is per client address: each phase of the story comes from its own address. */
let address = 10; // a public-looking address: the API ignores reserved ranges when it reads the forwarded one
async function newClientAddress(page: Page) {
  address += 1;
  await page.context().setExtraHTTPHeaders({ 'x-e2e-client-address': `11.7.0.${address}` });
}

async function fillSignIn(page: Page, email: string, password: string) {
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await fillSignIn(page, email, password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

async function chooseNewPassword(page: Page, password: string) {
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Save and continue' }).click();
}

async function expectInTheApp(page: Page) {
  await expect(page).not.toHaveURL(/\/(login|change-password)/);
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Logout' }).click();
  await expect(page).toHaveURL(/\/login/);
}

/** Reads the password a dialog shows (typed or generated) once Generate has filled it. */
async function generatedPassword(page: Page): Promise<string> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Generate' }).click();
  const field = dialog.getByLabel('Password', { exact: true });
  await expect(field).not.toHaveValue('');
  const value = await field.inputValue();
  expect(value.length).toBeGreaterThanOrEqual(12);
  remember(value);
  return value;
}

test('password-only deployment: first administrator, a new user, lockout and a reset', async ({ page }) => {
  let generated = '';
  if (process.env.E2E_SECRETS_FILE) writeFileSync(process.env.E2E_SECRETS_FILE, JSON.stringify(secrets));

  await test.step('the sign-in page offers email and password, and no single sign-on', async () => {
    await newClientAddress(page);
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Email' })).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeVisible();
    await expect(page.getByText(/continue with|Sign in with/i)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /google|microsoft/i })).toHaveCount(0);
  });

  await test.step('the first administrator signs in with the environment password and must change it', async () => {
    await fillSignIn(page, ADMIN_EMAIL, ADMIN_FIRST_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/change-password/);
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    // Nothing else is reachable until the password is changed.
    await page.goto('/admin/settings/users');
    await expect(page).toHaveURL(/\/change-password/);
  });

  await test.step('the administrator chooses their own password and lands in the app', async () => {
    await chooseNewPassword(page, ADMIN_OWN_PASSWORD);
    await expectInTheApp(page);
  });

  await test.step('Administration, Users, Add user: generate a password, require a change', async () => {
    await page.goto('/admin/settings');
    await page.getByRole('link', { name: /Users/ }).first().click();
    await expect(page).toHaveURL(/\/admin\/settings\/users/);
    await page.getByRole('button', { name: 'Add user' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Add user' })).toBeVisible();
    // Password only: no single-sign-on choice is offered.
    await expect(dialog.getByRole('button', { name: 'Single sign-on' })).toHaveCount(0);
    await dialog.getByRole('textbox', { name: 'Email' }).fill(USER_EMAIL);
    generated = await generatedPassword(page);
    await expect(dialog.getByText('You see this password only now.')).toBeVisible();
    const mustChange = dialog.getByLabel('Require a new password at next sign-in');
    await expect(mustChange).toBeChecked();
    // Copy it, as the administrator would to hand it over.
    await dialog.getByRole('button', { name: 'Copy password' }).click();

    await dialog.getByRole('button', { name: 'Add user' }).click();
    await expect(page.getByText(`Added ${USER_EMAIL}`)).toBeVisible();
    await expect(dialog).toBeHidden();
    // The user is listed as new (must change), and the password is shown nowhere any more.
    await expect(page.getByText(USER_EMAIL).first()).toBeVisible();
    await expect(page.getByText('Must change password at next sign-in').first()).toBeVisible();
    await expect(page.getByText(generated)).toHaveCount(0);
    await expect(page.locator(`input[value="${generated}"]`)).toHaveCount(0);
  });

  await test.step('the administrator signs out', async () => {
    await signOut(page);
  });

  await test.step('the new user signs in with the generated password and is forced to choose their own', async () => {
    await newClientAddress(page);
    await signIn(page, USER_EMAIL, generated);
    await expect(page).toHaveURL(/\/change-password/);
    await page.goto('/connections');
    await expect(page).toHaveURL(/\/change-password/);
    await chooseNewPassword(page, USER_OWN_PASSWORD);
    await expectInTheApp(page);
    await signOut(page);
  });

  await test.step('the old generated password no longer works, the new one does', async () => {
    await newClientAddress(page);
    await signIn(page, USER_EMAIL, generated);
    await expect(page.getByRole('alert').filter({ hasText: 'The email or password is not correct.' })).toBeVisible();
    await fillSignIn(page, USER_EMAIL, USER_OWN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expectInTheApp(page);
    await signOut(page);
  });

  await test.step('wrong passwords: one message each time, then the account is locked', async () => {
    await newClientAddress(page);
    await page.goto('/login');
    for (let attempt = 1; attempt <= 5; attempt++) {
      await fillSignIn(page, USER_EMAIL, `not-the-password-${attempt}-abc`);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'The email or password is not correct.' })).toBeVisible();
    }
    // The next attempt is refused as locked.
    await fillSignIn(page, USER_EMAIL, 'not-the-password-6-abc');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const locked = page.getByRole('alert').filter({ hasText: 'Too many attempts.' });
    await expect(locked).toBeVisible();
    await expect(locked).toContainText('ask an administrator');
    // Even the right password is not tried while the lock lasts.
    await page.getByLabel('Password', { exact: true }).fill(USER_OWN_PASSWORD);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled();
  });

  let reset = '';
  await test.step('the administrator sees the lock and sets a new password', async () => {
    await newClientAddress(page);
    await signIn(page, ADMIN_EMAIL, ADMIN_OWN_PASSWORD);
    await expectInTheApp(page);
    await page.goto('/admin/settings/users');
    await expect(page.getByText('Too many failed attempts').first()).toBeVisible();

    await page.getByRole('button', { name: `Actions for ${USER_EMAIL}` }).click();
    await page.getByRole('menuitem', { name: 'Set a new password' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: /Set a new password for/ })).toBeVisible();
    await expect(dialog.getByText('The account is unlocked.')).toBeVisible();
    reset = await generatedPassword(page);
    await dialog.getByRole('button', { name: 'Set password' }).click();
    await expect(page.getByText(/New password set for/)).toBeVisible();
    await expect(dialog).toBeHidden();
    // Unlocked: the row shows the new state (must change), not the lock.
    await expect(page.getByText('Too many failed attempts')).toHaveCount(0);
    await expect(page.getByText('Must change password at next sign-in').first()).toBeVisible();
    await signOut(page);
  });

  await test.step('the unlocked user signs in with the administrator’s password and chooses their own', async () => {
    await newClientAddress(page);
    await signIn(page, USER_EMAIL, USER_OWN_PASSWORD);
    await expect(page.getByRole('alert').filter({ hasText: 'The email or password is not correct.' })).toBeVisible();
    await fillSignIn(page, USER_EMAIL, reset);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/change-password/);
    await chooseNewPassword(page, USER_FINAL_PASSWORD);
    await expectInTheApp(page);
  });
});
