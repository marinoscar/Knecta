import { normalizeValue, questionPhrases } from './normalize';

describe('value index normalisation', () => {
  it('lower-cases, removes accents and collapses punctuation', () => {
    expect(normalizeValue('  São Paulo ')).toBe('sao paulo');
    expect(normalizeValue('CA')).toBe('ca');
    expect(normalizeValue("O'Brien & Sons, Inc.")).toBe('o brien sons inc');
    expect(normalizeValue('Zürich-Nord')).toBe('zurich nord');
    expect(normalizeValue('')).toBe('');
  });

  it('builds one- to three-word phrases, longest first, without stop-word edges (inner stop words stay: "bed and breakfast")', () => {
    const phrases = questionPhrases('What were sales in New York City for Électronique?');
    expect(phrases).toContain('new york city');
    expect(phrases).toContain('new york');
    expect(phrases).toContain('york');
    expect(phrases).toContain('electronique');
    expect(phrases).not.toContain('in new york');
    expect(phrases).not.toContain('in');
    expect(phrases.indexOf('new york city')).toBeLessThan(phrases.indexOf('new york'));
    expect(phrases.indexOf('new york')).toBeLessThan(phrases.indexOf('york'));
  });

  it('keeps short codes of two characters but drops single characters', () => {
    expect(questionPhrases('orders from CA')).toEqual(['orders from ca', 'orders', 'ca']);
    expect(questionPhrases('a b')).toEqual([]);
  });
});
