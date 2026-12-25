/** #820: the one server-sent event stream: headers, frames, the keep-alive from the first byte and the end. */
import { openSseStream, SSE_KEEP_ALIVE_MS } from '../sse-stream';

function reply() {
  const frames: string[] = [];
  const listeners: Record<string, () => void> = {};
  const raw = {
    writableEnded: false,
    destroyed: false,
    writeHead: jest.fn(),
    write: jest.fn((frame: string) => void frames.push(frame)),
    end: jest.fn(() => {
      raw.writableEnded = true;
    }),
    on: jest.fn((event: string, listener: () => void) => void (listeners[event] = listener)),
  };
  const fastify = { hijack: jest.fn(), raw };
  return { fastify, raw, frames, leave: () => listeners.close(), open: (named?: boolean) => openSseStream(fastify as never, { named }) };
}

describe('openSseStream', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('takes the response from Fastify and writes the headers of a stream', () => {
    const { fastify, raw, open } = reply();
    open().end();
    expect(fastify.hijack).toHaveBeenCalled();
    expect(raw.writeHead).toHaveBeenCalledWith(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
  });

  it('writes data frames, and an event line only when the stream is named', () => {
    const plain = reply();
    plain.open().emit({ type: 'progress', done: 1 });
    expect(plain.frames).toEqual(['data: {"type":"progress","done":1}\n\n']);

    const named = reply();
    named.open(true).emit({ type: 'progress' });
    expect(named.frames).toEqual(['event: progress\ndata: {"type":"progress"}\n\n']);
  });

  it('keeps the connection alive every 30 seconds before any event', () => {
    const { frames, open } = reply();
    const stream = open();
    jest.advanceTimersByTime(2 * SSE_KEEP_ALIVE_MS);
    expect(SSE_KEEP_ALIVE_MS).toBe(30_000);
    expect(frames).toEqual([': keep-alive\n\n', ': keep-alive\n\n']);
    stream.end();
  });

  it('ends once, and writes nothing afterwards', () => {
    const { raw, frames, open } = reply();
    const stream = open();
    stream.end();
    stream.end();
    stream.emit({ type: 'late' });
    jest.advanceTimersByTime(SSE_KEEP_ALIVE_MS);
    expect(raw.end).toHaveBeenCalledTimes(1);
    expect(frames).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('stops the keep-alive when the reader leaves', () => {
    const { raw, frames, leave, open } = reply();
    const stream = open();
    raw.destroyed = true;
    leave();
    expect(jest.getTimerCount()).toBe(0);
    stream.emit({ type: 'late' });
    expect(frames).toEqual([]);
  });

  it('survives a socket that throws on write or end', () => {
    const { raw, open } = reply();
    const stream = open();
    raw.write.mockImplementation(() => {
      throw new Error('EPIPE');
    });
    raw.end.mockImplementation(() => {
      throw new Error('EPIPE');
    });
    expect(() => stream.emit({ type: 'progress' })).not.toThrow();
    expect(() => stream.end()).not.toThrow();
  });
});
