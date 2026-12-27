/**
 * Whole names of the business model compared in any script (#1232). The word
 * rules of grounding keep a-z and 0-9 only and leave out words such as
 * "total": good for finding terms, not for telling that two names are the same.
 */
import { stem } from '../../../ontologies/grounding/lexical';

/** Words before a name that are no part of it, in English and Spanish. */
const LEADING = new Set('a an the our my your its his her their this that these those el la los las lo un una unos unas su sus nuestro nuestra nuestros nuestras'.split(' '));
/** Between an attribute and its concept: "end date of a contract". */
const JOINING = new Set('a an the of for in del de el la los las'.split(' '));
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
