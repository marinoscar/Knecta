import { capText, errorResult, fitArray, MCP_TEXT_LIMIT, okResult } from './mcp-tool-results';

describe('mcp-tool-results', () => {
  it('caps text at 100,000 characters with a truncation note', () => {
    const out = capText('x'.repeat(MCP_TEXT_LIMIT + 5000));
    expect(out.length).toBe(MCP_TEXT_LIMIT);
    expect(out).toContain('Result truncated at 100,000 characters');
    expect(capText('short')).toBe('short');
  });

  it('fits arrays under the cap and marks them truncated', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ name: `n${i}`, pad: 'y'.repeat(50) }));
    const out = fitArray({ items }, 'items');
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(MCP_TEXT_LIMIT);
    expect((out as any).truncated).toBe(true);
    expect(out.items.length).toBeGreaterThan(0);
    expect(fitArray({ items: [1] }, 'items')).toEqual({ items: [1] });
  });

  it('okResult carries structured content and a capped text copy', () => {
    const r = okResult('Summary', { a: 1 });
    expect(r.structuredContent).toEqual({ a: 1 });
    expect(r.content[0].text).toBe('Summary\n\n{"a":1}');
    expect(r.isError).toBeUndefined();
  });

  it('errorResult is a short code, never a stack', () => {
    const r = errorResult('not_found', 'gone');
    expect(r).toEqual({ content: [{ type: 'text', text: 'not_found: gone' }], isError: true });
  });
});
