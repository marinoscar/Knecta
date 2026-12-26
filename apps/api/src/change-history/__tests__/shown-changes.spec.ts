import { MAX_SHOWN_CHANGES, shownChanges, type RestoreChange } from '../history-view';

const change = (lineageId: string, parentLineageId: string | null = null): RestoreChange => ({
  kind: 'field',
  lineageId,
  parentLineageId,
  key: lineageId,
  previousKey: null,
  change: 'added',
  fields: [],
  before: null,
  after: null,
});

describe('the changes that a dry run of a restore shows', () => {
  it('its own first, then those of its parts, each in the order they came', () => {
    const changes = [change('other'), change('b', 'orders'), change('orders'), change('a', 'orders')];
    expect(shownChanges(changes, 'orders').map((c) => c.lineageId)).toEqual(['orders', 'b', 'a', 'other']);
    expect(changes[0].lineageId).toBe('other');
  });

  it('at most 200, and never without its own', () => {
    const many = [...Array.from({ length: 250 }, (_, i) => change(`f${i}`, 'orders')), change('orders')];
    const shown = shownChanges(many, 'orders');
    expect(shown).toHaveLength(MAX_SHOWN_CHANGES);
    expect(shown[0].lineageId).toBe('orders');
  });
});
