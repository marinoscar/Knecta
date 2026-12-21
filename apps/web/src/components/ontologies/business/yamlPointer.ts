/**
 * Find the line of a JSON pointer (RFC 6901) in YAML text, so a validator
 * problem (BO.3 paths, BO.4 `conceptPath`) is flagged on its line (BO.11).
 *
 * Works on block-style YAML, the style the exports write and people edit:
 * mappings and sequences by indentation, `- key: value` items, quoted keys
 * and block scalars. Inside flow collections (`[a, b]`, `{a: 1}`) it stops
 * at the line of the deepest key it found, which is where that value is.
 */
import { YAMLException } from 'js-yaml';

interface Line {
  /** 1-based line number in the text. */
  n: number;
  indent: number;
  /** Content after the indentation. */
  text: string;
}

function toLines(text: string): Line[] {
  const out: Line[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') return;
    const indent = raw.length - raw.trimStart().length;
    out.push({ n: i + 1, indent, text: raw.slice(indent) });
  });
  return out;
}

function isDash(text: string): boolean {
  return text === '-' || text.startsWith('- ');
}

/** The key and the rest of a `key: value` line, or null. */
function splitKey(text: string): { key: string; value: string } | null {
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    let i = 1;
    let key = '';
    while (i < text.length) {
      const ch = text[i];
      if (quote === "'" && ch === "'" && text[i + 1] === "'") {
        key += "'";
        i += 2;
        continue;
      }
      if (quote === '"' && ch === '\\') {
        key += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) break;
      key += ch;
      i += 1;
    }
    const after = text.slice(i + 1);
    const m = /^\s*:(\s|$)/.exec(after);
    return m ? { key, value: after.slice(m[0].length).trim() } : null;
  }
  const idx = text.search(/:(\s|$)/);
  if (idx <= 0) return null;
  return { key: text.slice(0, idx).trim(), value: text.slice(idx + 1).trim() };
}

/** A value on the key's own line that holds the whole node (not empty, not a block scalar, not a comment). */
function hasInlineValue(value: string): boolean {
  return value !== '' && !value.startsWith('#') && !/^[|>][-+0-9]*\s*(#.*)?$/.test(value) && !/^&\S+$/.test(value);
}

function unescapeSegment(seg: string): string {
  return seg.replace(/~1/g, '/').replace(/~0/g, '~');
}

function resolve(lines: Line[], segs: string[], best: number | null): number | null {
  if (lines.length === 0) return best;
  if (segs.length === 0) return best ?? lines[0].n;
  const base = Math.min(...lines.map((l) => l.indent));
  const [seg, ...rest] = segs;

  if (isDash(lines.find((l) => l.indent === base)?.text ?? '')) {
    const starts = lines.map((l, i) => (l.indent === base && isDash(l.text) ? i : -1)).filter((i) => i >= 0);
    const index = Number(seg);
    if (!Number.isInteger(index) || index < 0 || index >= starts.length) return best;
    const from = starts[index];
    const to = index + 1 < starts.length ? starts[index + 1] : lines.length;
    const item = lines.slice(from, to);
    const first = item[0];
    const content = first.text.slice(1).trimStart();
    const child = content === '' ? item.slice(1) : [{ n: first.n, indent: base + (first.text.length - content.length), text: content }, ...item.slice(1)];
    if (rest.length === 0) return first.n;
    // A scalar item has no children: stay on its line.
    if (content !== '' && !splitKey(content) && !isDash(content)) return first.n;
    return resolve(child, rest, first.n);
  }

  const key = unescapeSegment(seg);
  const at = lines.findIndex((l) => l.indent === base && splitKey(l.text)?.key === key);
  if (at < 0) return best;
  const keyLine = lines[at];
  const { value } = splitKey(keyLine.text)!;
  if (rest.length === 0 || hasInlineValue(value)) return keyLine.n;
  let end = at + 1;
  while (end < lines.length && (lines[end].indent > base || (lines[end].indent === base && isDash(lines[end].text)))) end += 1;
  const child = lines.slice(at + 1, end);
  if (child.length === 0) return keyLine.n;
  return resolve(child, rest, keyLine.n);
}

/**
 * The 1-based line a JSON pointer points to in YAML text, or null when the
 * text has nothing there. `""` (the whole document) is line 1.
 */
export function lineOfPointer(text: string, pointer: string): number | null {
  const lines = toLines(text);
  if (lines.length === 0) return null;
  if (pointer === '' || pointer === '/') return lines[0].n;
  const segs = pointer.replace(/^\//, '').split('/');
  return resolve(lines, segs, null);
}

/** The 1-based line of a js-yaml syntax error, or null. */
export function syntaxErrorLine(error: unknown): number | null {
  if (error instanceof YAMLException && error.mark && typeof error.mark.line === 'number') return error.mark.line + 1;
  return null;
}

/** The first line of a js-yaml error message (the rest is a code excerpt). */
export function syntaxErrorMessage(error: unknown): string {
  if (error instanceof YAMLException) return error.reason || error.message.split('\n')[0];
  return error instanceof Error ? error.message : 'The text is not valid YAML';
}
