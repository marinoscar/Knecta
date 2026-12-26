import { describe, it, expect } from 'vitest';
import { formatTokens, formatTokensAxis, formatTokensFull } from '../../utils/formatTokens';

describe('formatTokens', () => {
  it.each([
    [0, '0'],
    [950, '950'],
    [999, '999'],
    [1000, '1.0K'],
    [12_400, '12.4K'],
    [999_949, '999.9K'],
    [999_950, '1.0M'],
    [48_200_000, '48.2M'],
    [999_990_000, '1.0B'],
    [1_200_000_000, '1.2B'],
    [2_500_000_000_000, '2500.0B'],
  ])('%d is %s', (n, text) => {
    expect(formatTokens(n)).toBe(text);
  });

  it('leaves an empty decimal out on an axis', () => {
    expect([0, 500_000, 1_500_000, 2_000_000].map(formatTokensAxis)).toEqual(['0', '500K', '1.5M', '2M']);
  });

  it('shows every digit in full', () => {
    expect([0, 950, 2_000_000].map(formatTokensFull)).toEqual(['0', '950', '2,000,000']);
  });
});
