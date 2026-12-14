import { PatController } from './pat.controller';
import { PatService } from './pat.service';

describe('PatController', () => {
  const USER_ID = 'user-1';
  let service: jest.Mocked<Pick<PatService, 'createToken' | 'listTokens' | 'revokeToken' | 'deleteToken'>>;
  let controller: PatController;

  beforeEach(() => {
    service = {
      createToken: jest.fn(),
      listTokens: jest.fn(),
      revokeToken: jest.fn(),
      deleteToken: jest.fn(),
    };
    controller = new PatController(service as unknown as PatService);
  });

  it('create passes the caller id and body, returns the created token', async () => {
    const created = {
      token: `pat_${'a'.repeat(64)}`,
      id: 't-1',
      name: 'CI',
      tokenPrefix: 'pat_aaaa',
      expiresAt: '2026-01-02T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    service.createToken.mockResolvedValue(created);
    const dto = { name: 'CI', durationValue: 1, durationUnit: 'days' as const };

    await expect(controller.create(USER_ID, dto)).resolves.toBe(created);
    expect(service.createToken).toHaveBeenCalledWith(USER_ID, dto);
  });

  it("list returns the caller's tokens", async () => {
    service.listTokens.mockResolvedValue([]);
    await expect(controller.list(USER_ID)).resolves.toEqual([]);
    expect(service.listTokens).toHaveBeenCalledWith(USER_ID);
  });

  it('revoke delegates with the caller id and returns nothing (204)', async () => {
    service.revokeToken.mockResolvedValue(undefined);
    await expect(controller.revoke(USER_ID, 't-1')).resolves.toBeUndefined();
    expect(service.revokeToken).toHaveBeenCalledWith(USER_ID, 't-1');
  });

  it('remove delegates with the caller id and returns nothing (204)', async () => {
    service.deleteToken.mockResolvedValue(undefined);
    await expect(controller.remove(USER_ID, 't-1')).resolves.toBeUndefined();
    expect(service.deleteToken).toHaveBeenCalledWith(USER_ID, 't-1');
  });

  it('is mounted at /pat and every route requires authentication', () => {
    expect(Reflect.getMetadata('path', PatController)).toBe('pat');
    const guards = Reflect.getMetadata('__guards__', PatController) ?? [];
    expect(guards.map((g: { name: string }) => g.name)).toContain('JwtAuthGuard');
  });
});
