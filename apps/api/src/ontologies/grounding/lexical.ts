/**
 * Lexical matching of a question against ontology names, labels and synonyms
 * (DA2.6). Pure and deterministic; runs in process over a cached name list.
 *
 * Matching is case-insensitive over normalised tokens (snake_case and
 * camelCase split, simple plural stemming). A term of several words matches
 * when its words appear contiguously in the question (2–3 word phrases and
 * longer); a one-word term matches a question token. A term that matches only
 * partly scores lower, and a partial match on generic words alone (id, name,
 * code…) does not count.
 */

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'per',
  'is', 'are', 'was', 'were', 'be', 'been', 'do', 'does', 'did', 'have', 'has', 'had',
  'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how', 'many', 'much',
  'me', 'my', 'we', 'our', 'us', 'you', 'your', 'i', 'it', 'its', 'they', 'their', 'them',
  'this', 'that', 'these', 'those', 'there', 'here', 'than', 'then', 'as', 'into', 'over',
  'show', 'list', 'give', 'get', 'find', 'tell', 'all', 'each', 'every', 'any', 'some',
  'can', 'could', 'would', 'should', 'please', 'between', 'about', 'not', 'no', 'yes',
  'top', 'most', 'least', 'more', 'less', 'number', 'total', 'average', 'sum', 'count',
]);

/** Words too common in column names to identify a node on a partial match. */
const GENERIC_WORDS = new Set(['id', 'ids', 'name', 'code', 'key', 'type', 'num', 'value', 'flag', 'desc', 'description']);

/** Lower-case, split snake_case / camelCase / punctuation into words. */
export function normalizeText(text: string): string {
  return (text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Very small English plural stemmer: categories → category, orders → order. */
export function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && /(sses|xes|ches|shes)$/.test(token)) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us')) {
    return token.slice(0, -1);
  }
  return token;
}

export function tokenize(text: string): string[] {
  const normalized = normalizeText(text);
  return normalized ? normalized.split(' ').map(stem) : [];
}

export interface QuestionTerms {
  /** Stemmed tokens in question order (stop words kept, for phrases). */
  sequence: string[];
  /** Stemmed content tokens (stop words removed). */
  tokens: Set<string>;
}

export function questionTerms(question: string): QuestionTerms {
  const sequence = tokenize(question);
  const tokens = new Set(sequence.filter((t) => !STOP_WORDS.has(t) && t.length > 1));
  return { sequence, tokens };
}

function containsSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * Score one term (a name, label or synonym) against the question.
 * Full multi-word phrase: 2 + words; full single word: 2; partial: 0.5 per
 * matched non-generic word; no match: 0.
 */
export function scoreTerm(q: QuestionTerms, term: string): number {
  const words = tokenize(term);
  if (words.length === 0) return 0;
  if (words.length === 1) {
    const w = words[0];
    return q.tokens.has(w) ? 2 : 0;
  }
  if (containsSequence(q.sequence, words)) return 2 + words.length;
  const matched = words.filter((w) => q.tokens.has(w) && w.length > 2);
  if (matched.length === 0 || matched.every((w) => GENERIC_WORDS.has(w))) return 0;
  return 0.5 * matched.length;
}

/** Best term score of a node, plus a tenth of each other matching term's score. */
export function scoreTerms(q: QuestionTerms, terms: string[]): number {
  const seen = new Set<string>();
  const scores: number[] = [];
  for (const term of terms) {
    const key = normalizeText(term);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const s = scoreTerm(q, term);
    if (s > 0) scores.push(s);
  }
  if (scores.length === 0) return 0;
  scores.sort((a, b) => b - a);
  return scores[0] + 0.1 * scores.slice(1).reduce((sum, s) => sum + s, 0);
}

export interface LexicalCandidate {
  key: string;
  terms: string[];
}

export interface RankedKey {
  key: string;
  score: number;
}

/** Rank candidates by lexical score (matches only), best first, ties by key. */
export function rankLexical(question: string | QuestionTerms, candidates: LexicalCandidate[]): RankedKey[] {
  const q = typeof question === 'string' ? questionTerms(question) : question;
  const ranked: RankedKey[] = [];
  for (const c of candidates) {
    const score = scoreTerms(q, c.terms);
    if (score > 0) ranked.push({ key: c.key, score });
  }
  return ranked.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
