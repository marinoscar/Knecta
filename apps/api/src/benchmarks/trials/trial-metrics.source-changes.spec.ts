/** OD.17 (#585): the source changes guard in a benchmark trial's guard outcomes. */
import { guardOutcomes } from './trial-metrics';

describe('guardOutcomes: source changes', () => {
  it.each([
    [{ checked: true, matched: ['orders.amount'] }, { fired: true, checked: true, matched: 1 }],
    [{ checked: true, matched: [] }, { fired: false, checked: true, matched: 0 }],
    [{ checked: false, matched: [], reason: 'no_diagnosis' }, { fired: false, checked: false, matched: 0 }],
  ])('records %j', (sourceChanges, expected) => {
    expect(guardOutcomes({ guards: { sourceChanges } }).sourceChanges).toEqual(expected);
  });

  it('is absent when the guard is off', () => {
    expect(guardOutcomes({})).not.toHaveProperty('sourceChanges');
  });
});
