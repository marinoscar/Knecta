import { HttpException } from '@nestjs/common';
import { PERMISSIONS_KEY } from '../../../auth/decorators/permissions.decorator';
import { PERMISSIONS } from '../../../common/constants/roles.constants';
import { DataGapsController } from '../data-gaps.controller';
import { dataGapsTable } from '../data-gaps.service';
import { dataGapsExportQuerySchema, dataGapsQuerySchema } from '../dto/data-gaps.dto';
import { writeAnswersFile } from '../../answers/answers-export';

function response() {
  const headers: Record<string, string> = {};
  const res: any = { headers, status: () => res, send: () => res, header: (name: string, value: string) => ((headers[name] = value), res) };
  return res;
}

describe('DataGapsController (BF.7, #1234)', () => {
  it.each([['list', 30], ['export', 10]] as const)('%s needs ontologies:read and has its own limit per user', async (route, limit) => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, DataGapsController.prototype[route])).toEqual([PERMISSIONS.ONTOLOGIES_READ]);
    const file = { filename: 'f.csv', contentType: 'text/csv', body: Buffer.from(''), count: 1, total: 2, truncated: true };
    const controller = new DataGapsController({ list: jest.fn(), export: async () => file } as never);
    const call = (user: string, res = response()) => (controller[route] as any)('o', {}, user, res);
    for (let i = 0; i < limit; i++) await call('ana');
    const res = response();
    const refused = await call('ana', res).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpException);
    expect(refused.getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(Number(res.headers['Retry-After'])).toBeGreaterThan(0);
    await call('luis');
    await (controller[route === 'list' ? 'export' : 'list'] as any)('o', {}, 'ana', response());
  });

  it('checks the query', () => {
    expect(dataGapsQuerySchema.parse({ domain: '', kind: '', sort: '' })).toEqual({ sort: 'questions', page: 1, pageSize: 25 });
    expect(dataGapsExportQuerySchema.parse({})).toEqual({ sort: 'questions', format: 'csv' });
    for (const bad of [{ pageSize: 101 }, { page: 0 }, { kind: 'dataset' }, { sort: 'x' }, { from: 'yesterday' }, { from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }]) {
      expect(dataGapsQuerySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('writes no cell a spreadsheet reads as a formula', () => {
    const evil = '=HYPERLINK("http://x")';
    const table = dataGapsTable([
      { kind: 'concept', name: evil, concept: evil, displayName: evil, conceptDisplayName: '+1', domain: '@x', questions: 2, people: 1, lastAskedAt: null },
    ]);
    const csv = writeAnswersFile('csv', table).toString('utf8');
    expect(csv).not.toMatch(/(^|[,\r\n])"?[=+@]/);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const XLSX = require('xlsx');
    const book = XLSX.read(writeAnswersFile('xlsx', table, 'Data gaps'));
    expect(book.SheetNames).toEqual(['Data gaps']);
    const cells = Object.entries(book.Sheets['Data gaps']).filter(([k]) => !k.startsWith('!')).map(([, c]) => c as any);
    expect(cells.some((c) => c.v === evil && c.t === 's')).toBe(true);
    expect(cells.filter((c) => c.f)).toEqual([]);
  });
});
