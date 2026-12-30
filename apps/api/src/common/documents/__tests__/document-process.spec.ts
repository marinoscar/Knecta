/** The real process, forked as in production (from TypeScript, through ts-node). */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pdfOf, type PdfOptions, type PdfPage } from '../../../../test/helpers/pdf.fixture';
import { DocumentProcess } from '../document-process';
import { DocumentReadError, MAX_DOCUMENT_CHARACTERS, type DocumentFormat, type ReadDocument } from '../document.types';

jest.setTimeout(120_000);

const WORKER = join(__dirname, '..', 'document.worker.ts');
let folder: string;
let files = 0;

beforeAll(() => (folder = mkdtempSync(join(tmpdir(), 'document-'))));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const file = (bytes: Buffer | string) => {
  const path = join(folder, `file-${++files}`);
  writeFileSync(path, bytes);
  return path;
};
/** A worker that does `body` when it is asked. */
const worker = (name: string, body: string) => {
  const path = join(folder, `${name}.js`);
  writeFileSync(path, `process.on('message', () => { ${body} });`);
  return path;
};
const service = (changes: Partial<DocumentProcess> = {}) => Object.assign(new DocumentProcess(), changes);

const read = (bytes: Buffer | string, format: DocumentFormat = 'text', maxPages = 1000, documents = service()) =>
  documents.read({ path: file(bytes), format, limits: { maxPages } });
const pdf = (pages: PdfPage[], options?: PdfOptions, maxPages?: number) => read(pdfOf(pages, options), 'pdf', maxPages);
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'read',
    (error) => (error instanceof DocumentReadError ? error.code : error),
  );

describe('the text of a file', () => {
  it('reads UTF-8 and UTF-16 with its mark, and gives no pages for a text type', async () => {
    const text = 'Año fiscal: julio a junio\nsegunda línea';

    expect(await read(text)).toEqual({ text, pages: null, pageStarts: null, pagesWithoutText: null });
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    expect((await read(utf16)).text).toBe(text);
    const big = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
    expect((await read(big)).text).toBe(text);
  });

  it('NOT_TEXT for bytes that are no text, NO_TEXT for a file without any', async () => {
    expect(await codeOf(read(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xc3])))).toBe('NOT_TEXT');
    // Valid UTF-8 that holds a NUL is not text either
    expect(await codeOf(read(Buffer.from('a\u0000b')))).toBe('NOT_TEXT');
    expect(await codeOf(read('  \n\t\n '))).toBe('NO_TEXT');
    expect(await codeOf(read(''))).toBe('NO_TEXT');
  });
});

const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'read',
    (error: DocumentReadError) => [error.code, error.pages],
  );

describe('a PDF', () => {
  it('gives the text of each page, where each starts and how many have none; no canvas is needed', async () => {
    const pages: number[] = [];
    // A wrapper that refuses the native canvas, which the process could not load anyway (`--permission`)
    const wrapper = join(folder, 'no-canvas.js');
    writeFileSync(
      wrapper,
      `const Module = require('module');
       const resolve = Module._resolveFilename;
       Module._resolveFilename = function (request, ...rest) {
         if (request.includes('canvas')) throw new Error('no canvas');
         return resolve.call(this, request, ...rest);
       };
       require(${JSON.stringify(WORKER)});`,
    );
    // The wrapper is JavaScript; ts-node is still registered for the worker it requires
    const documents = service({ workerFile: wrapper });
    const bytes = pdfOf([['Ventas netas excluyen devoluciones'], null, ['El año fiscal empieza en julio']]);

    const result: ReadDocument = await documents.read(
      { path: file(bytes), format: 'pdf', limits: { maxPages: 1000 } },
      { onPage: (page) => pages.push(page) },
    );

    expect(result.text).toBe('Ventas netas excluyen devoluciones\n\nEl año fiscal empieza en julio');
    expect([result.pages, result.pagesWithoutText]).toEqual([3, 1]);
    const second = result.text.indexOf('El año');
    // A page without text starts where the next one does
    expect(result.pageStarts).toEqual([0, second, second]);
    expect(pages).toEqual([1, 2, 3]);
  });

  it('NO_TEXT when no page has text, as a scanned file', async () => {
    expect(await codeOf(pdf([null, null]))).toBe('NO_TEXT');
  });

  it('keeps the count of pages with a file that cannot be read, when it was counted', async () => {
    expect(await failureOf(pdf([null, null]))).toEqual(['NO_TEXT', 2]);
    expect(await failureOf(pdf(Array.from({ length: 11 }, () => ['x']), {}, 10))).toEqual(['TOO_MANY_PAGES', 11]);
    expect(await failureOf(pdf([['x']], { encrypted: true }))).toEqual(['ENCRYPTED', null]);
  });

  it('ENCRYPTED when it asks for a password', async () => {
    expect(await codeOf(pdf([['secreto']], { encrypted: true }))).toBe('ENCRYPTED');
  });

  it('TOO_MANY_PAGES over the limit of pages, and reads at the limit', async () => {
    const pages = Array.from({ length: 11 }, (_, i) => [`página ${i + 1}`]);

    expect(await codeOf(pdf(pages, {}, 10))).toBe('TOO_MANY_PAGES');
    expect((await pdf(pages, {}, 11)).pages).toBe(11);
  });

  it('TOO_LARGE over the most characters a file can have, from a file of a few kilobytes', async () => {
    const dense = Array.from({ length: 50 }, () => 'x'.repeat(2_000));
    const pages = Array.from({ length: Math.ceil(MAX_DOCUMENT_CHARACTERS / 100_000) + 2 }, () => dense);
    const bytes = pdfOf(pages);
    expect(bytes.length).toBeLessThan(100_000);

    expect(await codeOf(read(bytes, 'pdf'))).toBe('TOO_LARGE');
  });

  it('READER_STOPPED for a damaged file', async () => {
    expect(await codeOf(read(Buffer.from('%PDF-1.7\nnothing that follows is a PDF'), 'pdf'))).toBe('READER_STOPPED');
  });
});

describe('the process', () => {
  const ask = (documents: DocumentProcess, options: Parameters<DocumentProcess['read']>[1] = {}) =>
    documents.read({ path: file('x'), format: 'text', limits: { maxPages: 10 } }, options);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const settle = (ms = 1_000) => new Promise((resolve) => setTimeout(resolve, ms));

  it('is killed at its time limit: READ_TOO_SLOW, and the API goes on', async () => {
    const pidFile = join(folder, 'loop.pid');
    const documents = service({
      workerFile: worker('loop', `require('fs').writeSync(1, ''); for (;;) {}`),
      limitMs: 3_000,
    });
    // It may not write a file, so the process tells its id through a page message
    writeFileSync(documents.workerFile, `process.on('message', () => { process.send({ type: 'page', page: process.pid, pages: 1 }, () => { for (;;) {} }); });`);
    let pid = 0;
    let ticks = 0;
    const tick = setInterval(() => ticks++, 100);

    const code = await codeOf(ask(documents, { onPage: (page) => (pid = page) }));
    clearInterval(tick);
    writeFileSync(pidFile, String(pid));

    expect(code).toBe('READ_TOO_SLOW');
    expect(ticks).toBeGreaterThan(5);
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(false);
  });

  it('is killed when it holds more memory than it may: READER_STOPPED', async () => {
    // Buffers are not on the heap: only the look at its memory stops it
    const hog = 'const all = []; setInterval(() => all.length < 40 && all.push(Buffer.alloc(16 * 1024 * 1024, 1)), 20);';

    expect(await codeOf(ask(service({ workerFile: worker('hog', hog), memoryMb: 256, limitMs: 60_000 })))).toBe('READER_STOPPED');
  });

  it('READER_STOPPED when it runs out of its heap, or ends by itself', async () => {
    const heap = 'const all = []; for (;;) all.push(new Array(100000).fill(all.length));';

    expect(await codeOf(ask(service({ workerFile: worker('heap', heap), heapMb: 64 })))).toBe('READER_STOPPED');
    expect(await codeOf(ask(service({ workerFile: worker('exit', 'process.exit(3);') })))).toBe('READER_STOPPED');
  });

  it('may read files but write none and start no process', async () => {
    const target = join(folder, 'written');
    const body = `const tried = [];
      try { require('fs').writeFileSync(${JSON.stringify(target)}, 'x'); tried.push('write'); } catch (e) {}
      try { require('child_process').execSync('true'); tried.push('spawn'); } catch (e) {}
      process.send({ type: 'result', result: { text: tried.join(), pages: null, pageStarts: null, pagesWithoutText: null } });`;

    expect((await ask(service({ workerFile: worker('permission', body) }))).text).toBe('');
    expect(existsSync(target)).toBe(false);
  });

  it('stops when its signal does, with the reason of the signal', async () => {
    const stop = new AbortController();
    const reason = new Error('removed');
    const reading = ask(service({ workerFile: worker('wait', 'setInterval(() => {}, 1000);') }), { signal: stop.signal });
    await settle(300);
    stop.abort(reason);

    await expect(reading).rejects.toBe(reason);
  });

  it('two processes at a time, one per person; others wait and are told when their turn comes', async () => {
    const documents = service({ workerFile: worker('held', 'setInterval(() => {}, 1000);') });
    const started: string[] = [];
    const stop = new AbortController();
    const go = (name: string, owner: string) =>
      ask(documents, { owner, signal: stop.signal, onStart: () => started.push(name) }).catch(() => undefined);

    const all = [go('ana-1', 'ana'), go('ana-2', 'ana'), go('luis-1', 'luis'), go('eva-1', 'eva')];
    await settle();
    expect(started).toEqual(['ana-1', 'luis-1']);

    stop.abort(new Error('end'));
    await Promise.all(all);
  });

  it('a caller that stops waiting for its turn is answered at once', async () => {
    const documents = service({ workerFile: worker('held2', 'setInterval(() => {}, 1000);') });
    const first = new AbortController();
    const second = new AbortController();
    const running = ask(documents, { owner: 'ana', signal: first.signal }).catch(() => 'stopped');
    const waiting = ask(documents, { owner: 'ana', signal: second.signal }).catch((error: Error) => error.message);
    await settle(200);
    second.abort(new Error('taken back'));

    expect(await waiting).toBe('taken back');
    first.abort(new Error('end'));
    expect(await running).toBe('stopped');
  });

  it('the worker of the service is the one beside it', () => {
    expect(service().workerFile).toBe(WORKER);
    expect(readFileSync(WORKER, 'utf8')).toContain('process.on');
  });
});
