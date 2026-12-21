import {
  parseClarificationReply,
  preferencesFromClarification,
} from '../clarification-preferences';

describe('parseClarificationReply', () => {
  it('classifies a "Proceed with these assumptions" reply as proceeded', () => {
    const r = parseClarificationReply(
      'Sales by month\n\nProceed with these assumptions: order date; USD',
    );
    expect(r).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('matches the proceed marker case-insensitively and after whitespace', () => {
    const r = parseClarificationReply('Q\n  proceed with these assumptions: x');
    expect(r.kind).toBe('proceeded');
  });

  it('extracts the text after the Clarification marker', () => {
    const r = parseClarificationReply('Sales by month\n\nClarification: ship date');
    expect(r).toEqual({ kind: 'answered', answer: 'ship date' });
  });

  it('uses the text after the LAST Clarification marker', () => {
    const r = parseClarificationReply(
      'Q\n\nClarification: first\n\nClarification:   second  ',
    );
    expect(r).toEqual({ kind: 'answered', answer: 'second' });
  });

  it('treats a free reply without a marker as the answer', () => {
    const r = parseClarificationReply('  use ship date  ');
    expect(r).toEqual({ kind: 'answered', answer: 'use ship date' });
  });

  it('treats an empty answer after the marker as proceeded', () => {
    const r = parseClarificationReply('Q\n\nClarification:   ');
    expect(r).toEqual({ kind: 'proceeded', answer: '' });
  });

  it('treats an empty message as proceeded', () => {
    expect(parseClarificationReply('   ')).toEqual({ kind: 'proceeded', answer: '' });
  });
});

describe('preferencesFromClarification', () => {
  const one = [{ question: 'Which date field?', assumption: 'order date' }];
  const many = [
    { question: 'Which date field?', assumption: 'order date' },
    { question: 'Which currency?', assumption: 'USD' },
    { question: 'Which region?', assumption: 'all' },
  ];

  it('stores the user answer, never the assumption, when they pick a different option', () => {
    const prefs = preferencesFromClarification(
      one,
      'Sales by month\n\nClarification: ship date',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
    ]);
    expect(prefs.some((p) => p.value === 'order date')).toBe(false);
  });

  it('stores the assumption with source auto_assumed when the user proceeds', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nProceed with these assumptions: order date; USD; all',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
      { key: 'Which currency?', value: 'USD', source: 'auto_assumed' },
      { key: 'Which region?', value: 'all', source: 'auto_assumed' },
    ]);
  });

  it('skips questions with a blank assumption when proceeding', () => {
    const prefs = preferencesFromClarification(
      [
        { question: 'A?', assumption: '  ' },
        { question: 'B?', assumption: 'b' },
      ],
      'Q\n\nProceed with these assumptions: b',
    );
    expect(prefs).toEqual([{ key: 'B?', value: 'b', source: 'auto_assumed' }]);
  });

  it('captures a free reply without a marker for a single question', () => {
    expect(preferencesFromClarification(one, 'ship date')).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
    ]);
  });

  it('treats an empty answer as proceeded and stores assumptions', () => {
    const prefs = preferencesFromClarification(one, 'Q\n\nClarification: ');
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'order date', source: 'auto_assumed' },
    ]);
  });

  it('maps numbered answers by number to the questions', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: 1. ship date\n2) EUR\n3. west',
    );
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      { key: 'Which currency?', value: 'EUR', source: 'auto_captured' },
      { key: 'Which region?', value: 'west', source: 'auto_captured' },
    ]);
  });

  it('gives no preference to a question without a numbered line', () => {
    const prefs = preferencesFromClarification(many, 'Q\n\nClarification: 1. ship date\n3. west');
    expect(prefs).toEqual([
      { key: 'Which date field?', value: 'ship date', source: 'auto_captured' },
      { key: 'Which region?', value: 'west', source: 'auto_captured' },
    ]);
  });

  it('maps lines in order when the line count equals the question count', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: ship date\nEUR\nwest',
    );
    expect(prefs.map((p) => p.value)).toEqual(['ship date', 'EUR', 'west']);
    expect(prefs.every((p) => p.source === 'auto_captured')).toBe(true);
  });

  it('ignores blank lines when counting lines', () => {
    const prefs = preferencesFromClarification(
      many,
      'Q\n\nClarification: ship date\n\nEUR\n\nwest',
    );
    expect(prefs.map((p) => p.value)).toEqual(['ship date', 'EUR', 'west']);
  });

  it('falls back to the whole answer for every question', () => {
    const prefs = preferencesFromClarification(many, 'Q\n\nClarification: ship date and EUR');
    expect(prefs).toEqual(
      many.map((q) => ({
        key: q.question,
        value: 'ship date and EUR',
        source: 'auto_captured',
      })),
    );
  });

  it('skips questions with a blank question text', () => {
    const prefs = preferencesFromClarification(
      [
        { question: '  ', assumption: 'x' },
        { question: 'Which currency?', assumption: 'USD' },
      ],
      'Q\n\nProceed with these assumptions: x; USD',
    );
    expect(prefs).toEqual([
      { key: 'Which currency?', value: 'USD', source: 'auto_assumed' },
    ]);
  });

  it('returns an empty list for no questions', () => {
    expect(preferencesFromClarification([], 'Q\n\nClarification: x')).toEqual([]);
    expect(preferencesFromClarification([], 'Q\n\nProceed with these assumptions: x')).toEqual([]);
  });
});
