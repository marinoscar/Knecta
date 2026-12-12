import { afterEach, describe, expect, it } from '@jest/globals';

import {
  BANNER_BREAKPOINTS,
  TAGLINE,
  WORDMARK,
  brandBanner,
  colorEnabled,
  helpBanner,
  isTopLevelHelp,
  paint,
  setColorEnabled,
  stripAnsi,
  style,
} from '../../src/utils/brand.js';
import { KNECTA_MARK } from '../../src/utils/brand-mark.js';

const BRAILLE = /^[⠀-⣿]+/u;
const ANSI = /\u001b\[/;

describe('brandBanner', () => {
  it('is the large mark beside the wordmark and the tagline at 60 columns and more', () => {
    for (const columns of [BANNER_BREAKPOINTS.full, 80, 200]) {
      const lines = brandBanner(columns);
      expect(lines).toHaveLength(KNECTA_MARK.large.length);
      const text = lines.join('\n');
      expect(text).toContain(WORDMARK);
      expect(text).toContain(TAGLINE[0]);
      expect(text).toContain(TAGLINE[1]);
      expect(lines.every((line) => BRAILLE.test(line))).toBe(true);
      expect(Math.max(...lines.map((line) => [...line].length))).toBeLessThanOrEqual(BANNER_BREAKPOINTS.full);
    }
  });

  it('is the small mark beside the wordmark, without the tagline, from 26 to 59 columns', () => {
    for (const columns of [BANNER_BREAKPOINTS.compact, 40, BANNER_BREAKPOINTS.full - 1]) {
      const lines = brandBanner(columns);
      expect(lines).toHaveLength(KNECTA_MARK.small.length);
      expect(lines.filter((line) => line.endsWith(WORDMARK))).toHaveLength(1);
      expect(lines.join('\n')).not.toContain(TAGLINE[0]);
      expect(Math.max(...lines.map((line) => [...line].length))).toBeLessThanOrEqual(BANNER_BREAKPOINTS.compact);
    }
  });

  it('is one line below 26 columns', () => {
    for (const columns of [0, 10, BANNER_BREAKPOINTS.compact - 1]) {
      const lines = brandBanner(columns);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(WORDMARK);
      expect([...lines[0]].length).toBeLessThan(BANNER_BREAKPOINTS.compact);
    }
  });

  it('uses a generated mark of the expected size', () => {
    expect(KNECTA_MARK.large).toHaveLength(7);
    expect(KNECTA_MARK.small).toHaveLength(5);
  });
});

describe('colorEnabled', () => {
  const tty = { isTTY: true };

  it('is on for a terminal', () => {
    expect(colorEnabled(tty, {}, [])).toBe(true);
  });

  it('is off when not a terminal', () => {
    expect(colorEnabled({ isTTY: false }, {}, [])).toBe(false);
    expect(colorEnabled({}, {}, [])).toBe(false);
  });

  it('is off under NO_COLOR, but not an empty one', () => {
    expect(colorEnabled(tty, { NO_COLOR: '1' }, [])).toBe(false);
    expect(colorEnabled(tty, { NO_COLOR: '' }, [])).toBe(true);
  });

  it('is off with TERM=dumb', () => {
    expect(colorEnabled(tty, { TERM: 'dumb' }, [])).toBe(false);
  });

  it('is off with --no-color', () => {
    expect(colorEnabled(tty, {}, ['users', 'list', '--no-color'])).toBe(false);
  });

  it('is on for a pipe with FORCE_COLOR, which never beats NO_COLOR or --no-color', () => {
    expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: '3' }, [])).toBe(true);
    expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: '0' }, [])).toBe(false);
    expect(colorEnabled(tty, { FORCE_COLOR: '1', NO_COLOR: '1' }, [])).toBe(false);
    expect(colorEnabled(tty, { FORCE_COLOR: '1' }, ['--no-color'])).toBe(false);
  });
});

describe('paint', () => {
  it('uses 24-bit colour when COLORTERM says truecolor or 24bit', () => {
    expect(paint('x', '#6cb4e8', { COLORTERM: 'truecolor' })).toBe('\u001b[38;2;108;180;232mx\u001b[39m');
    expect(paint('x', '#fb923c', { COLORTERM: '24bit' })).toContain('38;2;251;146;60');
  });

  it('falls back to the nearest xterm-256 colour otherwise', () => {
    // #6cb4e8 -> cube (2, 4, 5) -> 16 + 72 + 24 + 5 = 117
    expect(paint('x', '#6cb4e8', {})).toBe('\u001b[38;5;117mx\u001b[39m');
    // #fb923c -> cube (5, 3, 1) -> 16 + 180 + 18 + 1 = 215
    expect(paint('x', '#fb923c', { COLORTERM: 'xterm' })).toContain('38;5;215');
  });

  it('bolds on request and closes only what it opened', () => {
    expect(paint('x', '#6cb4e8', {}, true)).toBe('\u001b[1;38;5;117mx\u001b[39m\u001b[22m');
  });

  it('uses the named status colours', () => {
    expect(paint('ok', 'green', {})).toBe('\u001b[32mok\u001b[39m');
    expect(paint('no', 'red', {})).toBe('\u001b[31mno\u001b[39m');
  });
});

describe('style', () => {
  afterEach(() => setColorEnabled(false));

  it('is plain text with colour off', () => {
    setColorEnabled(false);
    expect(style('primary', 'knecta', true)).toBe('knecta');
  });

  it('paints with colour on', () => {
    setColorEnabled(true);
    expect(style('primary', 'knecta')).toMatch(ANSI);
    expect(stripAnsi(style('primary', 'knecta', true))).toBe('knecta');
  });
});

describe('isTopLevelHelp', () => {
  it('is true for --help, -h and help alone', () => {
    expect(isTopLevelHelp(['--help'])).toBe(true);
    expect(isTopLevelHelp(['-h'])).toBe(true);
    expect(isTopLevelHelp(['help'])).toBe(true);
    expect(isTopLevelHelp(['--help', '--no-color'])).toBe(true);
  });

  it('is false for a command, its help, or nothing', () => {
    expect(isTopLevelHelp([])).toBe(false);
    expect(isTopLevelHelp(['users', '--help'])).toBe(false);
    expect(isTopLevelHelp(['help', 'users'])).toBe(false);
    expect(isTopLevelHelp(['status'])).toBe(false);
  });
});

describe('helpBanner', () => {
  it('is plain text, ending with a blank line, when piped', () => {
    const banner = helpBanner({ isTTY: false, columns: 80 }, {}, ['--help']);
    expect(banner).not.toMatch(ANSI);
    expect(banner.endsWith('\n\n')).toBe(true);
    expect(banner).toContain(TAGLINE[0]);
  });

  it('paints the mark and the bold wordmark in a terminal', () => {
    const banner = helpBanner({ isTTY: true, columns: 80 }, { COLORTERM: 'truecolor' }, ['--help']);
    expect(banner).toContain(`\u001b[1;38;2;108;180;232m${WORDMARK}`);
    expect(stripAnsi(banner)).toBe(helpBanner({ isTTY: false, columns: 80 }, {}, ['--help']));
  });

  it('honours --no-color and the width', () => {
    expect(helpBanner({ isTTY: true, columns: 20 }, {}, ['--help', '--no-color'])).toBe(`◉ ${WORDMARK}\n\n`);
  });
});
