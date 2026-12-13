import { describe, it, expect } from 'vitest';
import { buildInfo, commitUrl, makeBuildInfo } from '../../config/buildInfo';

const SHA = 'ABCDEF1234567890abcdef1234567890abcdef12';

describe('buildInfo', () => {
  it('is defined under test (vitest shares the build constants), with a valid sha or null', () => {
    expect(buildInfo).toHaveProperty('commit');
    if (buildInfo.commit !== null) {
      expect(buildInfo.commit).toMatch(/^[0-9a-f]{7,40}$/);
      expect(buildInfo.commitShort).toBe(buildInfo.commit.slice(0, 7));
    }
  });

  it('keeps a 7–40 hex sha, lower-cased, with its short form', () => {
    expect(makeBuildInfo(SHA, 'main', '2026-12-12T10:00:00.000Z')).toEqual({
      commit: SHA.toLowerCase(),
      commitShort: 'abcdef1',
      ref: 'main',
      builtAt: '2026-12-12T10:00:00.000Z',
    });
    expect(makeBuildInfo('abc1234', null, null).commit).toBe('abc1234');
  });

  it('drops a malformed or missing sha and empty values', () => {
    for (const bad of [null, undefined, '', 'abc12', 'not-a-sha', 'g'.repeat(40), 'a'.repeat(41), 42]) {
      expect(makeBuildInfo(bad, '', '  ')).toEqual({ commit: null, commitShort: null, ref: null, builtAt: null });
    }
  });

  it('links a commit to the repository', () => {
    expect(commitUrl('abc1234')).toBe('https://github.com/marinoscar/Knecta/commit/abc1234');
    expect(commitUrl(null)).toBeNull();
    expect(commitUrl('nope')).toBeNull();
  });
});
