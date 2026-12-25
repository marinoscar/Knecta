import type { FastifyReply } from 'fastify';

/** Well below the idle timeout of any proxy in front of the API. */
export const SSE_KEEP_ALIVE_MS = 30_000;

export interface SseStream<E extends object> {
  /** Writes one event. Does nothing once the stream ended or its reader left. */
  emit: (event: E) => void;
  /** Ends the stream, once. */
  end: () => void;
}

/**
 * Answers a request with server-sent events. Takes the response away from
 * Fastify, which would end it when the controller returns, writes the headers
 * and keeps the connection alive from then on until `end`.
 *
 * `named`: each frame also has an `event:` line with the event's `type`.
 */
export function openSseStream<E extends object = object>(
  reply: Pick<FastifyReply, 'hijack' | 'raw'>,
  options: { named?: boolean } = {},
): SseStream<E> {
  reply.hijack();
  const { raw } = reply;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // Nginx would buffer the events
  });

  const write = (frame: string) => {
    if (raw.writableEnded || raw.destroyed) return;
    try {
      raw.write(frame);
    } catch {
      // The reader left in between: the work behind the stream goes on
    }
  };
  const keepAlive = setInterval(() => write(': keep-alive\n\n'), SSE_KEEP_ALIVE_MS);
  // Optional: the response of a test has no events
  raw.on?.('close', () => clearInterval(keepAlive));

  return {
    emit: (event) => {
      const name = options.named ? `event: ${(event as { type?: string }).type}\n` : '';
      write(`${name}data: ${JSON.stringify(event)}\n\n`);
    },
    end: () => {
      clearInterval(keepAlive);
      if (raw.writableEnded) return;
      try {
        raw.end();
      } catch {
        // The socket is closed already
      }
    },
  };
}
