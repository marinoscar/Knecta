import {
  Controller,
  Post,
  Get,
  Delete,
  Req,
  Res,
  UseGuards,
  Logger,
  HttpCode,
} from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { FastifyRequest, FastifyReply } from 'fastify';
import type { ServerResponse } from 'http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { countAnswerResponse } from '../data-agent/answer-responses';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpAuthContext } from './mcp-auth.types';
import { McpServerService } from './mcp-server.service';
import { McpSessionsService } from './mcp-sessions.service';

const SESSION_HEADER = 'mcp-session-id';

interface JsonRpcLike {
  method?: unknown;
  params?: { protocolVersion?: unknown; clientInfo?: unknown; name?: unknown };
}

/**
 * MCP Controller: Streamable HTTP transport for the Model Context Protocol.
 *
 * Sessions (MCP.8) live in `mcp_sessions`, not in memory. Every POST builds a
 * fresh server and a stateless transport for the caller; the session layer
 * here issues the `Mcp-Session-Id` on `initialize` and checks it on every
 * later request (unknown, expired, closed, or another user's or client's
 * session → 404, so the client re-initialises). That keeps sessions working
 * across API restarts and replicas, with no per-session memory to leak.
 *
 * There is no standalone server-to-client SSE stream: GET answers 405, which
 * the spec allows. Progress for a tool call streams on that call's response.
 */
@Controller('data-agent/mcp')
@UseGuards(McpAuthGuard)
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly mcpServerService: McpServerService,
    private readonly sessions: McpSessionsService,
  ) {}

  @Post()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async handlePost(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.hijack();
    const raw = res.raw;

    const auth = this.getAuth(req);
    if (!auth) {
      return this.sendJsonRpcError(raw, 401, -32001, 'Authentication required');
    }

    const messages = this.messagesOf(req.body);
    const initialize = messages.find((m) => m?.method === 'initialize');
    // A stopping process waits until an answer is sent (#1405)
    if (messages.some((m) => m?.method === 'tools/call' && m.params?.name === 'ask_question')) countAnswerResponse(raw);

    try {
      if (initialize) {
        const session = await this.sessions.create(auth, {
          protocolVersion:
            typeof initialize.params?.protocolVersion === 'string'
              ? initialize.params.protocolVersion
              : null,
          clientInfo: this.clientInfoOf(initialize.params?.clientInfo),
        });
        raw.setHeader(SESSION_HEADER, session.id);
      } else {
        const sessionId = this.sessionIdOf(req);
        if (!sessionId) {
          return this.sendJsonRpcError(
            raw,
            400,
            -32000,
            'Bad Request: Mcp-Session-Id header is required',
          );
        }
        const lookup = await this.sessions.resume(sessionId, auth);
        if (!lookup.ok) {
          return this.sendJsonRpcError(raw, 404, -32001, 'Session not found');
        }
        raw.setHeader(SESSION_HEADER, sessionId);
      }
    } catch (error) {
      this.logger.error(
        `MCP session handling failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return this.sendJsonRpcError(raw, 500, -32603, 'Internal error');
    }

    // A fresh server and stateless transport per request: no in-memory state
    const server = this.mcpServerService.createServer(auth);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    raw.on('close', () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req.raw, raw, req.body);
    } catch (error) {
      this.logger.error(
        `MCP request failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      if (!raw.headersSent) {
        this.sendJsonRpcError(raw, 500, -32603, 'Internal error');
      } else if (!raw.writableEnded) {
        raw.end();
      }
    }
  }

  @Get()
  @ApiExcludeEndpoint()
  async handleGet(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.hijack();
    const auth = this.getAuth(req);
    if (!auth) {
      return this.sendJsonRpcError(res.raw, 401, -32001, 'Authentication required');
    }
    const sessionId = this.sessionIdOf(req);
    if (sessionId) {
      const lookup = await this.sessions.resume(sessionId, auth);
      if (!lookup.ok) {
        return this.sendJsonRpcError(res.raw, 404, -32001, 'Session not found');
      }
    }
    res.raw.setHeader('Allow', 'POST, DELETE');
    this.sendJsonRpcError(
      res.raw,
      405,
      -32000,
      'Method Not Allowed: this server does not offer a standalone SSE stream',
    );
  }

  @Delete()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async handleDelete(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.hijack();
    const auth = this.getAuth(req);
    if (!auth) {
      return this.sendJsonRpcError(res.raw, 401, -32001, 'Authentication required');
    }
    const sessionId = this.sessionIdOf(req);
    if (!sessionId) {
      return this.sendJsonRpcError(
        res.raw,
        400,
        -32000,
        'Bad Request: Mcp-Session-Id header is required',
      );
    }
    const lookup = await this.sessions.resume(sessionId, auth);
    if (!lookup.ok) {
      return this.sendJsonRpcError(res.raw, 404, -32001, 'Session not found');
    }
    await this.sessions.close(sessionId);
    res.raw.writeHead(200, { 'Content-Type': 'application/json' });
    res.raw.end(JSON.stringify({ ok: true }));
  }

  private getAuth(req: FastifyRequest): McpAuthContext | null {
    const auth = (req as unknown as { mcpAuth?: McpAuthContext }).mcpAuth;
    return auth && auth.userId ? auth : null;
  }

  private sessionIdOf(req: FastifyRequest): string | null {
    const value = req.headers[SESSION_HEADER];
    const id = Array.isArray(value) ? value[0] : value;
    return id && id.length <= 200 ? id : null;
  }

  private messagesOf(body: unknown): JsonRpcLike[] {
    if (Array.isArray(body)) return body as JsonRpcLike[];
    if (body && typeof body === 'object') return [body as JsonRpcLike];
    return [];
  }

  /** Keeps only the client's name and version (no free-form data) */
  private clientInfoOf(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') return null;
    const info = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    if (typeof info.name === 'string') out.name = info.name.slice(0, 200);
    if (typeof info.version === 'string') out.version = info.version.slice(0, 100);
    return Object.keys(out).length ? out : null;
  }

  private sendJsonRpcError(
    raw: ServerResponse,
    status: number,
    code: number,
    message: string,
  ): void {
    if (raw.headersSent) {
      if (!raw.writableEnded) raw.end();
      return;
    }
    raw.writeHead(status, { 'Content-Type': 'application/json' });
    raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }));
  }
}
