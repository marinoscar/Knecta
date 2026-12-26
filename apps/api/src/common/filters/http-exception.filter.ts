import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { RawBodyHttpException } from '../exceptions/raw-body-http.exception';
import { redactUrl } from '../logger/redact-url';
import { VALIDATION_FAILED, describeValidationError } from '../validation/validation-problems';

interface ErrorResponse {
  statusCode: number;
  code: string;
  message: string;
  details?: unknown;
  timestamp: string;
  path: string;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    const request = ctx.getRequest();

    // Standard-defined error bodies (OAuth / MCP) are sent unchanged.
    if (exception instanceof RawBodyHttpException) {
      const rawStatus = exception.getStatus();
      this.logger.warn(`${request.method} ${redactUrl(request.url)} - ${rawStatus}`);
      response.code(rawStatus).send(exception.rawBody);
      return;
    }

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'An unexpected error occurred';
    let details: unknown;
    let logMessage: string | undefined;

    if (exception instanceof ZodValidationException) {
      status = exception.getStatus();
      code = this.getCodeFromStatus(status);
      ({ message, details } = describeValidationError(exception.getZodError()));
      // The problems can hold what the client sent: they go to the client only.
      logMessage = VALIDATION_FAILED;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      code = this.getCodeFromStatus(status);

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object') {
        const resp = exceptionResponse as Record<string, unknown>;
        message = (resp.message as string) || message;
        // A machine-readable code set by the thrower (for example
        // ONTOLOGY_NOT_AVAILABLE) wins over the status-derived one.
        if (typeof resp.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(resp.code)) {
          code = resp.code;
        }
        details = resp.details;
      }
    } else if (exception instanceof Error) {
      message = exception.message;
      // Don't expose stack traces in production
      if (process.env.NODE_ENV !== 'production') {
        details = exception.stack;
      }
    }

    const errorResponse: ErrorResponse = {
      statusCode: status,
      code,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    if (details) {
      errorResponse.details = details;
    }

    // Log error
    if (status >= 500) {
      this.logger.error(
        `${request.method} ${redactUrl(request.url)} - ${status}`,
        exception instanceof Error ? exception.stack : exception,
      );
    } else {
      this.logger.warn(`${request.method} ${redactUrl(request.url)} - ${status}: ${logMessage ?? message}`);
    }

    const { retryAfterSeconds } = (exception ?? {}) as { retryAfterSeconds?: unknown };
    if (typeof retryAfterSeconds === 'number') {
      response.header('Retry-After', String(retryAfterSeconds));
    }

    // Fastify response - use code() and send()
    response.code(status).send(errorResponse);
  }

  private getCodeFromStatus(status: number): string {
    const codeMap: Record<number, string> = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      413: 'PAYLOAD_TOO_LARGE',
      422: 'UNPROCESSABLE_ENTITY',
      428: 'PRECONDITION_REQUIRED',
      429: 'TOO_MANY_REQUESTS',
      500: 'INTERNAL_ERROR',
    };
    return codeMap[status] || 'ERROR';
  }
}
