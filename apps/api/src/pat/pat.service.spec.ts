import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PatService, hashPat } from './pat.service';
import { PrismaService } from '../prisma/prisma.service';
import { createMockPrismaService, MockPrismaService } from '../../test/mocks/prisma.mock';

const USER_ID = '11111111-1111-1111-1111-111111111111';
const TOKEN_ID = '22222222-2222-2222-2222-222222222222';
const HOUR = 60 * 60 * 1000;

function patRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TOKEN_ID,
    userId: USER_ID,
    name: 'CI',
    tokenHash: 'h'.repeat(64),
    tokenPrefix: 'pat_abcd',
    durationValue: 30,
    durationUnit: 'days',
    expiresAt: new Date(Date.now() + 24 * HOUR),
    lastUsedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    revokedAt: null,
    ...overrides,
  };
}

function owner(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    email: 'u@example.com',
    isActive: true,
    userRoles: [{ role: { name: 'Viewer', rolePermissions: [{ permission: { name: 'user_settings:read' } }] } }],
    ...overrides,
  };
}

describe('PatService', () => {
  let service: PatService;
  let prisma: MockPrismaService;

  beforeEach(async () => {
    prisma = createMockPrismaService();
    const module: TestingModule = await Test.createTestingModule({
      providers: [PatService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = module.get(PatService);
  });

  describe('createToken', () => {
    beforeEach(() => {
      prisma.personalAccessToken.create.mockImplementation((async ({ data }: any) => ({
        ...patRow(),
        ...data,
        id: TOKEN_ID,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      })) as any);
      prisma.auditEvent.create.mockResolvedValue({} as any);
    });

    it('returns a pat_ + 64 hex token once and stores only its SHA-256 hash', async () => {
      const result = await service.createToken(USER_ID, { name: 'CI', durationValue: 30, durationUnit: 'days' });

      expect(result.token).toMatch(/^pat_[0-9a-f]{64}$/);
      expect(result.tokenPrefix).toBe(result.token.slice(0, 8));
      expect(result.id).toBe(TOKEN_ID);

      const data = (prisma.personalAccessToken.create.mock.calls[0][0] as any).data;
      expect(data.tokenHash).toBe(createHash('sha256').update(result.token).digest('hex'));
      expect(JSON.stringify(data)).not.toContain(result.token);
      expect(data.userId).toBe(USER_ID);
    });

    it('computes expiresAt from the duration', async () => {
      const before = Date.now();
      const result = await service.createToken(USER_ID, { name: 'CI', durationValue: 15, durationUnit: 'minutes' });
      const expires = new Date(result.expiresAt).getTime();
      expect(expires).toBeGreaterThanOrEqual(before + 15 * 60_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
    });

    it('audits pat:created with the name only, never the token or hash', async () => {
      const result = await service.createToken(USER_ID, { name: 'CI', durationValue: 1, durationUnit: 'days' });
      const audit = (prisma.auditEvent.create.mock.calls[0][0] as any).data;
      expect(audit).toMatchObject({
        actorUserId: USER_ID,
        action: 'pat:created',
        targetType: 'personal_access_token',
        targetId: TOKEN_ID,
        meta: { name: 'CI' },
      });
      const serialized = JSON.stringify(audit);
      expect(serialized).not.toContain(result.token);
      expect(serialized).not.toContain(hashPat(result.token));
    });
  });

  describe('listTokens', () => {
    it("lists the caller's tokens newest first without the hash", async () => {
      prisma.personalAccessToken.findMany.mockResolvedValue([] as any);
      await service.listTokens(USER_ID);
      const args = prisma.personalAccessToken.findMany.mock.calls[0][0] as any;
      expect(args.where).toEqual({ userId: USER_ID });
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
      expect(args.select.tokenHash).toBeUndefined();
      expect(args.select.id).toBe(true);
    });
  });

  describe('revokeToken', () => {
    it('revokes an owned active token and audits pat:revoked', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(patRow() as any);
      prisma.personalAccessToken.update.mockResolvedValue({} as any);
      prisma.auditEvent.create.mockResolvedValue({} as any);

      await service.revokeToken(USER_ID, TOKEN_ID);

      expect(prisma.personalAccessToken.findFirst).toHaveBeenCalledWith({ where: { id: TOKEN_ID, userId: USER_ID } });
      const update = prisma.personalAccessToken.update.mock.calls[0][0] as any;
      expect(update.where).toEqual({ id: TOKEN_ID });
      expect(update.data.revokedAt).toBeInstanceOf(Date);
      expect((prisma.auditEvent.create.mock.calls[0][0] as any).data).toMatchObject({
        action: 'pat:revoked',
        targetId: TOKEN_ID,
        meta: { name: 'CI' },
      });
    });

    it('404 when the token is unknown or not owned (scoped lookup finds nothing)', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(null);
      await expect(service.revokeToken(USER_ID, TOKEN_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.personalAccessToken.update).not.toHaveBeenCalled();
    });

    it('404 when already revoked', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(patRow({ revokedAt: new Date() }) as any);
      await expect(service.revokeToken(USER_ID, TOKEN_ID)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.personalAccessToken.update).not.toHaveBeenCalled();
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('deleteToken', () => {
    beforeEach(() => {
      prisma.$transaction.mockResolvedValue([] as any);
    });

    it('409 for an active token', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(patRow() as any);
      await expect(service.deleteToken(USER_ID, TOKEN_ID)).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('404 when unknown or not owned', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(null);
      await expect(service.deleteToken(USER_ID, TOKEN_ID)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('deletes a revoked token and audits pat:deleted with reason revoked', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(patRow({ revokedAt: new Date() }) as any);
      await service.deleteToken(USER_ID, TOKEN_ID);
      expect(prisma.personalAccessToken.delete).toHaveBeenCalledWith({ where: { id: TOKEN_ID } });
      expect((prisma.auditEvent.create.mock.calls[0][0] as any).data).toMatchObject({
        action: 'pat:deleted',
        meta: { name: 'CI', reason: 'revoked' },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('deletes an expired token with reason expired', async () => {
      prisma.personalAccessToken.findFirst.mockResolvedValue(patRow({ expiresAt: new Date(Date.now() - HOUR) }) as any);
      await service.deleteToken(USER_ID, TOKEN_ID);
      expect((prisma.auditEvent.create.mock.calls[0][0] as any).data.meta).toEqual({ name: 'CI', reason: 'expired' });
    });
  });

  describe('resolveToken', () => {
    const raw = `pat_${'0f'.repeat(32)}`;

    beforeEach(() => {
      prisma.personalAccessToken.update.mockResolvedValue({} as any);
    });

    it('returns the owner with roles and permissions, and the token id', async () => {
      const user = owner();
      prisma.personalAccessToken.findUnique.mockResolvedValue(patRow({ user }) as any);

      const result = await service.resolveToken(raw);

      expect(result).toEqual({ user, tokenId: TOKEN_ID });
      const args = prisma.personalAccessToken.findUnique.mock.calls[0][0] as any;
      expect(args.where).toEqual({ tokenHash: hashPat(raw) });
      expect(args.include.user.include.userRoles.include.role.include.rolePermissions.include.permission).toBe(true);
    });

    it('updates lastUsedAt fire-and-forget; a failed write does not fail resolution', async () => {
      prisma.personalAccessToken.findUnique.mockResolvedValue(patRow({ user: owner() }) as any);
      prisma.personalAccessToken.update.mockRejectedValue(new Error('db down'));

      await expect(service.resolveToken(raw)).resolves.not.toBeNull();
      const update = prisma.personalAccessToken.update.mock.calls[0][0] as any;
      expect(update.where).toEqual({ id: TOKEN_ID });
      expect(update.data.lastUsedAt).toBeInstanceOf(Date);
    });

    it('null for an unknown token', async () => {
      prisma.personalAccessToken.findUnique.mockResolvedValue(null);
      await expect(service.resolveToken(raw)).resolves.toBeNull();
    });

    it('null for a revoked token', async () => {
      prisma.personalAccessToken.findUnique.mockResolvedValue(patRow({ user: owner(), revokedAt: new Date() }) as any);
      await expect(service.resolveToken(raw)).resolves.toBeNull();
      expect(prisma.personalAccessToken.update).not.toHaveBeenCalled();
    });

    it('null for an expired token', async () => {
      prisma.personalAccessToken.findUnique.mockResolvedValue(
        patRow({ user: owner(), expiresAt: new Date(Date.now() - 1000) }) as any,
      );
      await expect(service.resolveToken(raw)).resolves.toBeNull();
    });

    it('null when the owner is inactive', async () => {
      prisma.personalAccessToken.findUnique.mockResolvedValue(patRow({ user: owner({ isActive: false }) }) as any);
      await expect(service.resolveToken(raw)).resolves.toBeNull();
    });

    it('null without a lookup for a string that is not a PAT', async () => {
      await expect(service.resolveToken('eyJhbGciOi.x.y')).resolves.toBeNull();
      expect(prisma.personalAccessToken.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('cleanupExpiredTokens', () => {
    it('deletes expired tokens and tokens revoked more than 30 days ago', async () => {
      prisma.personalAccessToken.deleteMany.mockResolvedValue({ count: 4 } as any);
      const now = Date.now();

      await expect(service.cleanupExpiredTokens()).resolves.toBe(4);

      const where = (prisma.personalAccessToken.deleteMany.mock.calls[0][0] as any).where;
      expect(where.OR[0].expiresAt.lt.getTime()).toBeGreaterThanOrEqual(now - 1000);
      const revokedBefore = where.OR[1].revokedAt.lt.getTime();
      expect(Math.abs(revokedBefore - (now - 30 * 24 * HOUR))).toBeLessThan(5000);
      expect(where.OR[1].revokedAt.not).toBeNull();
    });
  });
});
