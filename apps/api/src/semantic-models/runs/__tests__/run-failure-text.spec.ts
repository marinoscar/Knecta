import { INTERNAL_FAILURE, shownFailure } from '../run-steps';

describe('what a person reads of a failed run (#1443)', () => {
  const fatal = (...lines: string[]) => ({ outcome: 'failed', validation: { fatal: lines, warnings: [] } });

  it('does not repeat the stored text of an error without a code, in the message or the report', () => {
    const text = 'connect ECONNREFUSED db.example.com:5432';
    expect(shownFailure({ errorMessage: text, report: fatal(text, 'Our own line') }, 'internal')).toEqual({ errorMessage: INTERNAL_FAILURE, report: fatal(INTERNAL_FAILURE, 'Our own line') });
  });

  it.each(['model_invalid', 'context_exceeds_model_window', 'no_tables_read', null])('keeps our own sentence of %s', (code) => {
    const row = { errorMessage: 'A sentence of ours', report: fatal('A sentence of ours') };
    expect(shownFailure(row, code)).toEqual(row);
  });

  it('leaves a run without a message as it is', () => {
    expect(shownFailure({ errorMessage: null }, 'internal')).toEqual({ errorMessage: null, report: null });
  });
});
