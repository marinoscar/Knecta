import { OAuthGrantsService } from './oauth-grants.service';
import { OAUTH_GRANT_REVOKED_EVENT } from './oauth-events';

describe('OAuthGrantsService', () => {
  let prisma: any;
  let audit: any;
  let events: any;
  let service: OAuthGrantsService;

  beforeEach(() => {
    prisma = {
      oAuthGrant: {
        findUnique: jest.fn(),
        upsert: jest.fn(async ({ create }: any) => ({ id: 'g-1', revokedAt: null, ...create })),
        update: jest.fn(async ({ data }: any) => ({ id: 'g-1', userId: 'u', oauthClientId: 'c', ...data })),
      },
      oAuthRefreshToken: { updateMany: jest.fn(async () => ({ count: 2 })) },
    };
    audit = { record: jest.fn() };
    events = { emitAsync: jest.fn(async () => []) };
    service = new OAuthGrantsService(prisma, audit, events);
  });

  describe('approve', () => {
    it('creates a grant with the approved scopes only', async () => {
      prisma.oAuthGrant.findUnique.mockResolvedValue(null);
      const { change, grant } = await service.approve('u', 'c', ['data_agent:read', 'ontologies:read'], 'kn_c');
      expect(change).toBe('created');
      expect(grant.scopes).toEqual(['ontologies:read', 'data_agent:read']);
      expect(audit.record).toHaveBeenCalledWith('oauth.grant_created', 'u', 'oauth_grant', 'g-1', expect.any(Object));
    });

    it('a revoked grant starts again from the approved scopes', async () => {
      prisma.oAuthGrant.findUnique.mockResolvedValue({ id: 'g-1', scopes: ['data_agent:write'], revokedAt: new Date() });
      await service.approve('u', 'c', ['ontologies:read'], 'kn_c');
      expect(prisma.oAuthGrant.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.objectContaining({ scopes: ['ontologies:read'], revokedAt: null }) }),
      );
    });

    it('step-up keeps the union and audits it', async () => {
      prisma.oAuthGrant.findUnique.mockResolvedValue({ id: 'g-1', scopes: ['ontologies:read'], revokedAt: null });
      const { change } = await service.approve('u', 'c', ['data_agent:write'], 'kn_c');
      expect(change).toBe('step_up');
      expect(prisma.oAuthGrant.update).toHaveBeenCalledWith({
        where: { id: 'g-1' },
        data: { scopes: ['ontologies:read', 'data_agent:write'] },
      });
      expect(audit.record).toHaveBeenCalledWith('oauth.grant_step_up', 'u', 'oauth_grant', 'g-1', expect.any(Object));
    });

    it('same or fewer scopes change nothing', async () => {
      prisma.oAuthGrant.findUnique.mockResolvedValue({ id: 'g-1', scopes: ['ontologies:read', 'data_agent:read'], revokedAt: null });
      const { change } = await service.approve('u', 'c', ['ontologies:read'], 'kn_c');
      expect(change).toBe('unchanged');
      expect(prisma.oAuthGrant.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });
  });

  describe('revoke', () => {
    it('marks the grant revoked, revokes refresh tokens and emits the event', async () => {
      await service.revoke({ id: 'g-1', userId: 'u', oauthClientId: 'c', revokedAt: null }, 'user_revoked');
      expect(prisma.oAuthGrant.update).toHaveBeenCalledWith({ where: { id: 'g-1' }, data: { revokedAt: expect.any(Date) } });
      expect(prisma.oAuthRefreshToken.updateMany).toHaveBeenCalledWith({
        where: { grantId: 'g-1', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(events.emitAsync).toHaveBeenCalledWith(OAUTH_GRANT_REVOKED_EVENT, {
        grantId: 'g-1',
        userId: 'u',
        oauthClientId: 'c',
        reason: 'user_revoked',
      });
    });

    it('a failing listener does not fail the revocation', async () => {
      events.emitAsync.mockRejectedValue(new Error('boom'));
      await expect(
        service.revoke({ id: 'g-1', userId: 'u', oauthClientId: 'c', revokedAt: null }, 'user_revoked'),
      ).resolves.toBeUndefined();
    });

    it('an already revoked grant emits nothing', async () => {
      await service.revoke({ id: 'g-1', userId: 'u', oauthClientId: 'c', revokedAt: new Date() }, 'user_revoked');
      expect(events.emitAsync).not.toHaveBeenCalled();
      expect(prisma.oAuthRefreshToken.updateMany).toHaveBeenCalled();
    });
  });

  it('revokeOwn refuses another user\'s grant', async () => {
    prisma.oAuthGrant.findUnique.mockResolvedValue({ id: 'g-1', userId: 'other', revokedAt: null, client: {} });
    await expect(service.revokeOwn('u', 'g-1')).rejects.toThrow('not found');
  });
});
