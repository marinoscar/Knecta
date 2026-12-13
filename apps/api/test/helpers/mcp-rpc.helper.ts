import request from 'supertest';

export const MCP_PROTOCOL_VERSION = '2025-06-18';

export interface McpRpcResponse {
  status: number;
  headers: Record<string, string>;
  /** The JSON-RPC message answering the request (from JSON or the SSE stream), if any. */
  message: any;
  /** Every JSON-RPC message in the body (progress notifications included). */
  messages: any[];
  body: any;
}

/** Parse a JSON or text/event-stream MCP response body into JSON-RPC messages. */
export function parseMcpMessages(contentType: string | undefined, text: string): any[] {
  if (!text) return [];
  if ((contentType || '').includes('text/event-stream')) {
    return text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => {
        try {
          return JSON.parse(line.slice(5).trim());
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/**
 * A raw MCP POST through supertest (no listening port needed): status,
 * headers and the parsed JSON-RPC answer.
 */
export async function mcpPost(
  server: any,
  token: string | null,
  body: unknown,
  sessionId?: string,
): Promise<McpRpcResponse> {
  let req = request(server)
    .post('/api/data-agent/mcp')
    .set('Content-Type', 'application/json')
    .set('Accept', 'application/json, text/event-stream')
    .set('Mcp-Protocol-Version', MCP_PROTOCOL_VERSION)
    .buffer(true)
    .parse((res, cb) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (data += chunk));
      res.on('end', () => cb(null, data));
    });
  if (token) req = req.set('Authorization', `Bearer ${token}`);
  if (sessionId) req = req.set('Mcp-Session-Id', sessionId);
  const res = await req.send(body as any);
  const text = typeof res.body === 'string' ? res.body : '';
  const messages = parseMcpMessages(res.headers['content-type'], text);
  const id = body && typeof body === 'object' && !Array.isArray(body) ? (body as any).id : undefined;
  const message =
    messages.find((m) => id !== undefined && m?.id === id) ??
    messages.find((m) => m && ('result' in m || 'error' in m)) ??
    null;
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers as any, message, messages, body: json };
}

export const initializeRpc = (id = 1) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'knecta-test-client', version: '1.0.0' },
  },
});

export const initializedNotification = { jsonrpc: '2.0', method: 'notifications/initialized' };

export const toolsListRpc = (id = 2) => ({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });

export const toolCallRpc = (name: string, args: Record<string, unknown> = {}, id = 3) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});
