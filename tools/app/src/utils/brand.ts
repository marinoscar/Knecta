import chalk from 'chalk';

import { KNECTA_MARK } from './brand-mark.js';

/**
 * The Knecta brand in the terminal (docs/UX-DESIGN-SYSTEM.md §3, Petrol &
 * Copper). Terminals are mostly dark, so the CLI takes the web UI's
 * dark-scheme tokens: petrol `#6cb4e8` (light `#9acff2`) and copper
 * `#fb923c`. Status colours stay the terminal's named green, yellow and red,
 * which every palette tunes for legibility.
 */
export const BRAND_COLORS = {
  primary: '#6cb4e8',
  primaryLight: '#9acff2',
  accent: '#fb923c',
} as const;

/** The colour tokens (the same names as the platform TUI theme). */
export const THEME = {
  primary: BRAND_COLORS.primary,
  banner: BRAND_COLORS.primary,
  info: BRAND_COLORS.primaryLight,
  accent: BRAND_COLORS.accent,
  success: 'green',
  warning: 'yellow',
  error: 'red',
  dim: 'gray',
} as const;

export type ThemeToken = keyof typeof THEME;

/** The glyphs the CLI uses (no emoji). */
export const GLYPHS = {
  chevron: '›',
  pointer: '❯',
  ellipsis: '…',
  bullet: '•',
  check: '✔',
  cross: '✖',
  rule: '─',
  dot: '·',
} as const;

export const DISPLAY_NAME = 'Knecta';
export const WORDMARK = 'knecta';
export const TAGLINE = ['Turn your databases into knowledge', 'your whole team can ask.'] as const;

/** Terminal widths (columns) at which the banner changes form. */
export const BANNER_BREAKPOINTS = { full: 60, compact: 26 } as const;

/** The one-line banner's mark, for narrow terminals. */
const NARROW_MARK = '◉';

const pad = (lines: readonly string[]) => {
  const width = Math.max(...lines.map((line) => line.length));
  return lines.map((line) => line.padEnd(width, ' '));
};

/**
 * The banner for a terminal `columns` wide:
 * - full (60+): the large mark beside the wordmark and the two-line tagline;
 * - compact (26+): the small mark beside the wordmark;
 * - narrow: one line.
 */
export function brandBanner(columns: number): string[] {
  if (columns >= BANNER_BREAKPOINTS.full) {
    const mark = pad(KNECTA_MARK.large);
    const text = ['', '', WORDMARK, TAGLINE[0], TAGLINE[1]];
    return mark.map((line, i) => `${line}   ${text[i] ?? ''}`.trimEnd());
  }
  if (columns >= BANNER_BREAKPOINTS.compact) {
    const mark = pad(KNECTA_MARK.small);
    const middle = Math.floor(mark.length / 2);
    return mark.map((line, i) => (i === middle ? `${line}  ${WORDMARK}` : line).trimEnd());
  }
  return [`${NARROW_MARK} ${WORDMARK}`];
}

// --- Colour decision ----------------------------------------------------------

/** What decides whether output is coloured. */
export interface ColorOutput {
  isTTY?: boolean | undefined;
  columns?: number | undefined;
}

/**
 * Colour is on only for a terminal, and never under `NO_COLOR` (non-empty),
 * `TERM=dumb` or `--no-color`. `FORCE_COLOR` (other than `0`/`false`) turns it
 * on for a pipe, as chalk does, so screenshots and recordings can keep colour.
 */
export function colorEnabled(output: ColorOutput, env: NodeJS.ProcessEnv, argv: readonly string[]): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb' || argv.includes('--no-color')) return false;
  const force = env.FORCE_COLOR;
  if (force !== undefined && force !== '' && force !== '0' && force !== 'false') return true;
  return output.isTTY === true;
}

let colorState: boolean | undefined;

/** Turns colour on or off for every helper in the CLI (and chalk, for anything that still uses it). */
export function setColorEnabled(on: boolean): void {
  colorState = on;
  if (!on) chalk.level = 0;
  else if (chalk.level === 0) chalk.level = 2;
}

/** Whether colour is on: decided once from stdout, the environment and the arguments. */
export function isColorEnabled(): boolean {
  if (colorState === undefined) {
    setColorEnabled(colorEnabled(process.stdout, process.env, process.argv.slice(2)));
  }
  return colorState as boolean;
}

// --- Painting -------------------------------------------------------------------

const NAMED: Record<string, number> = { red: 31, green: 32, yellow: 33, gray: 90 };

const hex = (value: string) => [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));

/**
 * `text` in a colour (a `#rrggbb` brand colour or a named status colour):
 * 24-bit where the terminal says it supports it (`COLORTERM=truecolor` or
 * `24bit`), else the nearest of the xterm 256 colours. Always emits escapes;
 * callers decide whether colour is on ({@link style} does).
 */
export function paint(text: string, color: string, env: NodeJS.ProcessEnv, bold = false): string {
  let fg: string;
  if (color.startsWith('#')) {
    const [r, g, b] = hex(color) as [number, number, number];
    const trueColor = env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit';
    const cube = (v: number) => Math.round((v / 255) * 5);
    fg = trueColor ? `38;2;${r};${g};${b}` : `38;5;${16 + 36 * cube(r) + 6 * cube(g) + cube(b)}`;
  } else {
    fg = String(NAMED[color] ?? 39);
  }
  return `\u001b[${bold ? '1;' : ''}${fg}m${text}\u001b[39m${bold ? '\u001b[22m' : ''}`;
}

/**
 * The one helper every coloured string goes through: `text` in a theme token
 * (or only bold, with `token` null), or plain text when colour is off.
 */
export function style(token: ThemeToken | null, text: string, bold = false): string {
  if (!isColorEnabled() || text === '') return text;
  if (token === null) return bold ? `\u001b[1m${text}\u001b[22m` : text;
  return paint(text, THEME[token], process.env, bold);
}

/** Shorthands over {@link style}. */
export const c = {
  primary: (text: string) => style('primary', text),
  title: (text: string) => style('primary', text, true),
  info: (text: string) => style('info', text),
  infoBold: (text: string) => style('info', text, true),
  accent: (text: string) => style('accent', text),
  success: (text: string) => style('success', text),
  warning: (text: string) => style('warning', text),
  error: (text: string) => style('error', text),
  errorBold: (text: string) => style('error', text, true),
  dim: (text: string) => style('dim', text),
  bold: (text: string) => style(null, text, true),
};

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** `text` without ANSI escapes. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** The printed width of `text` (ANSI escapes do not count). */
export function visibleLength(text: string): number {
  return [...stripAnsi(text)].length;
}

/** The banner in colour (mark in petrol, wordmark bold petrol) or plain, per `on`. */
export function colorBanner(lines: readonly string[], on: boolean, env: NodeJS.ProcessEnv): string[] {
  if (!on) return [...lines];
  return lines.map((line) =>
    line
      .replace(/^([⠀-⣿◉ ]+)/u, (mark) => paint(mark, THEME.banner, env))
      .replace(WORDMARK, paint(WORDMARK, THEME.primary, env, true)),
  );
}

// --- `app --help` ---------------------------------------------------------------

/** Whether `argv` (arguments only) asks for the top-level help, not a command's. */
export function isTopLevelHelp(argv: readonly string[]): boolean {
  const args = argv.filter((arg) => arg !== '--no-color');
  return args.length === 1 && (args[0] === '--help' || args[0] === '-h' || args[0] === 'help');
}

/**
 * The banner printed above `app --help`, ending with a blank line. Plain text
 * when piped or with colour off; the mark in petrol and the wordmark in bold
 * petrol otherwise.
 */
export function helpBanner(output: ColorOutput, env: NodeJS.ProcessEnv, argv: readonly string[]): string {
  const lines = brandBanner(output.columns ?? 80);
  return `${colorBanner(lines, colorEnabled(output, env, argv), env).join('\n')}\n\n`;
}
