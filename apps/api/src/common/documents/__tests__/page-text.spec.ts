import { pageText, type PageTextItem } from '../page-text';

/** A line of text `y` above the foot of the page. */
const line = (str: string, y: number, size = 10, x = 20): PageTextItem => ({ str, transform: [size, 0, 0, size, x, y], height: size, hasEOL: true });

describe('the text of a PDF page', () => {
  it('keeps lines apart, and starts a paragraph at a wider step', () => {
    const items = [700, 688, 676, 664, 630, 618].map((y, i) => line(`l${i}`, y));

    expect(pageText(items)).toBe('l0\nl1\nl2\nl3\n\nl4\nl5');
  });

  it('judges the step by the text size when there are too few lines', () => {
    expect(pageText([line('a', 700), line('b', 688)])).toBe('a\nb');
    expect(pageText([line('a', 700), line('b', 660)])).toBe('a\n\nb');
  });

  it('starts a paragraph at another text size and at a new column', () => {
    expect(pageText([line('Título', 700, 18), line('texto', 688)])).toBe('Título\n\ntexto');
    expect(pageText([line('izquierda', 100), line('derecha', 700, 10, 320)])).toBe('izquierda\n\nderecha');
  });

  it('joins the pieces of one line, and takes its largest text as the line', () => {
    const items = [
      { ...line('Ventas', 700), hasEOL: false },
      { ...line(' netas', 700), hasEOL: false },
      line('1', 704, 6),
      line('siguiente', 688),
    ];

    expect(pageText(items)).toBe('Ventas netas1\nsiguiente');
  });

  it('is empty for a page without text', () => {
    expect(pageText([])).toBe('');
    expect(pageText([line('   ', 700)])).toBe('');
  });
});
