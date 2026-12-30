/**
 * NF.4 (#1488): a changed number format is a field of its own in change history.
 */
import { describe, expect, it } from 'vitest';
import { fieldDiffs } from '../../../components/history/elementFields';
import { FIELD_WORD } from '../../../components/history/versionSentence';
import type { HistoryElementState } from '../../../services/changeHistory';

const side = (knecta: Record<string, unknown>): HistoryElementState => ({
  fragment: { name: 'net_amount', custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta }) }] },
  row: null,
});

describe('number format in change history', () => {
  it('is named', () => {
    expect(FIELD_WORD.number_format).toBe('number format');
  });

  it('shows the format before and after, and not among the other properties', () => {
    const diffs = fieldDiffs('field', side({}), side({ number_format: { kind: 'amount', decimals: 2, currency: 'USD' } }), ['number_format', 'other']);
    const format = diffs.find((d) => d.field === 'number_format')!;
    expect(format.label).toBe('Number format');
    expect(format.before.lines).toEqual([]);
    expect(format.after.lines).toEqual(['kind: amount', 'decimals: 2', 'currency: USD']);
    expect(diffs.find((d) => d.field === 'other')!.after.lines.join('\n')).not.toContain('number_format');
  });
});
