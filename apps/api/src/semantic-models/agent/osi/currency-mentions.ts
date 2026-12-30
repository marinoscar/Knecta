/**
 * Whether a text states a currency (NF.6, #1490): its ISO 4217 code, its
 * symbol or its name in English or Spanish. A generated number format keeps a
 * currency only when the generation context, or a column's name or comment,
 * states it (docs/specs/NUMBER-FORMATS.md, "Proposed at generation"). A small
 * list of common currencies; any other is recognised by its code alone. Pure.
 */

interface Currency {
  /** Symbols as they are written; matched in the text as it is. */
  symbols?: RegExp[];
  /** Names; matched without case and accents, any run of spaces, `_` or `-` between words. */
  names?: string[];
}

/** A `$` of its own: not `R$` or `US$`, and not a query parameter or `${...}`. */
const DOLLAR_SIGN = /(?<![A-Za-z$])\$(?![A-Za-z_{$])/;
const prefixed = (prefix: string) => new RegExp(`(?<![A-Za-z])${prefix}\\$`);

const CURRENCIES: Record<string, Currency> = {
  USD: {
    symbols: [DOLLAR_SIGN, prefixed('US')],
    names: ['(?:us|u\\.s\\.|american|united states) dollars?', 'dolar(?:es)? (?:estadounidenses?|americanos?|de estados unidos)'],
  },
  CAD: { symbols: [DOLLAR_SIGN, prefixed('CA?')], names: ['canadian dollars?', 'dolar(?:es)? canadienses?'] },
  AUD: { symbols: [DOLLAR_SIGN, prefixed('AU?')], names: ['australian dollars?', 'dolar(?:es)? australianos?'] },
  NZD: { symbols: [DOLLAR_SIGN, prefixed('NZ')], names: ['new zealand dollars?', 'dolar(?:es)? neozelandes(?:es)?'] },
  HKD: { symbols: [DOLLAR_SIGN, prefixed('HK')], names: ['hong kong dollars?', 'dolar(?:es)? de hong kong'] },
  SGD: { symbols: [DOLLAR_SIGN, prefixed('S')], names: ['singapore dollars?', 'dolar(?:es)? de singapur'] },
  MXN: { symbols: [DOLLAR_SIGN, prefixed('MX')], names: ['mexican pesos?', 'pesos? mexicanos?'] },
  COP: { symbols: [DOLLAR_SIGN], names: ['colombian pesos?', 'pesos? colombianos?'] },
  ARS: { symbols: [DOLLAR_SIGN], names: ['argentin(?:e|ian) pesos?', 'pesos? argentinos?'] },
  CLP: { symbols: [DOLLAR_SIGN], names: ['chilean pesos?', 'pesos? chilenos?'] },
  UYU: { symbols: [DOLLAR_SIGN], names: ['uruguayan pesos?', 'pesos? uruguayos?'] },
  DOP: { symbols: [DOLLAR_SIGN, prefixed('RD')], names: ['dominican pesos?', 'pesos? dominicanos?'] },
  EUR: { symbols: [/€/], names: ['euros?'] },
  GBP: { symbols: [/£/], names: ['pounds? sterling', 'british pounds?', 'sterling', 'libras? esterlinas?'] },
  JPY: { symbols: [/¥/], names: ['yen(?:es)?'] },
  CNY: { symbols: [/¥/], names: ['yuan(?:es)?', 'renminbi'] },
  CHF: { names: ['swiss francs?', 'francos? suizos?'] },
  BRL: { symbols: [prefixed('R')], names: ['brazilian rea(?:l|ls|is)', 'reais', 'real(?:es)? brasilenos?'] },
  PEN: { symbols: [/(?<![A-Za-z])S\/(?:\.| ?\d)/], names: ['peruvian sol(?:es)?', 'sol(?:es)? peruanos?', 'nuevos? sol(?:es)?'] },
  CRC: { symbols: [/₡/], names: ['costa rican colon(?:es)?', 'colones'] },
  GTQ: { names: ['quetzal(?:es)?'] },
  INR: { symbols: [/₹/], names: ['rupees?', 'rupias?'] },
  KRW: { symbols: [/₩/] },
  PHP: { symbols: [/₱/] },
  TRY: { symbols: [/₺/], names: ['turkish liras?', 'liras? turcas?'] },
};

/** Codes that are also common words: only in capitals. */
const WORD_CODES = new Set(['TRY', 'PEN', 'CUP', 'ALL', 'TOP', 'MOP', 'GEL', 'BAM', 'MAD']);

/** "dollars" or "pesos" with no country: any currency of that name, unless the words around it name another. */
const BARE_NAMES: { name: RegExp; codes: Set<string> }[] = [
  { name: /(?<![a-z])(?:dollars?|dolar(?:es)?)(?![a-z])/g, codes: new Set(['USD']) },
  // Plural only: "peso" is also a weight
  { name: /(?<![a-z])pesos(?![a-z])/g, codes: new Set(['MXN', 'COP', 'ARS', 'CLP', 'UYU', 'DOP']) },
];
const COUNTRY_BEFORE = /(?:canadian|australian|zealand|kong|singapore|taiwan|jamaican|namibian|mexican|colombian|argentine|argentinian|chilean|uruguayan|dominican|cuban|philippine)[\s_-]+$/;
const COUNTRY_AFTER = /^[\s_-]+(?:canadienses?|australianos?|neozelandes|de (?:hong|singapur)|mexicanos?|colombianos?|argentinos?|chilenos?|uruguayos?|dominicanos?|cubanos?|filipinos?)/;

const fold = (text: string) => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const word = (pattern: string) => new RegExp(`(?<![a-z])(?:${pattern.replace(/ /g, '[\\s_-]+')})(?![a-z])`);

/** Whether `text` states the currency of `code` (three capital letters). */
export function statesCurrency(text: string, code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  const known = CURRENCIES[code];
  // A code outside the list is read in capitals only, so that no ordinary word passes for one
  const anyCase = !!known && !WORD_CODES.has(code);
  if (new RegExp(`(?<![A-Za-z0-9])${code}(?![A-Za-z0-9])`, anyCase ? 'i' : '').test(text)) return true;
  if (known?.symbols?.some((symbol) => symbol.test(text))) return true;
  const folded = fold(text);
  if (known?.names?.some((name) => word(name).test(folded))) return true;
  return BARE_NAMES.some(
    ({ name, codes }) =>
      codes.has(code) &&
      [...folded.matchAll(name)].some(
        (m) => !COUNTRY_BEFORE.test(folded.slice(0, m.index)) && !COUNTRY_AFTER.test(folded.slice(m.index! + m[0].length)),
      ),
  );
}
