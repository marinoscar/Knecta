/**
 * A list in one cell of a workbook (synonyms, columns, questions): the values
 * joined with `; `. A value that itself holds a semicolon is written in double
 * quotes, a quote inside it doubled; so is one that could not be read back
 * otherwise (starting with a quote, spaces at an end, empty).
 * `splitList(joinList(x))` equals `x`. Pure.
 */

const SEPARATOR = '; ';

const needsQuotes = (value: string) => value === '' || value !== value.trim() || value.includes(';') || value.startsWith('"');

export function joinList(values: readonly string[]): string {
  return values.map((value) => (needsQuotes(value) ? `"${value.replace(/"/g, '""')}"` : value)).join(SEPARATOR);
}

/** The quoted value that starts at `from`, and where its separator or the end is; null when it is not one. */
function quotedAt(text: string, from: number): { value: string; end: number } | null {
  let value = '';
  for (let at = from + 1; at < text.length; at++) {
    if (text[at] !== '"') {
      value += text[at];
    } else if (text[at + 1] === '"') {
      value += '"';
      at++;
    } else {
      let end = at + 1;
      while (end < text.length && text[end] !== ';' && /\s/.test(text[end])) end++;
      return end === text.length || text[end] === ';' ? { value, end } : null;
    }
  }
  return null;
}

/**
 * The values of a cell. Forgiving with what a person types: spaces around a
 * value are cut, empty places (`a;;b;`) are left out, and a quote that does
 * not close a whole value is an ordinary character.
 */
export function splitList(text: string | null | undefined): string[] {
  const values: string[] = [];
  const source = text ?? '';
  let at = 0;
  while (at < source.length) {
    if (/\s/.test(source[at])) {
      at++;
      continue;
    }
    const quoted = source[at] === '"' ? quotedAt(source, at) : null;
    if (quoted) {
      values.push(quoted.value);
      at = quoted.end + 1;
      continue;
    }
    const separator = source.indexOf(';', at);
    const end = separator < 0 ? source.length : separator;
    const value = source.slice(at, end).trim();
    if (value !== '') values.push(value);
    at = end + 1;
  }
  return values;
}
