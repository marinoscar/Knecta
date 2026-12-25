import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { ADMIN_DIAGNOSTICS_VIEW_RATE_LIMIT, AdminDiagnosticsController } from './admin-diagnostics.controller';
import { ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT, DiagnosticsExportLimiter } from './export-limiter';

/**
 * DIAG.4 (#518): download headers, the two rate limits and the route order.
 * The service is mocked; access and content are its concern.
 */
describe('AdminDiagnosticsController', () => {
  const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
  const MESSAGE = '22222222-2222-4222-8222-222222222222';

  let service: { list: jest.Mock; export: jest.Mock; exportMessage: jest.Mock };
  let controller: AdminDiagnosticsController;

  const reply = () => {
    const headers: Record<string, string> = {};
    const res: any = {
      headers,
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

  const exportCall = (userId: string, res = reply()) =>
    controller.export(ONTOLOGY, { format: 'jsonl', level: 'shareable' } as any, userId, res).then(() => res);
  const viewCall = (userId: string, res = reply()) =>
    controller.messageDiagnostics(ONTOLOGY, MESSAGE, { format: 'json', level: 'full' } as any, userId, res).then(() => res);

  beforeEach(() => {
    service = {
      list: jest.fn().mockResolvedValue({ items: [] }),
      export: jest.fn(async () => ({
        filename: `diagnostics-ontology-${ONTOLOGY}-shareable.jsonl`,
        contentType: 'application/x-ndjson; charset=utf-8',
        count: 500,
        total: 612,
        truncated: true,
        chunks: (async function* () {
          yield '{"a":1}\n';
          yield '{"a":2}\n';
        })(),
      })),
      exportMessage: jest.fn().mockResolvedValue({
        filename: `diagnostics-${MESSAGE}-full.json`,
        contentType: 'application/json; charset=utf-8',
        body: '{}',
      }),
    };
    controller = new AdminDiagnosticsController(service as any, new DiagnosticsExportLimiter());
  });

  afterEach(() => jest.useRealTimers());

  it('lists through the service', async () => {
    const query = { page: 1, pageSize: 50 } as any;
    await expect(controller.list(ONTOLOGY, query)).resolves.toEqual({ items: [] });
    expect(service.list).toHaveBeenCalledWith(ONTOLOGY, query);
  });

  it('sends an export as an uncached attachment with the truncation headers, streamed', async () => {
    const res = await exportCall('u1');
    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="diagnostics-ontology-${ONTOLOGY}-shareable.jsonl"`,
      'Cache-Control': 'no-store',
      'X-Diagnostics-Truncated': 'true',
      'X-Diagnostics-Count': '500',
      'X-Diagnostics-Total': '612',
    });
    const chunks: Buffer[] = [];
    for await (const chunk of res.body) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toBe('{"a":1}\n{"a":2}\n');
  });

  it('sends one answer as an attachment without the export headers', async () => {
    const res = await viewCall('u1');
    expect(service.exportMessage).toHaveBeenCalledWith(ONTOLOGY, MESSAGE, 'u1', 'json', 'full');
    expect(res.headers).toEqual({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="diagnostics-${MESSAGE}-full.json"`,
      'Cache-Control': 'no-store',
    });
  });

  it('declares export before :messageId, so that "export" is not read as a message id', () => {
    const methods = Object.getOwnPropertyNames(AdminDiagnosticsController.prototype);
    expect(methods.indexOf('export')).toBeLessThan(methods.indexOf('messageDiagnostics'));
    expect(Reflect.getMetadata('path', AdminDiagnosticsController.prototype.export)).toBe('export');
    expect(Reflect.getMetadata('path', AdminDiagnosticsController.prototype.messageDiagnostics)).toBe(':messageId');
  });

  describe.each([
    ['export', ADMIN_DIAGNOSTICS_EXPORT_RATE_LIMIT, 10, exportCall],
    ['single answer', ADMIN_DIAGNOSTICS_VIEW_RATE_LIMIT, 20, viewCall],
  ])('rate limit of the %s route', (_name, limit, expected, call) => {
    it(`allows ${expected} a minute per user, then 429 with Retry-After, then again after the window`, async () => {
      jest.useFakeTimers({ now: 1_000_000 });
      // The limiter takes Date.now when it is built: build it under the fake clock
      controller = new AdminDiagnosticsController(service as any, new DiagnosticsExportLimiter());
      expect(limit).toBe(expected);
      for (let i = 0; i < expected; i++) await call('u1');

      jest.advanceTimersByTime(15_000);
      const res = reply();
      const error = await call('u1', res).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(res.headers['Retry-After']).toBe('45');
      expect(res.send).not.toHaveBeenCalled();
      expect(service.export.mock.calls.length + service.exportMessage.mock.calls.length).toBe(expected);

      await expect(call('u2')).resolves.toMatchObject({ statusCode: 200 });
      jest.advanceTimersByTime(45_000);
      await expect(call('u1')).resolves.toMatchObject({ statusCode: 200 });
    });
  });

  it('counts exports and single answers separately', async () => {
    for (let i = 0; i < 10; i++) await exportCall('u1');
    await expect(exportCall('u1')).rejects.toBeInstanceOf(HttpException);
    await expect(viewCall('u1')).resolves.toMatchObject({ statusCode: 200 });
  });
});
