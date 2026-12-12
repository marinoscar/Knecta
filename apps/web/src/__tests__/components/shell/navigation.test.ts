import { describe, it, expect } from 'vitest';
import { NAVIGATION, isDestinationVisible, owns, resolveActiveDestination, resolveDrillDown } from '../../../components/shell/navigation';

describe('resolveActiveDestination', () => {
  it('matches home only exactly', () => {
    expect(resolveActiveDestination('/')).toBe('home');
    expect(resolveActiveDestination('/unknown')).toBeNull();
  });

  it('owns nested routes by prefix', () => {
    expect(resolveActiveDestination('/agent')).toBe('agent');
    expect(resolveActiveDestination('/agent/chat-1')).toBe('agent');
    expect(resolveActiveDestination('/semantic-models/new')).toBe('semantic-models');
    expect(resolveActiveDestination('/data-imports/abc')).toBe('data-imports');
    expect(resolveActiveDestination('/ontologies/1')).toBe('ontologies');
  });

  it('does not treat a shared string prefix as ownership', () => {
    expect(resolveActiveDestination('/settings-extra')).toBeNull();
    expect(owns('/agent', '/agents')).toBe(false);
  });

  it('gives every admin route to the one Administration destination', () => {
    expect(resolveActiveDestination('/admin')).toBe('admin');
    expect(resolveActiveDestination('/admin/settings')).toBe('admin');
    expect(resolveActiveDestination('/admin/settings/users')).toBe('admin');
    expect(resolveActiveDestination('/administrator')).toBeNull();
  });

  it('keeps the per-user settings pages on Settings', () => {
    expect(resolveActiveDestination('/settings/profile')).toBe('settings');
  });

  it('prefers the longest owning prefix', () => {
    const navigation = {
      ...NAVIGATION,
      destinationRoutes: { ...NAVIGATION.destinationRoutes, settings: ['/admin'], admin: ['/admin/settings'] },
    };
    expect(resolveActiveDestination('/admin/settings/x', navigation)).toBe('admin');
    expect(resolveActiveDestination('/admin/other', navigation)).toBe('settings');
  });
});

describe('isDestinationVisible', () => {
  const byKey = (key: string) => NAVIGATION.destinations.find((d) => d.key === key)!;

  it('gates on permission and on admin', () => {
    const none = () => false;
    expect(isDestinationVisible(byKey('home'), none, false)).toBe(true);
    expect(isDestinationVisible(byKey('agent'), none, false)).toBe(false);
    expect(isDestinationVisible(byKey('agent'), (p) => p === 'data_agent:read', false)).toBe(true);
    expect(isDestinationVisible(byKey('admin'), none, false)).toBe(false);
    expect(isDestinationVisible(byKey('admin'), none, true)).toBe(true);
  });

  it('declares one pinned Administration destination at the admin hub', () => {
    expect(NAVIGATION.destinations.filter((d) => d.pinned)).toEqual([
      expect.objectContaining({ key: 'admin', label: 'Administration', compactLabel: 'Admin', path: '/admin/settings', adminOnly: true }),
    ]);
    expect(NAVIGATION.destinationRoutes.admin).toEqual(['/admin']);
  });
});

describe('resolveDrillDown', () => {
  const surfaces = NAVIGATION.settingsSurfaces ?? [];

  it('titles a card page and goes up to its hub', () => {
    expect(resolveDrillDown(surfaces, '/settings/profile')).toEqual({ title: 'Profile', upPath: '/settings' });
    expect(resolveDrillDown(surfaces, '/admin/settings/users')).toEqual({ title: 'Users', upPath: '/admin/settings' });
    expect(resolveDrillDown(surfaces, '/admin/settings/advanced')).toEqual({ title: 'Advanced (JSON)', upPath: '/admin/settings' });
  });

  it('titles a hub and goes up to home', () => {
    expect(resolveDrillDown(surfaces, '/settings')).toEqual({ title: 'Settings', upPath: '/' });
    expect(resolveDrillDown(surfaces, '/admin/settings', '/')).toEqual({ title: 'Administration', upPath: '/' });
  });

  it('is null off the settings surfaces', () => {
    expect(resolveDrillDown(surfaces, '/')).toBeNull();
    expect(resolveDrillDown(surfaces, '/agent')).toBeNull();
    expect(resolveDrillDown(surfaces, '/settings-extra')).toBeNull();
    expect(resolveDrillDown(surfaces, '/admin')).toBeNull();
  });
});
