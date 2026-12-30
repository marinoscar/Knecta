/** What the discovery routes answer and log when the data source fails. */
import { HttpException, Logger, NotFoundException } from '@nestjs/common';
import { DiscoveryController } from '../discovery.controller';
import type { DiscoveryService } from '../discovery.service';

const ID = '3f0c1f5e-0000-4000-8000-000000000001';

const ROUTES: Array<[string, keyof DiscoveryService, (c: DiscoveryController) => Promise<unknown>]> = [
  ['databases', 'listDatabases', (c) => c.listDatabases(ID)],
  ['schemas', 'listSchemas', (c) => c.listSchemas(ID, 'd')],
  ['tables', 'listTables', (c) => c.listTables(ID, 'd', 's')],
  ['columns', 'listColumns', (c) => c.listColumns(ID, 'd', 's', 't')],
];

describe.each(ROUTES)('%s', (_name, method, read) => {
  const failingWith = async (error: unknown): Promise<HttpException> => {
    const controller = new DiscoveryController({ [method]: jest.fn().mockRejectedValue(error) } as unknown as DiscoveryService);
    return read(controller).then(
      () => Promise.reject(new Error('it answered')),
      (e) => e as HttpException,
    );
  };
  let logged: string;
  beforeEach(() => {
    logged = '';
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void (logged += JSON.stringify(args)));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['discovery_failed', Object.assign(new Error('password authentication failed for user "secret_name"'), { code: '28P01' })],
    ['permission_denied', Object.assign(new Error('permission denied for secret_name'), { code: '42501' })],
  ])('answers 503 with the reason %s and never the text of the driver', async (reason, error) => {
    const answer = await failingWith(error);

    expect(answer.getStatus()).toBe(503);
    expect(answer.getResponse()).toMatchObject({ code: 'CATALOG_UNAVAILABLE', details: { reason } });
    expect(JSON.stringify(answer.getResponse()) + answer.stack + logged).not.toContain('secret_name');
    expect(logged).toContain(ID);
    expect(logged).toContain(reason);
  });

  it('leaves an answer of Knecta as it is, and logs nothing', async () => {
    const own = new NotFoundException('Connection not found');
    await expect(failingWith(own)).resolves.toBe(own);
    expect(logged).toBe('');
  });
});
