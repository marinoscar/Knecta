import {
  OAuthPreconfiguredClientsService,
  parsePreconfiguredClients,
} from './oauth-preconfigured-clients.service';

describe('parsePreconfiguredClients', () => {
  it('accepts public clients and defaults type to public', () => {
    const warn = jest.fn();
    const out = parsePreconfiguredClients(
      JSON.stringify([
        { clientId: 'claude-code', name: 'Claude Code', redirectUris: ['http://localhost/callback'] },
        { clientId: 'copilot', name: 'Copilot', redirectUris: ['https://global.consent.azure-apim.net/redirect/abc'], type: 'public' },
      ]),
      warn,
    );
    expect(out.map((c) => c.clientId)).toEqual(['claude-code', 'copilot']);
    expect(out.every((c) => c.type === 'public')).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses confidential clients with a warning', () => {
    const warn = jest.fn();
    const out = parsePreconfiguredClients(
      JSON.stringify([{ clientId: 'm365', name: 'M365', redirectUris: ['https://teams.microsoft.com/x'], type: 'confidential' }]),
      warn,
    );
    expect(out).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('confidential'));
  });

  it('skips invalid entries, bad return addresses and duplicates; ignores bad JSON', () => {
    const warn = jest.fn();
    const out = parsePreconfiguredClients(
      JSON.stringify([
        { clientId: 'ok-client', name: 'OK', redirectUris: ['https://a.example/cb'] },
        { clientId: 'ok-client', name: 'Again', redirectUris: ['https://a.example/cb'] },
        { clientId: 'http-nope', name: 'X', redirectUris: ['http://a.example/cb'] },
        { clientId: 'https://looks.like/a-document', name: 'X', redirectUris: ['https://a.example/cb'] },
        { name: 'no id', redirectUris: ['https://a.example/cb'] },
      ]),
      warn,
    );
    expect(out.map((c) => c.clientId)).toEqual(['ok-client']);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(parsePreconfiguredClients('{nope', warn)).toEqual([]);
    expect(parsePreconfiguredClients('{"a":1}', warn)).toEqual([]);
    expect(parsePreconfiguredClients(undefined, warn)).toEqual([]);
    expect(parsePreconfiguredClients('', warn)).toEqual([]);
  });
});

describe('OAuthPreconfiguredClientsService.sync', () => {
  const entry = { clientId: 'claude-code', name: 'Claude Code', redirectUris: ['http://localhost/callback'] };

  function make(existing: any = null) {
    const prisma: any = {
      oAuthClient: {
        findUnique: jest.fn().mockResolvedValue(existing),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const config: any = { get: jest.fn().mockReturnValue(JSON.stringify([entry])) };
    return { prisma, service: new OAuthPreconfiguredClientsService(prisma, config) };
  }

  it('upserts each public client with source admin, keeping an admin disable', async () => {
    const { prisma, service } = make();
    await service.onApplicationBootstrap();
    expect(prisma.oAuthClient.upsert).toHaveBeenCalledWith({
      where: { clientId: 'claude-code' },
      create: expect.objectContaining({
        clientId: 'claude-code',
        name: 'Claude Code',
        redirectUris: ['http://localhost/callback'],
        type: 'public',
        source: 'admin',
        secretHash: null,
      }),
      update: { name: 'Claude Code', redirectUris: ['http://localhost/callback'] },
    });
  });

  it('does not take over a client of another source or type', async () => {
    const { prisma, service } = make({ clientId: 'claude-code', source: 'dynamic', type: 'public' });
    expect(await service.sync()).toBe(0);
    expect(prisma.oAuthClient.upsert).not.toHaveBeenCalled();
  });

  it('never throws when the database fails', async () => {
    const { prisma, service } = make();
    prisma.oAuthClient.upsert.mockRejectedValue(new Error('db down'));
    await expect(service.sync()).resolves.toBe(0);
  });
});
