import { AccessGuard } from '../../../access/access.guard';
import { HttpException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PERMISSIONS } from '../../../common/constants/roles.constants';
import { PERMISSIONS_KEY } from '../../../auth/decorators/permissions.decorator';
import { DiagnosticsEnabledGuard } from '../../diagnostics/diagnostics-enabled.guard';
import { AnswerUsageController, USAGE_EXPORT_RATE_LIMIT, USAGE_READ_RATE_LIMIT } from '../answer-usage.controller';
import { UsageEnabledGuard } from '../usage-enabled.guard';

const ROUTES = ['summary', 'patterns', 'elements', 'export'] as const;

function response() {
  const headers: Record<string, string> = {};
  const res: any = { headers, status: () => res, send: jest.fn(() => res), header: (name: string, value: string) => ((headers[name] = value), res) };
  return res;
}

function setup() {
  const file = { filename: 'f.csv', contentType: 'text/csv; charset=utf-8', count: 1, truncated: true, chunks: (async function* () {})() };
  const service = { summary: jest.fn(), patterns: jest.fn(), elements: jest.fn(), export: jest.fn().mockResolvedValue(file) };
  return { service, controller: new AnswerUsageController(service as never) };
}

describe('AnswerUsageController', () => {
  it.each(ROUTES)('%s needs data_agent:diagnostics and both switches', (route) => {
    const handler = AnswerUsageController.prototype[route];
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([PERMISSIONS.DATA_AGENT_DIAGNOSTICS]);
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler);
    // 401 and 403 come first, then the switches, then the access to the ontology
    expect(guards.slice(-3)).toEqual([DiagnosticsEnabledGuard, UsageEnabledGuard, AccessGuard]);
    expect(guards.length).toBeGreaterThan(3);
  });

  it.each(ROUTES)('%s has its own limit per user', async (route) => {
    const { controller } = setup();
    const call = (user: string, res = response()) => (controller[route] as any)('o', {}, user, res);
    const limit = route === 'export' ? USAGE_EXPORT_RATE_LIMIT : USAGE_READ_RATE_LIMIT;
    for (let i = 0; i < limit; i++) await call('ana');
    const res = response();
    const refused = await call('ana', res).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpException);
    expect(refused.getStatus()).toBe(429);
    expect(refused.getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(Number(res.headers['Retry-After'])).toBeGreaterThan(0);
    await call('luis');
    for (const other of ROUTES.filter((r) => r !== route)) await (controller[other] as any)('o', {}, 'ana', response());
  });

  it('sends the export as an attachment', async () => {
    const res = response();
    await setup().controller.export('o', { format: 'csv' }, 'ana', res);
    expect(res.headers).toMatchObject({ 'Content-Disposition': 'attachment; filename="f.csv"', 'Cache-Control': 'no-store', 'X-Usage-Truncated': 'true' });
    expect(res.send).toHaveBeenCalled();
  });

  it('the guard answers 404 while usage is off', async () => {
    const guard = (on: boolean) => new UsageEnabledGuard({ isEnabled: async () => on } as never).canActivate();
    await expect(guard(true)).resolves.toBe(true);
    await expect(guard(false)).rejects.toThrow(NotFoundException);
  });
});
