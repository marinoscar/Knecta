/** Small PDF files built in code for the tests of the document reader (#1337): no binary fixtures. */
import { randomBytes } from 'crypto';
import { deflateSync } from 'zlib';

export interface PdfOptions {
  /** A password is asked for: the file has an encryption dictionary that no password of ours opens. */
  encrypted?: boolean;
}

/** `text`: the lines of the page, or nothing for a page without text (as a scanned one). */
export type PdfPage = readonly string[] | null;

const literal = (text: string) => text.replace(/[\\()]/g, '\\$&');

const stream = (content: string): Buffer => {
  const data = deflateSync(Buffer.from(content, 'latin1'));
  return Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from('\nendstream')]);
};

/**
 * A PDF with these pages in Helvetica. Pages that are the same array share one
 * content stream, so that a tiny file can hold a great deal of text.
 */
/** The page is very wide: text outside a page is not read, and a long line is one. */
export function pdfOf(pages: readonly PdfPage[], { encrypted }: PdfOptions = {}): Buffer {
  const objects: Buffer[] = [];
  const add = (body: string | Buffer) => objects.push(Buffer.from(body));
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // the page tree, once the pages are known
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const contents = new Map<PdfPage, number>();
  const kids = pages.map((lines) => {
    let content = contents.get(lines);
    if (!content) {
      const drawn = (lines ?? []).map((line, i) => `BT /F1 10 Tf 1 0 0 1 20 ${780 - i * 14} Tm (${literal(line)}) Tj ET`).join('\n');
      content = add(stream(drawn));
      contents.set(lines, content);
    }
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 14400 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
  });
  objects[1] = Buffer.from(`<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] >>`);
  let encrypt = '';
  if (encrypted) {
    const key = () => randomBytes(32).toString('hex');
    encrypt = ` /Encrypt ${add(`<< /Filter /Standard /V 1 /R 2 /O <${key()}> /U <${key()}> /P -4 >>`)} 0 R /ID [<${key()}> <${key()}>]`;
  }

  const parts: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  let at = parts[0].length;
  const offsets = objects.map((body, i) => {
    const object = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(object);
    const offset = at;
    at += object.length;
    return offset;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encrypt} >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}
