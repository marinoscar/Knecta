import { describe, it, expect } from 'vitest';
import { answerErrorText } from '../../../components/data-agent/answerError';
import { REQUEST_ERROR_MESSAGE } from '../../../services/http';

describe('answerErrorText (#817)', () => {
  it.each(['setup_failed', 'no_user_message', 'provider_not_available', 'interrupted', 'abandoned', 'ontology_access_removed'])('says %s in words', (code) => {
    const text = answerErrorText(code);
    expect(text).toBeTruthy();
    expect(text).not.toContain('_');
    expect(text).not.toBe(code);
    expect(text).not.toBe(REQUEST_ERROR_MESSAGE);
  });

  it('gives a code it does not know the general message', () => {
    expect(answerErrorText('some_new_code')).toBe(REQUEST_ERROR_MESSAGE);
  });

  it('keeps the message older answers store, and nothing for none', () => {
    expect(answerErrorText('The model did not reply in 120 seconds.')).toBe('The model did not reply in 120 seconds.');
    expect(answerErrorText(undefined)).toBeNull();
    expect(answerErrorText('')).toBeNull();
  });
});
