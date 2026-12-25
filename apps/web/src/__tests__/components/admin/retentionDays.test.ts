import { describe, it, expect } from 'vitest';
import { retentionDaysError } from '../../../components/admin/retentionDays';

describe('retentionDaysError', () => {
  it.each(['0', '7', '90', '3650'])('accepts %s', (value) => {
    expect(retentionDaysError(value)).toBeNull();
  });

  it.each(['1', '6', '3651', '-7', '7.5', '', '   ', 'ten'])('rejects "%s"', (value) => {
    expect(retentionDaysError(value)).toBe('0 to keep everything, or a whole number from 7 to 3650');
  });
});
