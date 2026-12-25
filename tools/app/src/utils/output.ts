import { readFileSync } from 'fs';

import { DISPLAY_NAME, GLYPHS, c, visibleLength } from './brand.js';

/**
 * Output utilities for consistent CLI formatting, in the Knecta brand (the
 * platform TUI look: Frame, KeyHints, Field, ErrorNotice). Every coloured
 * string goes through the brand helpers, so `NO_COLOR`, `--no-color`,
 * `TERM=dumb` and a pipe turn colour off everywhere at once.
 */

/** Below this many columns frames lose their border and hints stack. */
export const NARROW_COLUMNS = 56;
/** Below this, the frame drops its header too. */
export const TINY_COLUMNS = 30;
/** Field labels are padded to this width. */
const LABEL_WIDTH = 10;

let cachedVersion: string | undefined;

/** The CLI's version, from package.json. */
export function cliVersion(): string {
  if (cachedVersion === undefined) {
    try {
      const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as {
        version?: string;
      };
      cachedVersion = pkg.version ?? '0.0.0';
    } catch {
      cachedVersion = '0.0.0';
    }
  }
  return cachedVersion;
}

/** The terminal width, or 80 when stdout will not say (a pipe, a resize). */
export function terminalColumns(): number {
  const columns = process.stdout.columns;
  return typeof columns === 'number' && columns > 0 ? columns : 80;
}

export function info(message: string): void {
  console.log(c.info(message));
}

export function success(message: string): void {
  console.log(c.success(`${GLYPHS.check} ${message}`));
}

export function warn(message: string): void {
  console.log(c.warning(message));
}

/** An error line, with the ✖ glyph unless the line is an indented continuation. */
export function error(message: string): void {
  console.log(c.error(/^\s/.test(message) ? message : `${GLYPHS.cross} ${message}`));
}

/** A warning on stderr: for a command whose stdout carries a document or a file. */
export function warnStderr(message: string): void {
  console.error(c.warning(message));
}

/** An error line on stderr, with the ✖ glyph. */
export function errorStderr(message: string): void {
  console.error(c.error(`${GLYPHS.cross} ${message}`));
}

export function dim(message: string): void {
  console.log(c.dim(message));
}

export function bold(message: string): void {
  console.log(c.bold(message));
}

/**
 * Print a section header: a blank line, the title in bold petrol and a dim
 * rule as long as the title.
 */
export function header(title: string): void {
  console.log('');
  console.log(c.title(title));
  console.log(c.dim(GLYPHS.rule.repeat(visibleLength(title))));
}

/** A Field: the dim label padded to 10, then the value. */
export function field(label: string, value: string): string {
  return `${c.dim(label.padEnd(LABEL_WIDTH))} ${value}`;
}

/**
 * Print a key-value pair (a Field).
 */
export function keyValue(key: string, value: string): void {
  console.log(field(`${key}:`, value));
}

/** Where a job is: "Step 3 of 6 · Prove relationships · 86 of 200", without the counts until they are known. */
export function stepText(step: { index: number; count: number; title: string; done?: number | null; total?: number | null }): string {
  const counts = step.total ? `${(step.done ?? 0).toLocaleString('en-US')} of ${step.total.toLocaleString('en-US')}` : '';
  return [`Step ${step.index} of ${step.count}`, step.title, counts].filter(Boolean).join(` ${GLYPHS.dot} `);
}

/**
 * Print a table row
 */
export function tableRow(columns: string[], widths: number[]): void {
  const formatted = columns.map((col, i) => String(col ?? '').padEnd(widths[i] || 20));
  console.log(formatted.join('  ').trimEnd());
}

/**
 * Print table header: the column names dim, then a dim rule.
 */
export function tableHeader(columns: string[], widths: number[]): void {
  const formatted = columns.map((col, i) => String(col ?? '').padEnd(widths[i] || 20));
  console.log(c.dim(formatted.join('  ').trimEnd()));
  console.log(c.dim(GLYPHS.rule.repeat(Math.max(0, widths.reduce((a, b) => a + b + 2, 0) - 2))));
}

/**
 * Print a blank line
 */
export function blank(): void {
  console.log('');
}

/**
 * Print service URLs after start (Field rows, URLs in the info colour).
 */
export function printServiceUrls(includeOtel: boolean = false): void {
  const rows: Array<[string, string]> = [
    ['App', 'http://localhost:8319'],
    ['API', 'http://localhost:8319/api'],
    ['API reference', 'http://localhost:8319/api/docs'],
    ['Health', 'http://localhost:8319/api/health/live'],
  ];
  if (includeOtel) rows.push(['Uptrace', 'http://localhost:14318']);
  blank();
  for (const [label, url] of rows) console.log(field(label.padEnd(13), c.info(url)));
  blank();
}

/**
 * Mask a password string: show first 2 chars + asterisks
 */
export function maskPassword(password: string | undefined): string {
  if (!password) return '(empty)';
  if (password.length <= 2) return '*'.repeat(password.length);
  return password.slice(0, 2) + '*'.repeat(Math.min(password.length - 2, 8));
}

/**
 * Print a numbered step indicator for verbose logging
 */
export function step(number: number, message: string): void {
  console.log(c.dim(`[${number}]`) + ' ' + c.info(message));
}

// --- Frame, key hints, notice ---------------------------------------------------

/** `text` padded with spaces to a printed width of `width` (ANSI-aware). */
function padVisible(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleLength(text)));
}

/**
 * Lines inside a round box (╭─╮ │ ╰─╯) with a dim border. A `null` entry is
 * drawn as a divider (├─┤). `inner` is the printed width between the borders.
 */
export function boxLines(lines: Array<string | null>, inner: number, paddingX = 2): string[] {
  const span = inner;
  const side = ' '.repeat(paddingX);
  const out = [c.dim(`╭${'─'.repeat(span)}╮`)];
  for (const line of lines) {
    if (line === null) out.push(c.dim(`├${'─'.repeat(span)}┤`));
    else out.push(`${c.dim('│')}${side}${padVisible(line, span - paddingX * 2)}${side}${c.dim('│')}`);
  }
  out.push(c.dim(`╰${'─'.repeat(span)}╯`));
  return out;
}

/** The frame's header line: bold petrol display name, dim version, dim dot, bold title. */
export function frameHeader(title: string): string {
  return `${c.title(DISPLAY_NAME)}${c.dim(` v${cliVersion()}`)}${c.dim(` ${GLYPHS.dot} `)}${c.bold(title)}`;
}

/** Key hints, dim, joined by "  ·  "; one per line when the terminal is narrow. */
export function keyHints(hints: readonly string[], columns: number = terminalColumns()): string[] {
  if (hints.length === 0) return [];
  if (columns < NARROW_COLUMNS) return hints.map((hint) => c.dim(hint));
  return [c.dim(hints.join(`  ${GLYPHS.dot}  `))];
}

/**
 * The Frame as lines: header, content and key hints. At 56 columns or more
 * it is a round dim border with 2 columns and 1 row of padding; narrower, it
 * is borderless (and below 30 columns the header is dropped too).
 */
export function frameLines(
  title: string,
  lines: readonly string[],
  hints: readonly string[] = [],
  columns: number = terminalColumns(),
): string[] {
  const hintLines = keyHints(hints, columns);
  const body: string[] = [];
  if (columns >= TINY_COLUMNS) body.push(frameHeader(title), '');
  body.push(...lines);
  if (hintLines.length > 0) body.push('', ...hintLines);

  if (columns < NARROW_COLUMNS) return body;

  const widest = Math.max(...body.map(visibleLength));
  const inner = Math.min(columns - 2, Math.max(widest + 4, NARROW_COLUMNS - 2));
  return boxLines(['', ...body, ''], inner);
}

/** Print a Frame. */
export function frame(title: string, lines: readonly string[], hints: readonly string[] = []): void {
  for (const line of frameLines(title, lines, hints)) console.log(line);
}

/** The ErrorNotice as lines: bold red "✖ message", then a dim hint. */
export function noticeLines(message: string, hint?: string): string[] {
  const out = [c.errorBold(`${GLYPHS.cross} ${message}`)];
  if (hint) out.push(c.dim(hint));
  return out;
}

/** Print an ErrorNotice. */
export function notice(message: string, hint?: string): void {
  for (const line of noticeLines(message, hint)) console.log(line);
}

/**
 * Print a bordered connection info box
 */
export function connectionBox(params: {
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  ssl: boolean;
  databaseUrl: string;
  source: string;
}): void {
  // Keep the box inside the terminal: the URL is the one value that can be long.
  const urlRoom = Math.max(20, terminalColumns() - 2 - 4 - (LABEL_WIDTH + 1));
  const url =
    params.databaseUrl.length > urlRoom ? `${params.databaseUrl.slice(0, urlRoom - 1)}${GLYPHS.ellipsis}` : params.databaseUrl;
  const rows: Array<string | null> = [
    c.title('Database Connection'),
    null,
    field('Source', params.source),
    field('Host', params.host),
    field('Port', params.port),
    field('Database', params.database),
    field('User', params.user),
    field('Password', maskPassword(params.password)),
    field('SSL', params.ssl ? 'enabled' : 'disabled'),
    null,
    field('URL', c.info(url)),
  ];
  const widest = Math.max(...rows.map((row) => (row === null ? 0 : visibleLength(row))));
  const inner = Math.max(widest + 4, 40);

  blank();
  for (const line of boxLines(rows, inner)) console.log(line);
  blank();
}
