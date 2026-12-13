import { AboutService, parseBuildTime, parseCommit, parseRef, REPOSITORY_URL } from './about.service';

const SHA = '3f2c9a1e8b7d6c5f4a3b2c1d0e9f8a7b6c5d4e3f';

describe('AboutService', () => {
  const ORIGINAL_ENV = process.env;
  let prisma: { $queryRaw: jest.Mock };
  let service: AboutService;

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.KNECTA_GIT_SHA;
    delete process.env.KNECTA_GIT_REF;
    delete process.env.KNECTA_BUILD_TIME;
    prisma = { $queryRaw: jest.fn() };
    service = new AboutService(prisma as any);
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('parseCommit', () => {
    it.each([
      [SHA, SHA],
      ['ABCDEF1', 'abcdef1'],
      [`  ${SHA}  `, SHA],
    ])('accepts %p', (input, expected) => {
      expect(parseCommit(input)).toBe(expected);
    });

    it.each([undefined, '', 'abc12', 'g'.repeat(40), 'a'.repeat(41), 'abcdef1; rm -rf /', 'postgresql://user:pw@host'])(
      'rejects %p',
      (input) => {
        expect(parseCommit(input as any)).toBeNull();
      },
    );
  });

  describe('parseRef', () => {
    it('accepts branch names', () => {
      expect(parseRef('main')).toBe('main');
      expect(parseRef('feat/about-page')).toBe('feat/about-page');
    });

    it('rejects unsafe values', () => {
      expect(parseRef(undefined)).toBeNull();
      expect(parseRef('')).toBeNull();
      expect(parseRef('has space')).toBeNull();
      expect(parseRef('../etc')).toBeNull();
      expect(parseRef('<script>')).toBeNull();
    });
  });

  describe('parseBuildTime', () => {
    it('normalises an ISO time', () => {
      expect(parseBuildTime('2026-12-13T10:00:00Z')).toBe('2026-12-13T10:00:00.000Z');
    });

    it('returns null for invalid input', () => {
      expect(parseBuildTime(undefined)).toBeNull();
      expect(parseBuildTime('not a date')).toBeNull();
    });
  });

  describe('getAbout', () => {
    it('reports build info and the latest migration', async () => {
      process.env.KNECTA_GIT_SHA = SHA;
      process.env.KNECTA_GIT_REF = 'main';
      process.env.KNECTA_BUILD_TIME = '2026-12-13T10:00:00Z';
      prisma.$queryRaw.mockResolvedValue([
        { migration_name: '20261201000000_add_things', total: BigInt(42) },
      ]);

      const about = await service.getAbout();

      expect(about.api).toMatchObject({
        commit: SHA,
        commitShort: SHA.slice(0, 7),
        ref: 'main',
        builtAt: '2026-12-13T10:00:00.000Z',
        nodeVersion: process.version,
      });
      expect(new Date(about.api.startedAt).toISOString()).toBe(about.api.startedAt);
      expect(about.api.uptimeSeconds).toBeGreaterThanOrEqual(0);
      expect(about.database).toEqual({
        status: 'up',
        latestMigration: '20261201000000_add_things',
        appliedMigrations: 42,
      });
      expect(about.repository).toEqual({
        url: REPOSITORY_URL,
        commitUrl: `${REPOSITORY_URL}/commit/${SHA}`,
      });
    });

    it('returns nulls when no build info is set', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      const about = await service.getAbout();

      expect(about.api.commit).toBeNull();
      expect(about.api.commitShort).toBeNull();
      expect(about.api.ref).toBeNull();
      expect(about.api.builtAt).toBeNull();
      expect(about.repository.commitUrl).toBeNull();
      expect(about.database).toEqual({ status: 'up', latestMigration: null, appliedMigrations: 0 });
    });

    it('never echoes an invalid commit value', async () => {
      process.env.KNECTA_GIT_SHA = 'DATABASE_URL=postgresql://secret@db';
      prisma.$queryRaw.mockResolvedValue([]);

      const about = await service.getAbout();

      expect(about.api.commit).toBeNull();
      expect(JSON.stringify(about)).not.toContain('secret');
    });

    it('reports the database as down without throwing on errors', async () => {
      prisma.$queryRaw.mockRejectedValue(new Error('connect ECONNREFUSED db.internal:5432'));

      const about = await service.getAbout();

      expect(about.database).toEqual({ status: 'down', latestMigration: null, appliedMigrations: null });
      expect(JSON.stringify(about)).not.toContain('db.internal');
    });

    it('maps unknown NODE_ENV values to "unknown"', async () => {
      process.env.NODE_ENV = 'something weird';
      prisma.$queryRaw.mockResolvedValue([]);
      expect((await service.getAbout()).api.environment).toBe('unknown');
    });
  });
});
