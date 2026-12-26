import { describe, expect, it, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { Command } from 'commander';

/**
 * `--utc` and `--json` on the program as `app` runs it (src/index.ts), with the
 * real API client over a fake `fetch` (TZ.11, #1161).
 */

jest.unstable_mockModule('../src/lib/auth-store.js', () => ({
  loadTokens: () => ({ accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3_600_000 }),
  isTokenExpired: () => false,
  saveTokens: () => undefined,
  clearTokens: () => undefined,
  getUserFromToken: () => null,
}));

const USER = {
  id: 'u1',
  email: 'ana@example.com',
  displayName: 'Ana Lopez',
  roles: ['viewer'],
  isActive: true,
  createdAt: '2026-12-26T15:14:00.000Z',
};
const OVERVIEW = { enabled: true, latest: null, live: null, previousFailure: null, nextRunAt: '2026-12-27T06:00:00.000Z' };

describe('times in the real program', () => {
  let program: Command;
  let paths: string[];
  let logs: string[];

  beforeAll(async () => {
    const parse = jest.spyOn(Command.prototype, 'parse').mockImplementation(function (this: Command) {
      program = this;
      return this;
    });
    const argv = process.argv;
    // A command, so that the program parses instead of opening the menu
    process.argv = ['node', 'app', 'users'];
    try {
      await import('../src/index.js');
    } finally {
      process.argv = argv;
      parse.mockRestore();
    }
    (await import('../src/utils/brand.js')).setColorEnabled(false);
  });

  /** Commander keeps the values of an earlier parse. */
  const forget = (command: Command): void => {
    command.setOptionValue('utc', undefined);
    command.setOptionValue('json', undefined);
    command.commands.forEach(forget);
  };

  beforeEach(async () => {
    forget(program);
    (await import('../src/utils/time.js')).resetCliTime();
    paths = [];
    logs = [];
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname.replace(/^\/api/, '');
      paths.push(path);
      const data = path === '/auth/me' ? { timeZone: 'America/Mexico_City' } : path.endsWith('/doctor') ? OVERVIEW : USER;
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const run = (...args: string[]) => program.parseAsync(args, { from: 'user' });
  const out = () => logs.join('\n');

  it('shows the time in the zone of the profile', async () => {
    await run('users', 'get', 'u1');
    expect(out()).toContain('2026-12-26 09:14 America/Mexico_City');
    expect(paths).toEqual(['/users/u1', '/auth/me']);
  });

  it.each([
    ['before the command', ['--utc', 'users', 'get', 'u1']],
    ['after the command', ['users', 'get', 'u1', '--utc']],
    ['between the command and its subcommand', ['users', '--utc', 'get', 'u1']],
  ])('takes --utc %s and reads no profile', async (_name, args) => {
    await run(...args);
    expect(out()).toContain('2026-12-26 15:14 UTC');
    expect(paths).toEqual(['/users/u1']);
  });

  it.each([
    ['users get', ['users', 'get', 'u1'], USER],
    ['doctor status', ['doctor', 'status', '--ontology', 'o1'], OVERVIEW],
  ])('leaves %s --json as the API wrote it, with no /auth/me call', async (_name, args, data) => {
    await run(...args, '--json');
    expect(logs).toEqual([JSON.stringify(data, null, 2)]);
    expect(paths).not.toContain('/auth/me');
  });
});
