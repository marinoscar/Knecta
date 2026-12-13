import { HttpException } from '@nestjs/common';

/**
 * An HttpException whose body is sent as-is by HttpExceptionFilter, for
 * endpoints whose error format is fixed by a standard (OAuth 2.0 / RFC 6750,
 * the MCP endpoint's `{ error: "mcp_disabled" }`). Never put a secret or a
 * stack trace in the body.
 */
export class RawBodyHttpException extends HttpException {
  constructor(
    public readonly rawBody: Record<string, unknown>,
    status: number,
  ) {
    super(rawBody, status);
  }
}
