/** #1345: how the run report says which rows of each table were profiled. */
import { describe, it, expect } from 'vitest';
import { sampleSentence } from '../runReport';

const report = (tables: Array<[string | undefined, number | null]>) =>
  ({ profile: { sampleRows: 1000, tables: tables.map(([sampleKind, sampledRows], i) => ({ table: `s.t${i}`, sampleKind, sampledRows })) } }) as never;

describe('sampleSentence (#1345)', () => {
  it('counts whole tables, random samples and first rows apart', () => {
    expect(sampleSentence(report([['first_rows', 12], ['random', 990], ['random', 1010], ['first_rows', 1000]]))).toBe(
      'Profiled every row of 1 table, random rows of 2 tables and only the first rows of 1 table.',
    );
    expect(sampleSentence(report([['random', 990]]))).toBe('Profiled random rows of 1 table.');
    expect(sampleSentence(report([['first_rows', 1000], ['first_rows', 3]]))).toBe('Profiled every row of 1 table and only the first rows of 1 table.');
  });

  it('says nothing for a report that does not record it', () => {
    expect(sampleSentence(report([[undefined, 50], ['random', null]]))).toBeNull();
    expect(sampleSentence({} as never)).toBeNull();
  });
});
