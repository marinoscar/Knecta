/**
 * The names in a dataset's `source` (`database.schema.table`). A part may be
 * in double quotes, backticks or brackets, with its closing mark doubled
 * inside, and may then hold dots. Null when a part is empty or a quote is not
 * closed. The API reads it in `sources/dataset-source.ts`. Pure.
 */
const CLOSING: Record<string, string> = { '"': '"', '`': '`', '[': ']' };

export function sourceNames(source: unknown): string[] | null {
  if (typeof source !== 'string') return null;
  const text = source.trim();
  const names: string[] = [];
  let at = 0;
  for (;;) {
    while (/\s/.test(text[at] ?? '')) at += 1;
    const close = CLOSING[text[at]];
    let name = '';
    if (close) {
      for (at += 1; ; at += 1) {
        if (at >= text.length) return null;
        if (text[at] !== close) name += text[at];
        else if (text[at + 1] === close) {
          name += close;
          at += 1;
        } else break;
      }
      at += 1;
      while (/\s/.test(text[at] ?? '')) at += 1;
      if (at < text.length && text[at] !== '.') return null;
    } else {
      const dot = text.indexOf('.', at);
      const end = dot < 0 ? text.length : dot;
      name = text.slice(at, end).trim();
      at = end;
    }
    if (name === '') return null;
    names.push(name);
    if (at >= text.length) return names;
    at += 1;
  }
}
