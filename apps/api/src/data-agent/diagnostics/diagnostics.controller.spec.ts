import { HttpException, NotFoundException } from '@nestjs/common';
import { DIAGNOSTICS_RATE_LIMIT, DiagnosticsController } from './diagnostics.controller';

/**
 * DIAG.3 (#517): headers of the download and the rate limit shared by the two
 * routes. The export service is mocked; access is its concern.
 */
describe('DiagnosticsController', () => {
  const CHAT = '11111111-1111-4111-8111-111111111111';
  const MESSAGE = '22222222-2222-4222-8222-222222222222';

  let exportService: { assertEnabled: jest.Mock; exportMessage: jest.Mock; exportChat: jest.Mock };
  let controller: DiagnosticsController;

  const reply = () => {
    const headers: Record<string, string> = {};
    const res: any = {
      headers,
      statusCode: undefined as number | undefined,
      body: undefined as unknown,
      status: jest.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      header: jest.fn((name: string, value: string) => {
        headers[name] = value;
        return res;
      }),
      send: jest.fn((body: unknown) => {
        res.body = body;
        return res;
      }),
    };
    return res;
  };

  const message = (userId: string, res = reply()) =>
    controller.messageDiagnostics(CHAT, MESSAGE, { format: 'json', level: 'shareable' } as any, { id: userId, roles: ['viewer'] } as any, res).then(() => res);
  const chat = (userId: string, res = reply()) =>
    controller.chatDiagnostics(CHAT, { format: 'jsonl', level: 'full' } as any, { id: userId, roles: ['viewer'] } as any, res).then(() => res);

  beforeEach(() => {
    exportService = {
      assertEnabled: jest.fn().mockResolvedValue(undefined),
      exportMessage: jest.fn().mockResolvedValue({
        filename: `diagnostics-${MESSAGE}-shareable.json`,
        contentType: 'application/json; charset=utf-8',
        body: '{}',
      }),
      exportChat: jest.fn().mockResolvedValue({
        filename: `diagnostics-chat-${CHAT}-full.jsonl`,
        contentType: 'application/x-ndjson; charset=utf-8',
        body: '{"a":1}\n',
      }),
    };
    controller = new DiagnosticsController(exportService as any);
  });

  afterEach(() => jest.useRealTimers());

  it('sends a message download as an uncached attachment', async () => {
    const res = await message('u1');

    expect(exportService.exportMessage).toHaveBeenCalledWith(CHAT, MESSAGE, { id: 'u1', roles: ['viewer'] }, 'json', 'shareable');
    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="diagnostics-${MESSAGE}-shareable.json"`,
      'Cache-Control': 'no-store',
    });
    expect(res.body).toBe('{}');
  });

  it('sends a chat download with its own content type and file name', async () => {
    const res = await chat('u1');

    expect(exportService.exportChat).toHaveBeenCalledWith(CHAT, { id: 'u1', roles: ['viewer'] }, 'jsonl', 'full');
    expect(res.headers['Content-Type']).toBe('application/x-ndjson; charset=utf-8');
    expect(res.headers['Content-Disposition']).toBe(`attachment; filename="diagnostics-chat-${CHAT}-full.jsonl"`);
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(res.body).toBe('{"a":1}\n');
  });

  describe('rate limit', () => {
    async function expect429(call: (res: any) => Promise<unknown>) {
      const res = reply();
      const error = await call(res).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(res.send).not.toHaveBeenCalled();
      return res;
    }

    it('refuses the 21st download of a minute, counted across both routes, with Retry-After', async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      // The limiter takes Date.now when it is built: build it under the fake clock
      controller = new DiagnosticsController(exportService as any);
      expect(DIAGNOSTICS_RATE_LIMIT).toBe(20);
      for (let i = 0; i < 20; i++) await (i % 2 ? chat('u1') : message('u1'));

      const calls = () => exportService.exportMessage.mock.calls.length + exportService.exportChat.mock.calls.length;
      expect(calls()).toBe(20);

      jest.advanceTimersByTime(15_000);
      for (const call of [(res: any) => message('u1', res), (res: any) => chat('u1', res)]) {
        const res = await expect429(call);
        expect(res.headers['Retry-After']).toBe('45');
      }
      expect(calls()).toBe(20);
    });

    it('counts each user on their own', async () => {
      for (let i = 0; i < 20; i++) await message('u1');
      await expect429((res) => message('u1', res));
      await expect(message('u2')).resolves.toMatchObject({ statusCode: 200 });
    });

    it('allows downloads again after the window', async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      // The limiter takes Date.now when it is built: build it under the fake clock
      controller = new DiagnosticsController(exportService as any);
      for (let i = 0; i < 20; i++) await message('u1');
      await expect429((res) => message('u1', res));
      jest.advanceTimersByTime(60_000);
      await expect(message('u1')).resolves.toMatchObject({ statusCode: 200 });
    });

    it('does not count requests refused because diagnostics are off', async () => {
      exportService.assertEnabled.mockRejectedValue(new NotFoundException());
      for (let i = 0; i < 25; i++) await expect(message('u1')).rejects.toBeInstanceOf(NotFoundException);
      exportService.assertEnabled.mockResolvedValue(undefined);
      await expect(message('u1')).resolves.toMatchObject({ statusCode: 200 });
    });
  });
});
