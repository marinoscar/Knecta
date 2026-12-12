import inquirer from 'inquirer';
import { showDevMenu } from './dev-menu.js';
import { showTestMenu } from './test-menu.js';
import { showPrismaMenu } from './prisma-menu.js';
import { showAuthMenu } from './auth-menu.js';
import { showApiMenu } from './api-menu.js';
import { showStorageMenu } from './storage-menu.js';
import { showSyncMenu } from './sync-menu.js';
import { showSettingsMenu } from './settings-menu.js';
import * as output from '../utils/output.js';
import { loadTokens, getUserFromToken } from '../lib/auth-store.js';
import { getApiUrl } from '../lib/config-store.js';
import { GLYPHS, brandBanner, c, colorBanner, isColorEnabled } from '../utils/brand.js';
import { installPromptTheme } from './prompt-theme.js';

/**
 * Show the main interactive menu
 */
/** The main menu's choices: a label and a dim description, no icons. */
export function mainMenuChoices(): Array<{ name: string; value: string; short?: string } | InstanceType<typeof inquirer.Separator>> {
  const item = (label: string, description: string, value: string) => ({
    name: `${label.padEnd(16)}${c.dim(description)}`,
    short: label,
    value,
  });
  return [
    item('Development', 'start, stop, rebuild', 'dev'),
    item('Testing', 'run tests, typecheck', 'test'),
    item('Database', 'prisma operations', 'prisma'),
    item('Authentication', 'login, logout', 'auth'),
    item('API', 'users, allowlist, settings', 'api'),
    item('Storage', 'upload, download, list', 'storage'),
    item('Sync folder', 'sync files to cloud', 'sync'),
    item('Settings', 'API URL, config', 'settings'),
    new inquirer.Separator(),
    { name: 'Exit', value: 'exit' },
  ];
}

/** The dim subtitle: the configured API URL and, when logged in, the email. */
export function menuSubtitle(): string {
  let email: string | undefined;
  try {
    const tokens = loadTokens();
    email = tokens ? getUserFromToken(tokens)?.email : undefined;
  } catch {
    email = undefined;
  }
  return `Server: ${getApiUrl()}${email ? `  ${GLYPHS.dot}  ${email}` : ''}`;
}

/** The framed header above the main menu: the brand banner and the subtitle. */
export function mainMenuFrame(columns: number = output.terminalColumns()): string[] {
  const bordered = columns >= output.NARROW_COLUMNS;
  const banner = colorBanner(brandBanner(bordered ? columns - 6 : columns), isColorEnabled(), process.env);
  return output.frameLines('Menu', [...banner, '', c.dim(menuSubtitle())], [], columns);
}

/**
 * Show the main interactive menu
 */
export async function showMainMenu(): Promise<void> {
  installPromptTheme();
  output.blank();
  for (const line of mainMenuFrame()) console.log(line);
  output.blank();

  while (true) {
    const { action } = await inquirer.prompt([
      {
        type: 'list',
        name: 'action',
        message: c.dim('Choose an area'),
        choices: mainMenuChoices(),
      },
    ]);

    switch (action) {
      case 'dev':
        await showDevMenu();
        break;
      case 'test':
        await showTestMenu();
        break;
      case 'prisma':
        await showPrismaMenu();
        break;
      case 'auth':
        await showAuthMenu();
        break;
      case 'api':
        await showApiMenu();
        break;
      case 'storage':
        await showStorageMenu();
        break;
      case 'sync':
        await showSyncMenu();
        break;
      case 'settings':
        await showSettingsMenu();
        break;
      case 'exit':
        output.dim('Goodbye.');
        return;
    }
  }
}
