/** Text results are capped at this many characters (contract §10.6) */
export const MCP_TEXT_LIMIT = 100_000;

const TRUNCATION_NOTE =
  '\n\n[Result truncated at 100,000 characters. Narrow the request to see the rest.]';

export interface McpTextContent {
  type: 'text';
  text: string;
}

export interface McpToolResult {
  [key: string]: unknown;
  content: McpTextContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** Cuts text to the cap, with a note saying it was cut */
export function capText(text: string, limit = MCP_TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  return text.slice(0, Math.max(0, limit - TRUNCATION_NOTE.length)) + TRUNCATION_NOTE;
}

/**
 * Drops items from the end of `obj[key]` until the JSON form fits the cap,
 * and marks the result `truncated`.
 */
export function fitArray<T extends Record<string, unknown>>(
  obj: T,
  key: keyof T,
  limit = MCP_TEXT_LIMIT,
): T {
  const items = obj[key];
  if (!Array.isArray(items)) return obj;
  if (JSON.stringify(obj).length <= limit) return obj;
  let lo = 0;
  let hi = items.length;
  // Binary search for the largest prefix that fits
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = { ...obj, [key]: items.slice(0, mid), truncated: true };
    if (JSON.stringify(candidate).length <= limit) lo = mid;
    else hi = mid - 1;
  }
  return { ...obj, [key]: items.slice(0, lo), truncated: true };
}

/** A successful result: structured content plus a text summary and its JSON */
export function okResult(
  summary: string,
  structured: Record<string, unknown>,
): McpToolResult {
  return {
    content: [
      {
        type: 'text',
        text: capText(`${summary}\n\n${JSON.stringify(structured)}`),
      },
    ],
    structuredContent: structured,
  };
}

/** A tool error: a short code and message, never a stack trace */
export function errorResult(
  code: string,
  message?: string,
  meta?: Record<string, unknown>,
): McpToolResult {
  const result: McpToolResult = {
    content: [{ type: 'text', text: message ? `${code}: ${message}` : code }],
    isError: true,
  };
  if (meta) result._meta = meta;
  return result;
}
