import { compareVersions, versionsAfter } from '../../../change-history/change-reads';
import { HistoryVersionNotFoundError } from '../../../change-history/change-store';
import type { RowChange } from '../../../common/excel/row-types';
import { changedSince } from '../workbook-outdated';

jest.mock('../../../change-history/change-reads');

const change = (kind: string, key: string, more: Partial<RowChange> = {}): RowChange => ({
  kind,
  key,
  change: 'changed',
  fields: [],
  sheet: 'Fields',
  row: 6,
  title: key,
  ...more,
});
const item = (kind: string, key: string, more: object = {}) => ({ kind, key, previousKey: null, change: 'changed', fields: ['description'], ...more });
const version = (n: number, id: string, at: string) => ({ version: n, createdAt: new Date(at), actorUser: { id, displayName: `Person ${id}`, providerDisplayName: null } });

describe('what a workbook of an older version is told (#1262)', () => {
  const db = {} as never;
  const items = (found: object[]) => jest.mocked(compareVersions).mockResolvedValue({ items: found, total: found.length } as never);
  const rows = (found: object[]) => jest.mocked(versionsAfter).mockResolvedValue({ rows: found, total: found.length } as never);

  beforeEach(() => jest.resetAllMocks());

  it('names at most five people, one each, their latest change first', async () => {
    rows([8, 7, 6, 5, 4, 3, 2].map((n) => version(n, String(n === 7 ? 8 : n), `2026-12-0${n}T10:00:00Z`)));
    items([]);

    const { outdated } = await changedSince(db, 'model', 1, 8);

    expect(outdated).toMatchObject({ fileVersion: 1, currentVersion: 8, changedByTotal: 6, marked: true });
    expect(outdated.changedBy).toHaveLength(5);
    expect(outdated.changedBy[0]).toEqual({ displayName: 'Person 8', at: '2026-12-08T10:00:00.000Z' });
  });

  it('marks what changed there, by the key of now and the key of the file, and not a check that ran again', async () => {
    rows([]);
    items([
      item('field', 'orders.year'),
      item('field', 'orders.total', { previousKey: 'orders.amount', fields: ['name'] }),
      item('relationship', 'orders_to_people', { fields: ['check_status'] }),
      item('metric', 'gone', { change: 'removed', fields: [] }),
      {
        ...item('domains', 'domains'),
        before: { fragment: { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] } },
        after: { fragment: { domains: [{ name: 'Sales', description: 'New' }], assignments: [] } },
      },
    ]);

    const since = await changedSince(db, 'model', 1, 2);

    expect(since.touches(change('field', 'orders.year'))).toBe(true);
    // The file renames it back to the name of then
    expect(since.touches(change('field', 'orders.amount', { change: 'renamed', previousKey: 'orders.total' }))).toBe(true);
    // The file still has the old name, as a row the model does not know
    expect(since.touches(change('field', 'orders.amount', { change: 'added' }))).toBe(true);
    expect(since.touches(change('metric', 'gone', { change: 'added' }))).toBe(true);
    expect(since.touches(change('relationship', 'orders_to_people'))).toBe(false);
    expect(since.touches(change('field', 'orders.other'))).toBe(false);
    expect(since.touches(change('domain', 'Sales'))).toBe(true);
    expect(since.touches(change('dataset', 'orders'))).toBe(true);
  });

  it('marks no row when the version of the file is gone, and still names who changed the model', async () => {
    rows([version(3, 'a', '2026-12-03T10:00:00Z')]);
    jest.mocked(compareVersions).mockRejectedValue(new HistoryVersionNotFoundError(1));

    const since = await changedSince(db, 'model', 1, 3);

    expect(since.outdated).toMatchObject({ marked: false, changedByTotal: 1 });
    expect(since.touches(change('field', 'orders.year'))).toBe(false);
  });
});
