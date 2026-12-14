import { ForbiddenException } from '@nestjs/common';
import { OAuthController } from './oauth.controller';

describe('OAuthController consent decision', () => {
  const ID = '33333333-3333-3333-3333-333333333333';
  let oauthService: { decide: jest.Mock };
  let controller: OAuthController;

  beforeEach(() => {
    oauthService = {
      decide: jest.fn(async () => ({ redirectUri: 'https://client.example/cb', params: { code: 'c', state: 's' } })),
    };
    controller = new OAuthController(oauthService as any, {} as any);
  });

  it('refuses a request authenticated with a personal access token (403) and decides nothing', async () => {
    const req: any = { user: { id: 'user-1' }, authCredential: { kind: 'pat', tokenId: 'tok-1' } };

    await expect(controller.decide(ID, { approve: true, scopes: ['ontologies:read'] } as any, req)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(oauthService.decide).not.toHaveBeenCalled();
  });

  it('a web session (no authCredential) can decide', async () => {
    const req: any = { user: { id: 'user-1' } };

    const result = await controller.decide(ID, { approve: true, scopes: ['ontologies:read'] } as any, req);

    expect(oauthService.decide).toHaveBeenCalledWith(ID, 'user-1', true, ['ontologies:read']);
    expect(result.redirectTo).toContain('https://client.example/cb');
  });
});
