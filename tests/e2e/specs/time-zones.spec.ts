import { test, expect, type Page } from '@playwright/test';

/**
 * TZ.12 (#1162, epic #1145): the time zone journey through the real web UI,
 * with a browser in America/Bogota, on the stack of
 * `node scripts/e2e/time-zones.mjs`.
 *
 *  1. The Profile notice names the browser's zone.
 *  2. Europe/Madrid is chosen and saved; a list shows Madrid times without a reload.
 *  3. The tooltip of a time shows local and UTC.
 *  4. "Last 7 days" sends Madrid's midnight as a UTC instant.
 *  5. The administrator sets a schedule in America/Mexico_City and sees the UTC
 *     time and the next run.
 *  6. After signing in again, the zone is kept.
 *
 * The expected texts are worked out here with `Intl`, never with the app's own
 * date module.
 */

const BROWSER_ZONE = 'America/Bogota';
const PROFILE_ZONE = 'Europe/Madrid';
const SCHEDULE_ZONE = 'America/Mexico_City';

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this spec with node scripts/e2e/time-zones.mjs`);
  return value;
};

/** The wall clock of an instant in a zone. */
function clock(at: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return { day: `${parts.month} ${parts.day}`, year: parts.year, time: `${parts.hour}:${parts.minute}` };
}

const full = (at: Date, zone: string) => {
  const c = clock(at, zone);
  return `${c.day}, ${c.year}, ${c.time}`;
};

/** How a list shows a time two or more days old. */
const inList = (at: Date, zone: string) => {
  const c = clock(at, zone);
  return c.year === clock(new Date(), zone).year ? `${c.day}, ${c.time}` : full(at, zone);
};

const ymd = (at: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at);

const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The instant of 00:00 of a day in a zone (the zones used here never skip midnight). */
function midnight(day: string, zone: string): Date {
  const utc = Date.parse(`${day}T00:00:00Z`);
  for (let minutes = -14 * 60; minutes <= 14 * 60; minutes += 15) {
    const at = new Date(utc + minutes * 60_000);
    if (ymd(at, zone) === day && clock(at, zone).time === '00:00') return at;
  }
  throw new Error(`no midnight for ${day} in ${zone}`);
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

const answersAddress = () => `/admin/settings/answers?ontology=${env('E2E_ONTOLOGY_ID')}`;
const answers = (page: Page) => page.getByRole('table', { name: 'Answers' });
const timeOf = (page: Page, iso: string) => answers(page).locator(`time[datetime="${iso}"]`);
const timeZoneCard = (page: Page) =>
  page.locator('.MuiCard-root').filter({ has: page.getByRole('heading', { name: 'Time zone', exact: true }) });

test('a person in Bogota chooses Madrid, and an administrator schedules in Mexico City', async ({ page, browser, baseURL }) => {
  const email = env('E2E_ADMIN_EMAIL');
  const firstPassword = env('E2E_ADMIN_PASSWORD');
  const password = 'copper-lagoon-mesa-9032';
  const recent = new Date(env('E2E_RECENT_AT'));
  const recentIso = recent.toISOString();

  await test.step('the first administrator signs in', async () => {
    await signIn(page, email, firstPassword);
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await page.getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Save and continue' }).click();
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
    expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(BROWSER_ZONE);
  });

  await test.step('(1) the Profile notice names the browser zone', async () => {
    await page.goto('/settings/profile');
    await expect(page.getByRole('heading', { name: "Knecta is using your browser's time zone" })).toBeVisible();
    await expect(page.getByText(`Detected: ${BROWSER_ZONE} (UTC\u22125).`)).toBeVisible();
  });

  await test.step('before a choice, a list shows the browser zone', async () => {
    await page.goto(answersAddress());
    await expect(timeOf(page, recentIso)).toHaveText(inList(recent, BROWSER_ZONE));
    await expect(page.getByText("Times are shown in your browser's time zone")).toContainText(BROWSER_ZONE);
  });

  await test.step('(2) Madrid is chosen and saved, and the list follows without a reload', async () => {
    // Lost by any full page load.
    await page.evaluate(() => Object.assign(window, { __noReload: true }));
    await page.getByRole('link', { name: 'Change time zone' }).click();
    await page.getByRole('combobox', { name: 'Search a city or a zone' }).fill('Madrid');
    await page.getByRole('option', { name: /Europe\/Madrid/ }).click();
    await timeZoneCard(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Time zone saved')).toBeVisible();
    await expect(page.getByRole('heading', { name: "Knecta is using your browser's time zone" })).toHaveCount(0);

    await page.goBack();
    await expect(page.getByText('Times are shown in your time zone')).toContainText(PROFILE_ZONE);
    await expect(timeOf(page, recentIso)).toHaveText(inList(recent, PROFILE_ZONE));
    expect(await page.evaluate(() => (window as { __noReload?: boolean }).__noReload)).toBe(true);
  });

  await test.step('(3) the tooltip shows the local and the UTC time', async () => {
    await timeOf(page, recentIso).hover();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText(full(recent, PROFILE_ZONE));
    await expect(tooltip).toContainText(`${full(recent, 'UTC')} UTC`);
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
  });

  await test.step('(4) "Last 7 days" sends Madrid\'s midnight as a UTC instant', async () => {
    const expected = midnight(shiftDay(ymd(new Date(), PROFILE_ZONE), -6), PROFILE_ZONE).toISOString();
    const listed = page.waitForRequest((request) => {
      const url = new URL(request.url());
      // The list itself, after the choice: the 30 days shown before start weeks earlier.
      const from = url.searchParams.get('from');
      return url.pathname.endsWith('/answers') && !!from && Date.parse(from) > Date.now() - 10 * 86_400_000;
    });
    await page.getByRole('combobox', { name: 'Period' }).click();
    await page.getByRole('option', { name: 'Last 7 days' }).click();
    expect(new URL((await listed).url()).searchParams.get('from')).toBe(expected);
    // Half an hour after that midnight is in, half an hour before it is out.
    await expect(answers(page).getByText(env('E2E_QUESTION_INSIDE'))).toBeVisible();
    await expect(answers(page).getByText(env('E2E_QUESTION_OUTSIDE'))).toHaveCount(0);
  });

  await test.step('(5) a schedule in Mexico City shows its UTC time and next run', async () => {
    await page.goto('/admin/settings/ontology-doctor');
    const card = page.getByRole('region', { name: 'Daily quick check-up' });
    await card.getByRole('button', { name: 'Change' }).click();
    const dialog = page.getByRole('dialog', { name: 'Time zone of this schedule' });
    await dialog.getByRole('combobox', { name: 'Search a city or a zone' }).fill('Mexico_City');
    await dialog.getByRole('option', { name: /America\/Mexico_City/ }).click();
    await dialog.getByRole('button', { name: 'Use this zone' }).click();
    await card.getByLabel('Runs at').fill('06:15');

    // Mexico City is UTC−6 all year: 06:15 there is 12:15 UTC.
    const run = new Date();
    run.setUTCHours(12, 15, 0, 0);
    if (run.getTime() <= Date.now()) run.setUTCDate(run.getUTCDate() + 1);
    const day = ymd(run, PROFILE_ZONE) === ymd(new Date(), PROFILE_ZONE) ? 'today' : 'tomorrow';
    const nextRun = `${day} ${clock(run, PROFILE_ZONE).time}`;
    const utc = card.getByRole('group', { name: 'In UTC, as stored' });
    const next = card.getByRole('group', { name: 'Next run, in your time' });
    await expect(utc).toContainText('12:15 UTC, every day');
    await expect(next).toContainText(nextRun);

    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(card.getByText(/^Set by Ana Morales on /)).toBeVisible();
    await page.reload();
    await expect(card.getByRole('group', { name: 'Time zone of this schedule' })).toContainText(SCHEDULE_ZONE);
    await expect(card.getByLabel('Runs at')).toHaveValue('06:15');
    await expect(utc).toContainText('12:15 UTC, every day');
    await expect(next).toContainText(nextRun);
    await expect(card.getByText('This schedule is not in your time zone')).toBeVisible();
  });

  await test.step('(6) after signing in again, the zone is kept', async () => {
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Logout' }).click();
    await expect(page).toHaveURL(/\/login/);

    // A new browser profile, still in Bogota: nothing but the account can hold the zone.
    const context = await browser.newContext({ baseURL, timezoneId: BROWSER_ZONE, locale: 'en-US', viewport: { width: 1280, height: 900 } });
    const again = await context.newPage();
    await signIn(again, email, password);
    await expect(again.getByRole('button', { name: 'Account menu' })).toBeVisible();
    await again.goto(answersAddress());
    await expect(again.getByText('Times are shown in your time zone')).toContainText(PROFILE_ZONE);
    await expect(timeOf(again, recentIso)).toHaveText(inList(recent, PROFILE_ZONE));
    await again.goto('/settings/profile');
    await expect(again.getByRole('option', { name: /Europe\/Madrid/ })).toHaveAttribute('aria-selected', 'true');
    await expect(again.getByRole('heading', { name: "Knecta is using your browser's time zone" })).toHaveCount(0);
    await context.close();
  });
});
