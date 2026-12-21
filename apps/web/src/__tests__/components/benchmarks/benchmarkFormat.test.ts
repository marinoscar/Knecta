// Pure wording and colours of the benchmark pages (issue #303): suite names
// (an ontology suite by its ontology's name, a `vq:` version never prefixed
// with "v"), failure reasons in words, and SQL colours that meet WCAG AA.
import { describe, it, expect } from 'vitest';
import { reasonText, suiteName, suiteVersionText } from '../../../components/benchmarks/format';
import { sqlHighlightStyle } from '../../../components/benchmarks/trial/sqlHighlightStyle';
import { BRAND, darkTheme, lightTheme } from '../../../theme';

describe('suiteVersionText', () => {
  it('a pack version is a number with a v', () => {
    expect(suiteVersionText(3)).toBe('v3');
    expect(suiteVersionText('3')).toBe('v3');
  });
  it('an ontology suite version is a shortened hash, never prefixed with v', () => {
    expect(suiteVersionText('vq:3f9a1c0123456789abcdef0123456789')).toBe('vq:3f9a1c');
  });
  it('nothing for no version', () => {
    expect(suiteVersionText(undefined)).toBeNull();
    expect(suiteVersionText('')).toBeNull();
  });
});

describe('suiteName', () => {
  const suites = [
    { key: 'knecta-fixture', title: 'Knecta fixture' },
    { key: 'ontology:o-1', title: 'Sales knowledge graph' },
  ];
  it('a listed built-in suite by its title and version', () => {
    expect(suiteName(suites, 'knecta-fixture', '3')).toBe('Knecta fixture v3');
  });
  it("an ontology suite by its ontology's name", () => {
    expect(suiteName(suites, 'ontology:o-1', 'vq:3f9a1c0123456789')).toBe('Sales knowledge graph · vq:3f9a1c');
  });
  it('an unlisted ontology suite never shows its raw key', () => {
    expect(suiteName([], 'ontology:o-9', 'vq:3f9a1c0123456789')).toBe('Ontology suite · vq:3f9a1c');
  });
  it('an unlisted built-in suite shows its key', () => {
    expect(suiteName(undefined, 'knecta-scale', 1)).toBe('knecta-scale v1');
  });
});

describe('reasonText', () => {
  it('reads a reason code as words', () => {
    expect(reasonText('wrong_result')).toBe('wrong result');
    expect(reasonText('budget_reached')).toBe('budget reached');
  });
  it('null for none', () => {
    expect(reasonText(null)).toBeNull();
    expect(reasonText(undefined)).toBeNull();
  });
});

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** `ground` with `rgba(r,g,b,alpha)` laid over it (the code block's `action.hover` tint). */
function over(ground: string, tint: string): string {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(tint)!;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  const mix = [1, 3, 5].map((i, k) => Math.round(parseInt(ground.slice(i, i + 2), 16) * (1 - alpha) + Number(m[k + 1]) * alpha));
  return `#${mix.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

describe('sqlHighlightStyle', () => {
  it.each([
    ['light', lightTheme, BRAND.light.surface],
    ['dark', darkTheme, BRAND.dark.surface],
  ] as const)('every colour meets 4.5:1 on the tinted code block in the %s theme', (_, theme, surface) => {
    const ground = over(surface, theme.palette.action.hover);
    const style = sqlHighlightStyle(theme);
    const colours = Object.values(style)
      .map((s) => s.color)
      .filter((c): c is string => typeof c === 'string');
    expect(colours.length).toBeGreaterThan(5);
    for (const colour of colours) {
      expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrast(colour, ground)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keywords are bold, so colour is not the only signal', () => {
    expect(sqlHighlightStyle(lightTheme)['hljs-keyword'].fontWeight).toBe(600);
  });
});
