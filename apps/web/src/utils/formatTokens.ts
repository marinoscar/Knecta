const UNITS: Array<[number, string]> = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/**
 * A token count in few characters: 950, "12.4K", "48.2M", "1.2B".
 * Show it through `TokenCount`, which carries the full number.
 */
export function formatTokens(n: number): string {
  for (let i = 0; i < UNITS.length; i++) {
    const [size, unit] = UNITS[i];
    // 999,950 would round to "1000.0K": it belongs to the unit above.
    if (n >= size * (i === UNITS.length - 1 ? 1 : 0.99995)) return `${(n / size).toFixed(1)}${unit}`;
  }
  return String(Math.round(n));
}

/** The same for the marks of an axis, without an empty decimal: "2M", "1.5M". */
export function formatTokensAxis(n: number): string {
  return formatTokens(n).replace('.0', '');
}

/** Every digit, with thousands separators: "2,000,000". */
export function formatTokensFull(n: number): string {
  return n.toLocaleString('en-US');
}
