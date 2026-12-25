import {
  detectFileType,
  isMimeTypeAllowed,
  looksLikeText,
  normalizeMimeType,
  resolveDeclaredFileType,
  sniffSignature,
} from './file-type';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const bytes = (...values: number[]) => Buffer.from(values);
const latin = (text: string) => Buffer.from(text, 'latin1');
/** ISO base media header with the given brand */
const ftyp = (brand: string) => Buffer.concat([bytes(0, 0, 0, 0x18), latin(`ftyp${brand}`), bytes(0, 0, 0, 0)]);
const riff = (form: string) => Buffer.concat([latin('RIFF'), bytes(0x10, 0, 0, 0), latin(form)]);

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const ZIP = bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0);
const CFB = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0);

describe('file-type (#783)', () => {
  describe('signatures', () => {
    it.each<[string, Buffer, string, string]>([
      ['jpeg', bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10), 'image/jpeg', '.jpg'],
      ['png', PNG, 'image/png', '.png'],
      ['gif87a', latin('GIF87a..'), 'image/gif', '.gif'],
      ['gif89a', latin('GIF89a..'), 'image/gif', '.gif'],
      ['webp', riff('WEBP'), 'image/webp', '.webp'],
      ['pdf', latin('%PDF-1.7\n'), 'application/pdf', '.pdf'],
      ['mp4', ftyp('isom'), 'video/mp4', '.mp4'],
      ['mov', ftyp('qt  '), 'video/quicktime', '.mov'],
      ['webm', Buffer.concat([bytes(0x1a, 0x45, 0xdf, 0xa3), latin('....B\u0082\u0084webm')]), 'video/webm', '.webm'],
      ['avi', riff('AVI '), 'video/x-msvideo', '.avi'],
    ])('recognises %s from the content, whatever the name and declared type', (_n, head, mimeType, extension) => {
      expect(detectFileType(head, 'anything.bin', 'text/html')).toEqual({ ok: true, mimeType, extension });
    });

    it.each(['heic', 'heix', 'mif1', 'avif', 'avis'])('does not take a %s still image for a video', (brand) => {
      expect(sniffSignature(ftyp(brand))).toBeNull();
      expect(detectFileType(ftyp(brand), 'photo.mp4', 'video/mp4')).toEqual({ ok: false, reason: 'unknown_content' });
    });

    it('does not take Matroska or another RIFF form for a known type', () => {
      expect(sniffSignature(Buffer.concat([bytes(0x1a, 0x45, 0xdf, 0xa3), latin('matroska')]))).toBeNull();
      expect(sniffSignature(riff('WAVE'))).toBeNull();
    });

    it('does not match a truncated signature', () => {
      expect(sniffSignature(PNG.subarray(0, 4))).toBeNull();
      expect(sniffSignature(bytes(0xff, 0xd8))).toBeNull();
    });
  });

  describe('containers', () => {
    it.each([
      ['book.xlsx', XLSX],
      ['letter.DOCX', DOCX],
      ['archive.zip', 'application/zip'],
    ])('names a zip container by its extension: %s', (name, mimeType) => {
      expect(detectFileType(ZIP, name)).toMatchObject({ ok: true, mimeType });
    });

    it('refuses a zip container named .csv', () => {
      expect(detectFileType(ZIP, 'data.csv', 'text/csv')).toEqual({ ok: false, reason: 'extension_mismatch' });
    });

    it('accepts a compound file named .xls and refuses one named .pdf', () => {
      expect(detectFileType(CFB, 'old.xls')).toEqual({
        ok: true,
        mimeType: 'application/vnd.ms-excel',
        extension: '.xls',
      });
      expect(detectFileType(CFB, 'old.pdf')).toEqual({ ok: false, reason: 'extension_mismatch' });
    });

    it('refuses a container without an extension', () => {
      expect(detectFileType(ZIP, 'noext')).toEqual({ ok: false, reason: 'extension_mismatch' });
    });
  });

  describe('text formats', () => {
    const csv = Buffer.from('a,b\n1,2\n');

    it.each(['text/csv', 'application/vnd.ms-excel', 'application/octet-stream', '', 'text/csv; charset=utf-8'])(
      'accepts a CSV declared %j',
      (declared) => {
        expect(detectFileType(csv, 'rows.csv', declared)).toEqual({
          ok: true,
          mimeType: 'text/csv',
          extension: '.csv',
        });
      },
    );

    it('accepts a CSV with no declared type', () => {
      expect(detectFileType(csv, 'rows.csv', undefined)).toMatchObject({ ok: true });
    });

    it('accepts UTF-16 with a byte order mark, NUL bytes and all', () => {
      const le = Buffer.concat([bytes(0xff, 0xfe), Buffer.from('a,b\n', 'utf16le')]);
      const be = Buffer.concat([bytes(0xfe, 0xff), Buffer.from('a,b\n', 'utf16le').swap16()]);
      for (const head of [le, be]) {
        expect(looksLikeText(head)).toBe(true);
        expect(detectFileType(head, 'rows.csv', 'text/csv')).toMatchObject({ ok: true, mimeType: 'text/csv' });
      }
    });

    it('refuses a CSV with a NUL byte', () => {
      expect(detectFileType(bytes(0x61, 0, 0x62), 'rows.csv', 'text/csv')).toEqual({ ok: false, reason: 'not_text' });
    });

    it('refuses a CSV declared as a picture', () => {
      expect(detectFileType(csv, 'rows.csv', 'image/png')).toEqual({ ok: false, reason: 'declared_mismatch' });
    });

    // Behaviour as written: nothing to sniff, so an empty file passes as text.
    it('accepts an empty file with a text extension', () => {
      expect(detectFileType(Buffer.alloc(0), 'empty.csv', 'text/csv')).toMatchObject({ ok: true });
    });
  });

  describe('unknown content', () => {
    it.each([
      ['setup.exe', latin('MZ\u0090\u0000\u0003'), 'application/x-msdownload'],
      ['page.html', latin('<!DOCTYPE html><script></script>'), 'text/html'],
      ['image.svg', latin('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
      ['fake.png', latin('<html></html>'), 'image/png'],
      ['empty.bin', Buffer.alloc(0), 'application/octet-stream'],
    ])('refuses %s', (name, head, declared) => {
      expect(detectFileType(head, name, declared)).toEqual({ ok: false, reason: 'unknown_content' });
    });
  });

  describe('normalizeMimeType', () => {
    it('drops parameters and lower-cases', () => {
      expect(normalizeMimeType(' Text/CSV ; charset=utf-8')).toBe('text/csv');
      expect(normalizeMimeType(undefined)).toBe('');
      expect(normalizeMimeType(null)).toBe('');
    });
  });

  describe('isMimeTypeAllowed', () => {
    it('matches an exact type, a family and everything, ignoring case', () => {
      expect(isMimeTypeAllowed('application/pdf', ['application/pdf'])).toBe(true);
      expect(isMimeTypeAllowed('image/png', ['image/*'])).toBe(true);
      expect(isMimeTypeAllowed('IMAGE/PNG', [' Image/* '])).toBe(true);
      expect(isMimeTypeAllowed('video/mp4', ['*/*'])).toBe(true);
      expect(isMimeTypeAllowed('video/mp4', ['*'])).toBe(true);
    });

    it('refuses what is not listed, and ignores empty entries', () => {
      expect(isMimeTypeAllowed('text/html', ['text/csv', 'image/*'])).toBe(false);
      expect(isMimeTypeAllowed('imagex/png', ['image/*'])).toBe(false);
      expect(isMimeTypeAllowed('text/csv', ['', '  '])).toBe(false);
      expect(isMimeTypeAllowed('text/csv', [])).toBe(false);
    });
  });

  describe('resolveDeclaredFileType', () => {
    it('takes the type from the extension when the declared type agrees or says nothing', () => {
      for (const declared of ['text/csv', 'application/octet-stream', '', undefined]) {
        expect(resolveDeclaredFileType('DATA.CSV', declared)).toEqual({
          ok: true,
          mimeType: 'text/csv',
          extension: '.csv',
        });
      }
    });

    it.each(['tool.exe', 'page.html', 'noext'])('refuses the unknown extension of %s', (name) => {
      expect(resolveDeclaredFileType(name, 'application/octet-stream')).toEqual({
        ok: false,
        reason: 'unknown_extension',
      });
    });

    it('refuses a declared type of another format', () => {
      expect(resolveDeclaredFileType('a.pdf', 'image/png')).toEqual({ ok: false, reason: 'declared_mismatch' });
    });
  });
});
