/**
 * Whole names of the business model compared in any script (#1232). The word
 * rules of grounding keep a-z and 0-9 only and leave out words such as
 * "total": good for finding terms, not for telling that two names are the same.
 */
import { questionTerms, stem } from '../../../ontologies/grounding/lexical';

/** Words before a name that are no part of it, in English and Spanish. */
const LEADING = new Set('a an the our my your its his her their this that these those el la los las lo un una unos unas su sus nuestro nuestra nuestros nuestras'.split(' '));
/** Between an attribute and its concept: "end date of a contract". */
const JOINING = new Set('a an the of for in del de el la los las'.split(' '));
/** Words that count or pick things; a name can hold one too ("Contract number"). */
const SPANISH_COUNTING = new Set('número numero cantidad conteo recuento suma promedio media lista listado'.split(' '));
const COUNTING = new Set([...'number count total sum average top most least more less fewer list'.split(' '), ...SPANISH_COUNTING]);
/** One thing is meant: "number of each contract" is its number. A singular in Spanish always is: "número de contrato". */
const ONE = new Set('a an the each every this that one my our your its his her their el la un una cada este esta ese esa su mi nuestro nuestra de del'.split(' '));
const MANY = new Set('of all any these those los las lo todos todas unos unas estos estas esos esas sus mis nuestros nuestras'.split(' '));
/** Spanish words of a question that name nothing; grounding leaves out the English ones. */
const ASKING = new Set('cuánto cuanto cuánta cuanta cada'.split(' '));
/** Words that stand for a term said before. */
const PRONOUNS = new Set('it its itself he she his her him they their them theirs this that these those one ones su sus ese esa eso esos esas este esta esto estos estas él ella ello ellos ellas lo la los las'.split(' '));
/** Scripts written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** Lower-case words of a text in any script, simple plurals undone, no word left out. */
export function nameWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .replace(/['’]s(?![\p{L}\p{N}])/gu, '')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter(Boolean)
    .map(stem);
}

/** The words of a name without the articles before it: "the total" is "total", "a" stays "a". */
function ownWords(text: string): string[] {
  const words = nameWords(text);
  while (words.length > 1 && LEADING.has(words[0])) words.shift();
  return words;
}

/** A letter is kept: "class b" is not "Class A". */
const isStop = (word: string): boolean => !/^[b-hj-z]$/.test(word) && /^[a-z0-9]+$/.test(word) && questionTerms(word).tokens.size === 0;
const isCounting = (word: string): boolean => COUNTING.has(word);

/** The words a name is told by: "Number of a contract" is number and contract. */
export const keyWords = (name: string): string[] => nameWords(name).filter((w) => !LEADING.has(w) && !JOINING.has(w));
/** The words of a phrase that name something. */
export const contentWords = (phrase: string): string[] => keyWords(phrase).filter((w) => !isStop(w) && !ASKING.has(w));
/** A name's words without those that count: the thing "Contract number" is a number of. */
export const countedThing = (name: string): string[] => keyWords(name).filter((w) => !isCounting(w));
export const hasCountingWord = (name: string): boolean => keyWords(name).some(isCounting);
/** A concept's name as `withoutCounts` looks for it. */
export const nounOf = ownWords;

/**
 * The text with each word that counts one of the nouns replaced by "the":
 * "number of contracts" and "total contracts" are "the contracts". The word
 * stays when it is a name: after the noun ("contract number"), of one thing
 * ("number of the contract", "número de contrato"), of another word ("total
 * contract value"), in the plural ("numbers of the contracts"), or inside the
 * given name ("phone number of the suppliers").
 */
export function withoutCounts(text: string, nouns: ReadonlyArray<readonly string[]>, name = ''): string {
  const parted = text.normalize('NFKC').replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2');
  const words = [...parted.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m) => ({ raw: m[0].toLowerCase(), stem: stem(m[0].toLowerCase()), start: m.index, end: m.index + m[0].length }));
  if (!words.some((w) => COUNTING.has(w.raw))) return text;
  const joined = (i: number): boolean => i > 0 && i < words.length && /^[\s_-]+$/.test(parted.slice(words[i - 1].end, words[i].start));
  const isPlural = (i: number): boolean => words[i].raw !== words[i].stem;
  // "proveedores" is stemmed to "proveedore"
  const isWord = (i: number, word: string): boolean => words[i]?.stem === word || (isPlural(i) && words[i].stem === `${word}e`);
  const nounAt = (at: number): number =>
    Math.max(0, ...nouns.filter((n) => at >= 0 && at + n.length <= words.length && n.every((w, k) => isWord(at + k, w))).map((n) => n.length));
  const endsNoun = (i: number): boolean => !isPlural(i) && nouns.some((n) => n.length > 0 && nounAt(i - n.length + 1) >= n.length);

  const whole = ownWords(name);
  const inName = (i: number): boolean =>
    whole.some((_w, k) => k > 0 && whole.every((w, j) => words[i - k + j]?.stem === w && (j === 0 || joined(i - k + j))));

  let out = '';
  let from = 0;
  for (let i = 0; i < words.length; i++) {
    if (!COUNTING.has(words[i].raw) || (joined(i) && endsNoun(i - 1)) || inName(i)) continue;
    let at = i + 1;
    let one = SPANISH_COUNTING.has(words[i].raw);
    while (joined(at) && (COUNTING.has(words[at].raw) || ONE.has(words[at].raw) || MANY.has(words[at].raw) || /^\d+$/.test(words[at].raw))) {
      one ||= ONE.has(words[at].raw);
      at++;
    }
    const length = joined(at) ? nounAt(at) : 0;
    if (length === 0) continue;
    const next = at + length;
    const ofNextWord = joined(next) && contentWords(words[next].raw).length > 0;
    if (!isPlural(next - 1) && (one || ofNextWord)) continue;
    out += `${parted.slice(from, words[i].start)}the `;
    from = words[at].start;
    i = next - 1;
  }
  return from === 0 ? text : out + parted.slice(from);
}

/** The text without the counting words that the question says only to count: a model can give "number" alone. */
export function withoutSpent(text: string, asked: string, counted: string): string {
  const left = new Set(nameWords(counted));
  const spent = new Set(nameWords(asked).filter((w) => isCounting(w) && !left.has(w)));
  return spent.size === 0 || !nameWords(text).some((w) => spent.has(w)) ? text : nameWords(text).filter((w) => !spent.has(w)).join(' ');
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);

function indexOf(all: readonly string[], part: readonly string[]): number {
  if (part.length === 0) return -1;
  for (let i = 0; i + part.length <= all.length; i++) if (part.every((w, j) => all[i + j] === w)) return i;
  return -1;
}

/** True when the phrase is one of the names, whole: "contracts" is "Contract", never "Contract amendment". */
export function isName(phrase: string, names: readonly string[]): boolean {
  const p = ownWords(phrase);
  return names.some((n) => same(p, ownWords(n)));
}

/** True when the phrase is an attribute said with its concept: "contract end date", "end date of a contract". */
export function isNameWithin(phrase: string, attribute: readonly string[], concept: readonly string[]): boolean {
  const p = nameWords(phrase);
  return concept.some((name) => {
    const c = ownWords(name);
    const at = indexOf(p, c);
    if (at < 0) return false;
    const rest = [...p.slice(0, at), ...p.slice(at + c.length)];
    while (rest.length > 1 && JOINING.has(rest[rest.length - 1])) rest.pop();
    while (rest.length > 1 && JOINING.has(rest[0])) rest.shift();
    return attribute.some((n) => {
      const own = ownWords(n);
      const inside = indexOf(own, c);
      return same(rest, own) || (inside >= 0 && same(rest, [...own.slice(0, inside), ...own.slice(inside + c.length)]));
    });
  });
}

/** True when the text holds the phrase, word by word, or as it is written in a script without spaces. */
export function holds(text: string, phrase: string): boolean {
  const p = nameWords(phrase);
  if (indexOf(nameWords(text), p) >= 0) return true;
  return NO_SPACES.test(phrase) && nameWords(text).join('').includes(p.join(''));
}

/** Whether the name has letters the word rules of grounding do not read. */
export const isBeyondAscii = (name: string): boolean => /[^\p{ASCII}]/u.test(name.replace(/[^\p{L}\p{M}]/gu, ''));

export const isPronoun = (phrase: string): boolean => {
  const words = phrase.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  return words.length > 0 && words.every((w) => PRONOUNS.has(w));
};

const ASKS_MEANING = [
  /^(?:and )?(?:what|who)(?:'s| is| are| was| were)(?: meant by)? (.+)$/i,
  /^what (?:do|does) (.+?) (?:mean|stand for)$/i,
  /^(?:(?:please|can you|could you) )*(?:define|explain) (.+)$/i,
  /(?:meaning|definition) of (.+)$/i,
  /^(?:y )?qu[eé] (?:es|son|significan?|quiere decir) (.+)$/i,
  /^(?:define|explica) (.+)$/i,
  /(?:definici[oó]n|significado) de (.+)$/i,
];
/** Asks about the whole model, or how terms relate: no name of a term. */
const NO_TERM_ASKED = /\b(models?|ontology|ontologies|glossary|terms?|concepts?|definitions?|defined?|available|here|between|differences?|relat\w*|modelo|ontolog[ií]a|glosario|t[eé]rminos?|conceptos?|entre|diferencias?|relaci\w*)\b/i;

/** The names a question asks the meaning of ("What is EBITDA?"), told in code when the model named none. */
export function askedNames(question: string): string[] {
  const text = question.replace(/\s+/g, ' ').replace(/[?¿!¡."“”]/g, '').trim();
  const phrase = ASKS_MEANING.map((p) => p.exec(text)?.[1]).find(Boolean);
  if (!phrase || NO_TERM_ASKED.test(phrase) || /^(?:in|inside|on|about|there|known|it|this|that|these|you) /i.test(`${phrase} `)) return [];
  return phrase
    .split(/,\s*|\s+(?:and|or|y|o)\s+/i)
    .map((part) => part.replace(/^(?:what (?:is|are) |qu[eé] (?:es|son) )?(?:(?:a|an|the|el|la|los|las|un|una) )?/i, '').trim())
    .filter(Boolean);
}
