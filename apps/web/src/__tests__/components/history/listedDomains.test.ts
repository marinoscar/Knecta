import { describe, expect, it } from 'vitest';
import { fieldDiffs } from '../../../components/history/elementFields';
import type { HistoryElementState } from '../../../services/changeHistory';

const root = (domains?: object[]): HistoryElementState =>
  ({ fragment: { name: 'retail', ...(domains ? { annotations: { 'knecta:domains': domains } } : {}) }, row: null }) as HistoryElementState;

describe('the listed domains of a business layer (#1291)', () => {
  it('shows each domain with its description before and after, under "Domains"', () => {
    const diffs = fieldDiffs('model', root([{ name: 'Finance' }]), root([{ name: 'Finance', description: 'Money' }, { name: 'Sales' }]), ['domains']);
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({ field: 'domains', label: 'Domains', before: { lines: ['Finance'] }, after: { lines: ['Finance', '  Money', 'Sales'] } });
  });

  it('keeps the list out of the other properties', () => {
    expect(fieldDiffs('model', root(), root([{ name: 'Finance' }])).map((d) => d.field)).toEqual(['domains']);
  });
});
