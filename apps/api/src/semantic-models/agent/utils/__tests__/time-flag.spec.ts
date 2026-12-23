/**
 * #511: the one rule for a model-proposed `dimension.is_time`, shared by
 * `describe_datasets` and `repair_model`.
 */
import { resolveTimeFlag, timeFlagEvidence, timeFlagSupported } from '../time-flag';

describe('time flag rule (#511)', () => {
  it('reads the evidence from the column and the recorded data type', () => {
    expect(timeFlagEvidence({ dataType: 'timestamp without time zone' })).toEqual({ temporalType: true, dateFormat: false });
    expect(timeFlagEvidence({ dataType: 'text', dateFormat: 'YYYY-MM-DD' })).toEqual({ temporalType: false, dateFormat: true });
    expect(timeFlagEvidence({ dataType: 'real' })).toEqual({ temporalType: false, dateFormat: false });
    expect(timeFlagEvidence(undefined, 'date')).toEqual({ temporalType: true, dateFormat: false });
    expect(timeFlagEvidence(undefined, 'text')).toEqual({ temporalType: false, dateFormat: false });
    expect(timeFlagEvidence(undefined)).toEqual({ temporalType: false, dateFormat: false });
  });

  it('a date-typed column is always time; text with a date format only when proposed; nothing else', () => {
    const temporal = { temporalType: true, dateFormat: false };
    const textDate = { temporalType: false, dateFormat: true };
    const none = { temporalType: false, dateFormat: false };
    expect([true, false, null, undefined].map((p) => resolveTimeFlag(p, temporal))).toEqual([true, true, true, true]);
    expect([true, false, null, undefined].map((p) => resolveTimeFlag(p, textDate))).toEqual([true, false, false, false]);
    expect([true, false, null, undefined].map((p) => resolveTimeFlag(p, none))).toEqual([false, false, false, false]);
  });

  it('a proposal is supported only when it agrees with the evidence', () => {
    expect(timeFlagSupported(true, { temporalType: false, dateFormat: false })).toBe(false);
    expect(timeFlagSupported(true, { temporalType: false, dateFormat: true })).toBe(true);
    expect(timeFlagSupported(true, { temporalType: true, dateFormat: false })).toBe(true);
    expect(timeFlagSupported(false, { temporalType: true, dateFormat: false })).toBe(false);
    expect(timeFlagSupported(false, { temporalType: false, dateFormat: true })).toBe(true);
  });
});
