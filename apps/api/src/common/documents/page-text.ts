/**
 * The text of a PDF page with its lines and paragraphs (SCE.3, #1337). A PDF
 * has no paragraphs, only pieces of text and where they stand. The library
 * tells where a line ends; here a larger step between two lines, another text
 * size or a new column starts a paragraph, which is an empty line in the text.
 * Pure: the sections of a file are cut at those empty lines.
 */

/** What is read of a piece of text (`TextItem` of the library). */
export interface PageTextItem {
  str: string;
  /** Matrix [a, b, c, d, e, f]: (a, b) is the direction of the line, (e, f) its place. */
  transform: number[];
  height: number;
  hasEOL: boolean;
}

interface Line {
  text: string;
  /** Distance from the foot of the page, across the direction of the text. */
  level: number;
  size: number;
}

/** A step this much larger than the usual one of the page starts a paragraph. */
const WIDE_STEP = 1.3;
/** With too few lines to know the usual step: in text sizes. */
const WIDE_STEP_IN_SIZES = 1.8;
const STEPS_TO_JUDGE = 4;
/** A heading, or the text after it. */
const OTHER_SIZE = 1.15;

function linesOf(items: readonly PageTextItem[]): Line[] {
  const lines: Line[] = [];
  let text = '';
  let level: number | null = null;
  let size = 0;
  const end = () => {
    if (level !== null) lines.push({ text: text.trimEnd(), level, size });
    text = '';
    level = null;
    size = 0;
  };
  for (const item of items) {
    text += item.str;
    if (item.str.trim() !== '') {
      const [a, b, c, d, e, f] = item.transform;
      const height = item.height || Math.hypot(c, d);
      // The largest text of the line: not a footnote mark, which stands higher
      if (level === null || height > size) {
        level = (a * f - b * e) / (Math.hypot(a, b) || 1);
        size = height;
      }
    }
    if (item.hasEOL) end();
  }
  end();
  return lines;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** The text of one page; empty when it has none. */
export function pageText(items: readonly PageTextItem[]): string {
  const lines = linesOf(items);
  const steps = lines.slice(1).map((line, i) => lines[i].level - line.level);
  const down = steps.filter((step) => step > 0);
  const usual = down.length >= STEPS_TO_JUDGE ? median(down) : null;
  return lines
    .map((line, i) => {
      if (i === 0) return line.text;
      const before = lines[i - 1];
      const step = steps[i - 1];
      const size = Math.max(line.size, before.size);
      const paragraph =
        step > (usual === null ? size * WIDE_STEP_IN_SIZES : usual * WIDE_STEP) ||
        // Back up: the next column
        step < -size / 2 ||
        size > Math.min(line.size, before.size) * OTHER_SIZE;
      return (paragraph ? '\n\n' : '\n') + line.text;
    })
    .join('');
}
