import { describe, it, expect } from 'vitest';
import { NAVIGATION, isDestinationVisible, owns, resolveActiveDestination } from '../../../components/shell/navigation';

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

  it('separates the two admin destinations', () => {
    expect(resolveActiveDestination('/admin/users')).toBe('users');
    expect(resolveActiveDestination('/admin/settings')).toBe('system');
    expect(resolveActiveDestination('/admin')).toBeNull();
  });

  it('prefers the longest owning prefix', () => {
    const navigation = {
      ...NAVIGATION,
      destinationRoutes: { ...NAVIGATION.destinationRoutes, settings: ['/admin'], system: ['/admin/settings'] },
    };
    expect(resolveActiveDestination('/admin/settings/x', navigation)).toBe('system');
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
    expect(isDestinationVisible(byKey('users'), none, false)).toBe(false);
    expect(isDestinationVisible(byKey('users'), none, true)).toBe(true);
  });
});
