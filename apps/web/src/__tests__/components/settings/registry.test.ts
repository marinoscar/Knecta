import { describe, it, expect } from 'vitest';
import SettingsIcon from '@mui/icons-material/Settings';
import {
  cardPermissionGranted,
  cardVisibility,
  settingsCard,
  settingsCardForPath,
  settingsPageTitle,
  visibleSettingsSections,
  type SettingsSectionDef,
} from '../../../components/settings/registry';
import { ADMIN_SECTIONS } from '../../../config/adminSections';
import { USER_SETTINGS_SECTIONS } from '../../../config/userSettingsSections';

const SECTIONS: SettingsSectionDef[] = [
  {
    label: 'Open',
    cards: [
      { title: 'Profile', description: 'p', Icon: SettingsIcon, path: '/hub/profile' },
      { title: 'Jobs', description: 'j', Icon: SettingsIcon, path: '/hub/jobs', permission: 'jobs:read' },
      { title: 'Job insights', description: 'ji', Icon: SettingsIcon, path: '/hub/jobs/insights', permission: 'jobs:read' },
    ],
  },
  {
    label: 'Admin',
    cards: [
      { title: 'Users', description: 'u', Icon: SettingsIcon, path: '/hub/users', adminOnly: true },
      { title: 'Either', description: 'e', Icon: SettingsIcon, path: '/hub/either', permission: ['a:read', 'b:read'] },
      { title: 'Nobody', description: 'n', Icon: SettingsIcon, path: '/hub/nobody', permission: [] },
    ],
  },
  {
    label: 'Help',
    cards: [{ title: 'Help', description: 'h', Icon: SettingsIcon, path: '/hub/help', permission: 'never', alwaysShow: true }],
  },
];

const titles = (sections: SettingsSectionDef[]) => sections.map((s) => [s.label, s.cards.map((c) => c.title)]);
const viewer = (permissions: string[] = [], isAdmin = false) => cardVisibility((p) => permissions.includes(p), isAdmin);

describe('cardPermissionGranted', () => {
  const has = (p: string) => p === 'a:read';
  it('admits everyone without a gate, needs the one permission of a string, any one of an array', () => {
    expect(cardPermissionGranted(undefined, has)).toBe(true);
    expect(cardPermissionGranted('', has)).toBe(true);
    expect(cardPermissionGranted('a:read', has)).toBe(true);
    expect(cardPermissionGranted('b:read', has)).toBe(false);
    expect(cardPermissionGranted(['b:read', 'a:read'], has)).toBe(true);
    expect(cardPermissionGranted(['b:read'], has)).toBe(false);
  });
  it('fails closed on an empty array', () => {
    expect(cardPermissionGranted([], () => true)).toBe(false);
  });
});

describe('visibleSettingsSections', () => {
  it('filters by permission and drops groups left empty', () => {
    expect(titles(visibleSettingsSections(SECTIONS, viewer()))).toEqual([
      ['Open', ['Profile']],
      ['Help', ['Help']],
    ]);
    expect(titles(visibleSettingsSections(SECTIONS, viewer(['jobs:read', 'b:read'])))).toEqual([
      ['Open', ['Profile', 'Jobs', 'Job insights']],
      ['Admin', ['Either']],
      ['Help', ['Help']],
    ]);
  });

  it('shows adminOnly cards to admins only', () => {
    expect(titles(visibleSettingsSections(SECTIONS, viewer([], true)))).toContainEqual(['Admin', ['Users']]);
    expect(visibleSettingsSections(SECTIONS, viewer(['a:read'], false)).flatMap((s) => s.cards).map((c) => c.title)).not.toContain('Users');
  });

  it('searches card titles case-insensitively, trimmed', () => {
    expect(titles(visibleSettingsSections(SECTIONS, viewer(['jobs:read']), '  JOB '))).toEqual([['Open', ['Jobs', 'Job insights']]]);
    expect(visibleSettingsSections(SECTIONS, viewer(), 'zzz')).toEqual([]);
  });

  it('applies the search to alwaysShow cards too', () => {
    expect(titles(visibleSettingsSections(SECTIONS, viewer(), 'help'))).toEqual([['Help', ['Help']]]);
    expect(titles(visibleSettingsSections(SECTIONS, viewer(), 'profile'))).toEqual([['Open', ['Profile']]]);
  });
});

describe('settingsCardForPath and settingsPageTitle', () => {
  it('picks the longest card path on segment boundaries', () => {
    expect(settingsCardForPath(SECTIONS, '/hub/jobs/insights/42')?.title).toBe('Job insights');
    expect(settingsCardForPath(SECTIONS, '/hub/jobs/7')?.title).toBe('Jobs');
    expect(settingsCardForPath(SECTIONS, '/hub/jobsx')).toBeNull();
    expect(settingsCardForPath(SECTIONS, '/hub')).toBeNull();
  });

  it('titles the hub with its own title and is null outside the surface', () => {
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hub')).toBe('Hub');
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hub/unknown')).toBe('Hub');
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hub/profile')).toBe('Profile');
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hub/jobs/insights')).toBe('Job insights');
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hubs')).toBeNull();
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/')).toBeNull();
  });

  it('does not apply permissions to titles', () => {
    expect(settingsPageTitle(SECTIONS, '/hub', 'Hub', '/hub/nobody')).toBe('Nobody');
  });

  it('finds a card by its exact path, or throws', () => {
    expect(settingsCard(SECTIONS, '/hub/users').title).toBe('Users');
    expect(() => settingsCard(SECTIONS, '/hub/missing')).toThrow(/No settings card/);
  });
});

describe('the app registries', () => {
  it('declare the per-user groups and cards', () => {
    expect(titles(USER_SETTINGS_SECTIONS)).toEqual([
      ['Account', ['Profile', 'Appearance', 'Sign-in and security', 'Access tokens']],
      ['AI', ['Default AI provider', 'AI usage', 'Connected apps']],
    ]);
    expect(USER_SETTINGS_SECTIONS.flatMap((s) => s.cards).every((c) => c.path?.startsWith('/settings/'))).toBe(true);
  });

  it('declare the admin groups and cards, every one under /admin/settings', () => {
    expect(titles(ADMIN_SECTIONS)).toEqual([
      ['People & access', ['Users', 'Groups', 'Access review', 'Allowlist', 'Authentication']],
      ['AI', ['LLM providers', 'Agent configuration', 'Semantic models', 'Ontology Doctor', 'Value index', 'Deep research', 'Web search', 'AI clients (MCP)', 'Benchmarks', 'Answers', 'AI usage', 'Token budgets']],
      ['Platform', ['Interface', 'Sample data', 'Change history', 'API reference', 'About']],
    ]);
    expect(ADMIN_SECTIONS.flatMap((s) => s.cards).every((c) => c.path?.startsWith('/admin/settings/'))).toBe(true);
  });

  it('show a plain viewer every user card and no admin card', () => {
    const plain = viewer(['user_settings:read', 'user_settings:write', 'llm_providers:read']);
    expect(visibleSettingsSections(USER_SETTINGS_SECTIONS, plain).flatMap((s) => s.cards)).toHaveLength(7);
    expect(visibleSettingsSections(ADMIN_SECTIONS, plain)).toEqual([]);
  });

  it('gate the admin cards on the permissions their pages and the API check', () => {
    const byTitle = (title: string) => ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === title)!;
    expect(byTitle('Users')).toMatchObject({ permission: 'users:read', adminOnly: true });
    expect(byTitle('Groups')).toMatchObject({ permission: 'users:read', path: '/admin/settings/groups' });
    expect(byTitle('Access review')).toMatchObject({ permission: 'rbac:manage', path: '/admin/settings/access-review' });
    expect(byTitle('Allowlist')).toMatchObject({ permission: 'allowlist:read' });
    expect(byTitle('LLM providers')).toMatchObject({ permission: 'llm_providers:read', adminOnly: true });
    expect(byTitle('Value index')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/value-index' });
    expect(byTitle('API reference')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/api-reference' });
    // GET /api/sample-data enforces system_settings:read (#1007).
    expect(byTitle('Sample data')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/sample-data' });
    expect(byTitle('Change history')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/change-history' });
    expect(byTitle('Deep research')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/deep-research' });
    expect(byTitle('Web search')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/web-search' });
    expect(byTitle('Benchmarks')).toMatchObject({ permission: 'benchmarks:read', path: '/admin/settings/benchmarks' });
    expect(byTitle('Answers')).toMatchObject({ permission: 'data_agent:diagnostics', path: '/admin/settings/answers' });
    expect(byTitle('AI usage')).toMatchObject({ permission: 'ai_usage:read', path: '/admin/settings/ai-usage' });
    expect(byTitle('Token budgets')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/token-budgets', description: 'Daily token caps and how long usage is kept.' });
    // GET /api/oauth/clients enforces oauth_clients:read (MCP hosted clients, #101).
    expect(byTitle('AI clients (MCP)')).toMatchObject({ permission: 'oauth_clients:read', path: '/admin/settings/ai-clients' });
    // GET /api/admin/auth-status and the password rules read system settings (issue #391).
    expect(byTitle('Authentication')).toMatchObject({ permission: 'system_settings:read', path: '/admin/settings/authentication' });
    for (const title of ['Agent configuration', 'Interface']) {
      expect(byTitle(title).permission).toBe('system_settings:read');
    }
  });

  it('declare About last, gated on system_settings:read (what GET /api/admin/about enforces)', () => {
    const all = ADMIN_SECTIONS.flatMap((s) => s.cards);
    const about = all[all.length - 1];
    expect(about).toMatchObject({
      title: 'About',
      description: 'Which commit of the source code is deployed here.',
      path: '/admin/settings/about',
      permission: 'system_settings:read',
    });
    expect(about.adminOnly).toBeUndefined();
    expect(viewer(['system_settings:read'])(about)).toBe(true);
    expect(viewer(['user_settings:read'], true)(about)).toBe(false);
    expect(settingsPageTitle(ADMIN_SECTIONS, '/admin/settings', 'Administration', '/admin/settings/about')).toBe('About');
  });
});

describe('the own AI usage card (#997)', () => {
  it('is shown to a Viewer, a Contributor and an Admin', () => {
    const card = settingsCard(USER_SETTINGS_SECTIONS, '/settings/ai-usage');
    expect(card).toMatchObject({ title: 'AI usage', description: 'The tokens you used and your daily limit.' });
    expect(viewer()(card)).toBe(true);
    expect(viewer(['data_agent:read', 'data_agent:write'])(card)).toBe(true);
    expect(viewer(['ai_usage:read'], true)(card)).toBe(true);
  });
});

describe('the MCP hosted-clients cards (#101)', () => {
  const cards = (sections: SettingsSectionDef[]) => sections.flatMap((s) => s.cards);

  it('show Connected apps to every viewer, ungated, at /settings/connected-apps', () => {
    const card = cards(USER_SETTINGS_SECTIONS).find((c) => c.title === 'Connected apps')!;
    expect(card).toMatchObject({ path: '/settings/connected-apps' });
    expect(card.permission).toBeUndefined();
    expect(card.adminOnly).toBeUndefined();
    expect(viewer()(card)).toBe(true);
    expect(settingsCardForPath(USER_SETTINGS_SECTIONS, '/settings/connected-apps')).toBe(card);
    expect(settingsPageTitle(USER_SETTINGS_SECTIONS, '/settings', 'Settings', '/settings/connected-apps')).toBe('Connected apps');
  });

  it('show AI clients (MCP) only with oauth_clients:read, and find it by search', () => {
    const card = cards(ADMIN_SECTIONS).find((c) => c.title === 'AI clients (MCP)')!;
    expect(viewer(['system_settings:read'], true)(card)).toBe(false);
    expect(viewer(['oauth_clients:read'], true)(card)).toBe(true);
    expect(titles(visibleSettingsSections(ADMIN_SECTIONS, viewer(['oauth_clients:read']), 'mcp'))).toEqual([['AI', ['AI clients (MCP)']]]);
    expect(settingsPageTitle(ADMIN_SECTIONS, '/admin/settings', 'Administration', '/admin/settings/ai-clients')).toBe('AI clients (MCP)');
  });
});

describe('the Access tokens card (#153)', () => {
  it('shows to every viewer, ungated, in the Account group at /settings/tokens', () => {
    const account = USER_SETTINGS_SECTIONS.find((s) => s.label === 'Account')!;
    const card = account.cards.find((c) => c.title === 'Access tokens')!;
    expect(card).toMatchObject({
      description: 'Personal access tokens for the API, CLI and scripts.',
      path: '/settings/tokens',
    });
    expect(card.permission).toBeUndefined();
    expect(card.adminOnly).toBeUndefined();
    expect(viewer()(card)).toBe(true);
    expect(settingsCardForPath(USER_SETTINGS_SECTIONS, '/settings/tokens')).toBe(card);
    expect(settingsPageTitle(USER_SETTINGS_SECTIONS, '/settings', 'Settings', '/settings/tokens')).toBe('Access tokens');
  });
});

describe('the Answers card (#976)', () => {
  const card = () => ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === 'Answers')!;

  it('shows only with data_agent:diagnostics, the admin role alone or system settings not being enough', () => {
    expect(viewer(['data_agent:diagnostics'])(card())).toBe(true);
    expect(viewer(['system_settings:read', 'benchmarks:read', 'data_agent:read'], true)(card())).toBe(false);
  });

  it('is the only card someone with just that permission sees, and titles its page', () => {
    expect(titles(visibleSettingsSections(ADMIN_SECTIONS, viewer(['data_agent:diagnostics'])))).toEqual([['AI', ['Answers']]]);
    expect(settingsPageTitle(ADMIN_SECTIONS, '/admin/settings', 'Administration', '/admin/settings/answers')).toBe('Answers');
  });
});

describe('the AI usage card (#996)', () => {
  const card = () => ADMIN_SECTIONS.flatMap((s) => s.cards).find((c) => c.title === 'AI usage')!;

  it('shows only with ai_usage:read, the admin role alone or system settings not being enough', () => {
    expect(card().description).toBe('Tokens by person, feature, model and token type.');
    expect(viewer(['ai_usage:read'])(card())).toBe(true);
    expect(viewer(['system_settings:read', 'users:read', 'data_agent:diagnostics'], true)(card())).toBe(false);
  });

  it('titles its page and the page of one person', () => {
    const title = (path: string) => settingsPageTitle(ADMIN_SECTIONS, '/admin/settings', 'Administration', path);
    expect(title('/admin/settings/ai-usage')).toBe('AI usage');
    expect(title('/admin/settings/ai-usage/users/u-1')).toBe('AI usage');
  });
});
