import { HttpException, HttpStatus } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { RateLimiter } from '../../oauth/rate-limiter';

/**
 * What the owner routes (DIAG.3, #517) and the administrator routes (DIAG.4,
 * #518) share when they send a diagnostics download: the content types, the
 * separator, the attachment headers and the 429.
 */

/** A download: sent as an attachment, never in the `{ data }` envelope. */
export interface DiagnosticsFile {
  /** Ids, the level and the extension only: never text of the chat. */
  filename: string;
  contentType: string;
  body: string;
}

export type DiagnosticsFileFormat = 'json' | 'jsonl' | 'md';

export const DIAGNOSTICS_CONTENT_TYPES: Record<DiagnosticsFileFormat, string> = {
  json: 'application/json; charset=utf-8',
  jsonl: 'application/x-ndjson; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
};

/** Between the bundles of a Markdown download that holds several. */
export const DIAGNOSTICS_MARKDOWN_SEPARATOR = '\n\n---\n\n';

export const DIAGNOSTICS_LEVEL_NOTE =
  'level shareable (default) is redacted: SQL literals and values of the data are removed, and any text written from result rows ' +
  '(the answer among them) is replaced by a marker; level full is the stored record unchanged and is sensitive.';

/** One hit of the caller's limit; 429 `TOO_MANY_REQUESTS` with `Retry-After` when over it. */
export async function countDiagnosticsDownload(
  limiter: RateLimiter,
  userId: string,
  res: FastifyReply,
  message = 'Too many diagnostics downloads; try again later',
): Promise<void> {
  const limit = await limiter.hit(userId);
  if (limit.allowed) return;
  res.header('Retry-After', String(limit.retryAfterSeconds));
  throw new HttpException(
    { code: 'TOO_MANY_REQUESTS', message },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

/** The attachment headers of every diagnostics download: never cached, a file name of ids only. */
export function setDiagnosticsFileHeaders(res: FastifyReply, file: { filename: string; contentType: string }): FastifyReply {
  return res
    .status(200)
    .header('Content-Type', file.contentType)
    .header('Content-Disposition', `attachment; filename="${file.filename}"`)
    .header('Cache-Control', 'no-store');
}

export function sendDiagnosticsFile(res: FastifyReply, file: DiagnosticsFile) {
  return setDiagnosticsFileHeaders(res, file).send(file.body);
}
