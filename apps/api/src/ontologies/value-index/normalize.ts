/**
 * Normalisation shared by the value index build and question-time matching
 * (DA2.14). Pure; no I/O.
 */

/** Longest value stored, in characters; longer values are not indexed. */
export const MAX_VALUE_LENGTH = 200;

/** Words that never form a one-word phrase, nor start or end a longer one. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'per', 'vs',
  'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'have', 'has', 'had',
  'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how', 'many', 'much',
  'me', 'my', 'we', 'our', 'us', 'you', 'your', 'i', 'it', 'its', 'they', 'their', 'them',
  'this', 'that', 'these', 'those', 'there', 'here', 'than', 'then', 'as', 'into', 'over', 'under',
  'show', 'list', 'give', 'get', 'find', 'tell', 'all', 'each', 'every', 'any', 'some',
  'can', 'could', 'would', 'should', 'please', 'between', 'about', 'not', 'no', 'yes',
  'top', 'most', 'least', 'more', 'less', 'number', 'total', 'average', 'sum', 'count',
  'only', 'also', 'just', 'like', 'whole', 'did', 'during', 'since', 'before', 'after',
]);

/** Longest phrase built from the question, in words. */
export const MAX_PHRASE_WORDS = 3;
/** Most phrases matched per question. */
export const MAX_PHRASES = 120;

/**
 * Lower-case, remove accents, collapse every run of characters that are not
 * letters or digits to one space, trim. `São Paulo` → `sao paulo`,
 * `O'Brien` → `o brien`, ` CA ` → `ca`.
 */
export function normalizeValue(value: string): string {
  return (value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The phrases of a question that can name a stored value: every one-, two-
 * and three-word sequence of normalised words that neither starts nor ends
 * with a stop word (one-word phrases also need two characters or more).
 * Longest phrases first, then question order; de-duplicated.
 */
export function questionPhrases(question: string): string[] {
  const words = normalizeValue(question).split(' ').filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let n = MAX_PHRASE_WORDS; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      const slice = words.slice(i, i + n);
      if (STOP_WORDS.has(slice[0]) || STOP_WORDS.has(slice[slice.length - 1])) continue;
      if (n === 1 && slice[0].length < 2) continue;
      const phrase = slice.join(' ');
      if (seen.has(phrase)) continue;
      seen.add(phrase);
      out.push(phrase);
    }
  }
  return out.slice(0, MAX_PHRASES);
}
