/**
 * Reads the text of a file (SCE.3, #1337). Runs only in the process that
 * `document-process.ts` starts for one file: a hostile file ends that process
 * and nothing else. Nothing here logs.
 */
import { readFile } from 'fs/promises';
import { dirname, sep } from 'path';
import { pageText, type PageTextItem } from './page-text';
import { DocumentReadError, MAX_DOCUMENT_CHARACTERS, type DocumentFormat, type DocumentLimits, type ReadDocument } from './document.types';

export type OnPage = (page: number, pages: number) => void;

/** No NUL and no half of a surrogate pair: PostgreSQL stores neither. */
const storable = (text: string) => text.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '\ufffd');

export async function readDocument(path: string, format: DocumentFormat, limits: DocumentLimits, onPage: OnPage): Promise<ReadDocument> {
  const bytes = await readFile(path);
  const read = format === 'pdf' ? await readPdf(bytes, limits, onPage) : readText(bytes);
  if (read.text.trim() === '') throw new DocumentReadError('NO_TEXT', read.pages);
  return read;
}

/** UTF-8, or UTF-16 with its mark, as database tools save scripts. */
function encodingOf(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  return bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
}

function readText(bytes: Buffer): ReadDocument {
  let text: string;
  try {
    text = new TextDecoder(encodingOf(bytes), { fatal: true }).decode(bytes);
  } catch {
    throw new DocumentReadError('NOT_TEXT');
  }
  if (text.includes('\u0000')) throw new DocumentReadError('NOT_TEXT');
  return { text, pages: null, pageStarts: null, pagesWithoutText: null };
}

async function readPdf(bytes: Buffer, { maxPages }: DocumentLimits, onPage: OnPage): Promise<ReadDocument> {
  const root = dirname(require.resolve('pdfjs-dist/package.json')) + sep;
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = `${root}legacy/build/pdf.worker.mjs`;
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    verbosity: pdfjs.VerbosityLevel.ERRORS,
    // Files of the library itself, needed for the text of some fonts (Chinese, Japanese, Korean)
    cMapUrl: `${root}cmaps${sep}`,
    cMapPacked: true,
    standardFontDataUrl: `${root}standard_fonts${sep}`,
    // Nothing is drawn: no font is loaded and no image decoder runs
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    enableXfa: false,
  });
  let pdf: Awaited<typeof task.promise>;
  try {
    pdf = await task.promise;
  } catch (error) {
    throw new DocumentReadError((error as Error)?.name === 'PasswordException' ? 'ENCRYPTED' : 'READER_STOPPED');
  }

  const pages = pdf.numPages;
  if (pages > maxPages) throw new DocumentReadError('TOO_MANY_PAGES', pages);
  const pageStarts: number[] = [];
  /** Pages without text, whose start is that of the next page with one. */
  let waiting: number[] = [];
  const texts: string[] = [];
  let length = 0;
  for (let number = 1; number <= pages; number++) {
    let text = '';
    try {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      text = storable(pageText(items.filter((item): item is typeof item & PageTextItem => 'str' in item))).trim();
      page.cleanup();
    } catch {
      // A damaged page counts as one without text; the others are read
    }
    // Pages are paragraphs apart
    if (text !== '' && length > 0) length += 2;
    pageStarts.push(length);
    if (text === '') waiting.push(number - 1);
    else {
      waiting.forEach((page) => (pageStarts[page] = length));
      waiting = [];
      texts.push(text);
      length += text.length;
    }
    if (length > MAX_DOCUMENT_CHARACTERS) throw new DocumentReadError('TOO_LARGE', pages);
    onPage(number, pages);
  }
  return { text: texts.join('\n\n'), pages, pageStarts, pagesWithoutText: pages - texts.length };
}
