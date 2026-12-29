import type { ChangeItemData } from '../change-types';
import { inViewOrder, versionViewOf, type VersionRow } from '../history-view';

const item = (kind: string, key: string, fields: string[], extra: Partial<ChangeItemData> = {}) =>
  ({ kind, key, fields, change: 'changed', previousKey: null, lineageId: key, before: null, after: null, ...extra }) as unknown as ChangeItemData;

describe('how the history is shown (#1166)', () => {
  it('puts changed elements before affected ones, then by kind and name', () => {
    const order = inViewOrder([
      item('metric', 'b', ['expression']),
      item('dataset', 'z', ['check_status']),
      item('metric', 'a', ['expression']),
      item('field', 'x', [], { previousKey: 'w' }),
    ]);
    expect(order.map((i) => i.key)).toEqual(['x', 'a', 'b', 'z']);
  });

  it('names a person without an email, counts without the affected, and lists the marks', () => {
    const row = {
      version: 3,
      action: 'imported',
      createdAt: new Date(),
      summary: {
        counts: { metric: { added: 0, changed: 1, removed: 0, affected: 2 } },
        labels: ['a', 'b', 'c'].map((key) => ({ kind: 'metric', key, fields: [] })),
      },
      actorUser: { id: 'u1', displayName: null, providerDisplayName: 'Javier Castillo' },
      pinnedByUser: null,
      pinnedAt: null,
      pinName: null,
      beforeImport: true,
      beforeRestore: false,
      builtOntology: true,
    } as unknown as VersionRow;
    expect(versionViewOf(row, 4)).toMatchObject({
      actor: { id: 'u1', displayName: 'Javier Castillo' }, elementCount: 1, labels: [{ key: 'a' }], current: false, pin: null, marks: ['before_import', 'ontology_build'], renamedDomains: null,
    });

    const renamedDomains = { total: 1, domains: [{ from: 'Sales', to: 'Selling' }] };
    expect(versionViewOf({ ...row, summary: { ...(row.summary as object), renamedDomains } } as VersionRow, 4)).toMatchObject({ renamedDomains });
  });
});
