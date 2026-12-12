import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { setColorEnabled, stripAnsi } from '../../src/utils/brand.js';
import * as output from '../../src/utils/output.js';

const ANSI = /\u001b\[/;

function capture(fn: () => void): string[] {
  const lines: string[] = [];
  const spy = jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '));
  });
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

const sampleConnection = {
  source: '.env',
  host: 'localhost',
  port: '5432',
  database: 'appdb',
  user: 'postgres',
  password: 'supersecret',
  ssl: true,
  databaseUrl: 'postgresql://postgres:su***@localhost:5432/appdb',
};

describe('output with colour off', () => {
  beforeEach(() => setColorEnabled(false));

  it('prints no ANSI escapes from any helper', () => {
    const lines = capture(() => {
      output.info('info');
      output.success('done');
      output.warn('careful');
      output.error('broken');
      output.dim('quiet');
      output.bold('loud');
      output.header('Title');
      output.keyValue('Email', 'a@b.c');
      output.tableHeader(['A', 'B'], [4, 4]);
      output.tableRow(['1', '2'], [4, 4]);
      output.step(1, 'first');
      output.printServiceUrls(true);
      output.connectionBox(sampleConnection);
      output.frame('Menu', ['line'], ['enter select']);
      output.notice('Failed', 'Try again');
    });
    expect(lines.length).toBeGreaterThan(20);
    for (const line of lines) expect(line).not.toMatch(ANSI);
  });

  it('marks success with ✔ and errors with ✖ (not indented continuations)', () => {
    expect(capture(() => output.success('Saved'))).toEqual(['✔ Saved']);
    expect(capture(() => output.error('Failed'))).toEqual(['✖ Failed']);
    expect(capture(() => output.error('  - detail'))).toEqual(['  - detail']);
  });

  it('underlines a header with a ─ rule as long as the title', () => {
    expect(capture(() => output.header('Users'))).toEqual(['', 'Users', '─────']);
  });

  it('pads Field labels to 10', () => {
    expect(capture(() => output.keyValue('Email', 'a@b.c'))).toEqual(['Email:     a@b.c']);
    expect(output.field('Host', 'db')).toBe('Host       db');
  });

  it('rules a table header with ─', () => {
    const lines = capture(() => output.tableHeader(['ID', 'Name'], [4, 6]));
    expect(lines[0]).toBe('ID    Name');
    expect(lines[1]).toBe('─'.repeat(12));
  });

  it('draws the connection box with round corners and masks the password', () => {
    const lines = capture(() => output.connectionBox(sampleConnection)).filter((line) => line !== '');
    expect(lines[0].startsWith('╭')).toBe(true);
    expect(lines[0].endsWith('╮')).toBe(true);
    expect(lines[lines.length - 1].startsWith('╰')).toBe(true);
    expect(lines.join('\n')).toContain('Database Connection');
    expect(lines.join('\n')).toContain('su*********'.slice(0, 2));
    expect(lines.join('\n')).not.toContain('supersecret');
    const widths = new Set(lines.map((line) => [...line].length));
    expect(widths.size).toBe(1);
  });

  it('frames with a border at 56 columns and more', () => {
    const lines = output.frameLines('Menu', ['hello'], ['↑↓ move', 'enter select'], 80);
    expect(lines[0].startsWith('╭')).toBe(true);
    expect(lines[lines.length - 1].startsWith('╰')).toBe(true);
    expect(lines.some((line) => /Knecta v\d+\.\d+\.\d+ · Menu/.test(line))).toBe(true);
    expect(lines.some((line) => line.includes('↑↓ move  ·  enter select'))).toBe(true);
    expect(new Set(lines.map((line) => [...line].length)).size).toBe(1);
  });

  it('drops the border and stacks the hints below 56 columns', () => {
    const lines = output.frameLines('Menu', ['hello'], ['↑↓ move', 'enter select'], 40);
    expect(lines.some((line) => /[╭╰│]/.test(line))).toBe(false);
    expect(lines).toContain('↑↓ move');
    expect(lines).toContain('enter select');
    expect(lines[0]).toMatch(/^Knecta v/);
  });

  it('drops the header below 30 columns', () => {
    expect(output.frameLines('Menu', ['hello'], [], 20)).toEqual(['hello']);
  });

  it('prints an error notice with a hint', () => {
    expect(output.noticeLines('Not authenticated', 'Run app auth login')).toEqual([
      '✖ Not authenticated',
      'Run app auth login',
    ]);
  });
});

describe('output with colour on', () => {
  beforeEach(() => setColorEnabled(true));
  afterEach(() => setColorEnabled(false));

  it('colours output but keeps the same text', () => {
    const lines = capture(() => {
      output.success('done');
      output.header('Title');
    });
    expect(lines.some((line) => ANSI.test(line))).toBe(true);
    expect(lines.map(stripAnsi)).toEqual(['✔ done', '', 'Title', '─────']);
  });

  it('keeps frames aligned when lines hold colour', () => {
    const lines = output.frameLines('Menu', ['plain'], ['enter select'], 80).map(stripAnsi);
    expect(new Set(lines.map((line) => [...line].length)).size).toBe(1);
  });
});
