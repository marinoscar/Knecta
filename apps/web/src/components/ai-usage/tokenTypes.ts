// The five token types, in the one order and with the one colour they have on
// every chart and page of AI usage. They never overlap; their sum is the total.
import { useTheme } from '@mui/material';
import { BRAND_SERIES } from '../../theme/brand';
import type { UsageTokens } from '../../types/aiUsage';

export interface TokenType {
  key: Exclude<keyof UsageTokens, 'totalTokens'>;
  label: string;
  /** Index into `BRAND_SERIES`. */
  series: number;
}

export const TOKEN_TYPES: readonly TokenType[] = [
  { key: 'inputTokens', label: 'Input', series: 0 },
  { key: 'cachedInputTokens', label: 'Cached input', series: 1 },
  { key: 'outputTokens', label: 'Output', series: 2 },
  { key: 'reasoningTokens', label: 'Reasoning', series: 3 },
  { key: 'embeddingTokens', label: 'Embeddings', series: 4 },
];

/** The colour of a token type in the current theme mode. */
export function useTokenTypeColor(): (type: TokenType) => string {
  const { mode } = useTheme().palette;
  return (type) => BRAND_SERIES[mode].series[type.series];
}
