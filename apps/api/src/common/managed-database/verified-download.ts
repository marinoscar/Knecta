/**
 * Download of a file whose SHA-256 is known before the download starts
 * (public benchmark packs, sample data).
 *
 * - The file is written under a temporary name, hashed while it streams, and
 *   kept only when size and hash match; a mismatch deletes it
 *   (`ChecksumMismatchError`).
 * - A refused or unreachable host is reported by name (`DownloadBlockedError`).
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export class ChecksumMismatchError extends Error {
  constructor(
    readonly fileName: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(
      `Checksum mismatch for ${fileName}: expected sha256 ${expected}, got ${actual}. The file was deleted and the install stopped. ` +
        'The publisher may have changed the file: check it and, if it is genuine, set the checksum override for a new pack version.',
    );
    this.name = 'ChecksumMismatchError';
  }
}

export class DownloadBlockedError extends Error {
  constructor(
    readonly host: string,
    reason: string,
  ) {
    super(`Could not download from ${host}: ${reason}. The API must be able to reach ${host} (check the network allowlist or proxy).`);
    this.name = 'DownloadBlockedError';
  }
}

/** The file is larger than it can be: it is another one. */
export class FileTooLargeError extends Error {
  constructor(fileName: string, maxBytes: number) {
    super(`${fileName} is larger than the ${maxBytes} bytes expected; the download was stopped`);
    this.name = 'FileTooLargeError';
  }
}

export async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal; redirect?: 'follow' }) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null;
}>;

export interface DownloadOptions {
  expectedSha256: string;
  /** The download is cut off past this many bytes. */
  maxBytes: number;
  fetchImpl?: FetchLike;
  onProgress?: (bytes: number) => void;
  timeoutMs?: number;
}

const NETWORK_ERROR = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|certificate|socket|fetch failed|aborted|timed? ?out/i;

function causeText(error: unknown): string {
  const e = error as { message?: string; cause?: { message?: string; code?: string } };
  return [e?.message, e?.cause?.code, e?.cause?.message].filter(Boolean).join(': ') || String(error);
}

/**
 * Download `url` to `dest` and verify it. A file already at `dest` with the
 * expected hash is reused (no request). Returns the verified hash and size.
 */
export async function downloadVerified(url: string, dest: string, options: DownloadOptions): Promise<{ sha256: string; bytes: number; reused: boolean }> {
  const expected = options.expectedSha256.toLowerCase();
  if (fs.existsSync(dest)) {
    const have = await sha256OfFile(dest);
    if (have === expected) return { sha256: have, bytes: fs.statSync(dest).size, reused: true };
    fs.rmSync(dest, { force: true });
  }
  const host = new URL(url).host;
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60 * 60 * 1000);
  const tmp = `${dest}.part`;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    } catch (error) {
      throw new DownloadBlockedError(host, causeText(error));
    }
    if (!response.ok) {
      const reason = `HTTP ${response.status} ${response.statusText}`.trim();
      throw new DownloadBlockedError(host, response.status === 403 || response.status === 407 ? `${reason} (refused, possibly by a proxy)` : reason);
    }
    const type = response.headers.get('content-type') ?? '';
    if (/text\/html/i.test(type)) {
      throw new DownloadBlockedError(host, 'the host returned a web page instead of the file (a sign-in, consent or virus-scan page)');
    }
    if (!response.body) throw new DownloadBlockedError(host, 'empty response');

    const hash = createHash('sha256');
    const out = fs.createWriteStream(tmp);
    let bytes = 0;
    try {
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > options.maxBytes) {
          throw new FileTooLargeError(path.basename(dest), options.maxBytes);
        }
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
        options.onProgress?.(bytes);
      }
    } catch (error) {
      if (error instanceof FileTooLargeError) throw error;
      if (NETWORK_ERROR.test(causeText(error))) throw new DownloadBlockedError(host, `the transfer was cut off (${causeText(error)})`);
      throw error;
    } finally {
      await new Promise<void>((resolve) => out.end(() => resolve()));
    }
    const actual = hash.digest('hex');
    if (actual !== expected) throw new ChecksumMismatchError(path.basename(dest), expected, actual);
    fs.renameSync(tmp, dest);
    return { sha256: actual, bytes, reused: false };
  } finally {
    clearTimeout(timer);
    fs.rmSync(tmp, { force: true });
  }
}
