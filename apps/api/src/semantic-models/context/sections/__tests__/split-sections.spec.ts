/**
 * SCE.4 (#1338): how the text of a context part is split, per kind of source.
 * Pure: the splitter is imported alone.
 */
import { MAX_PARAGRAPH_CHARS, MAX_SECTION_CHARS, MIN_SECTION_CHARS } from '../section-blocks';
import { splitSections, type SectionSource } from '../split-sections';

const split = (text: string, title = 'notes.md', extra: Partial<SectionSource> = {}) => [
  ...splitSections({ kind: 'file', title, text, pageStarts: null, ...extra }),
];

/** Every section holds text, and together they are the text. */
function expectWhole(text: string, title = 'notes.md', extra: Partial<SectionSource> = {}) {
  const sections = split(text, title, extra);
  expect(sections.map((s) => s.text).join('')).toBe(text);
  expect(sections.every((s) => s.text.length > 0)).toBe(true);
  return sections;
}

const paragraph = (label: string, chars: number) => `${label} ${'palabra '.repeat(Math.ceil(chars / 8))}`.slice(0, chars).trimEnd();

describe('splitSections', () => {
  it('has none for an empty text or white space', () => {
    expect(split('')).toEqual([]);
    expect(split(' \n\r\n\t ')).toEqual([]);
  });

  it('never splits what a person typed, whatever its size and headings', () => {
    const text = `# Uno\n\n${paragraph('a', 9_000)}\n\n# Dos\n\n${paragraph('b', 9_000)}`;
    expect(split(text, 'Notes', { kind: 'text' })).toEqual([{ heading: null, pageFrom: null, pageTo: null, text }]);
  });

  describe('Markdown and text', () => {
    it('splits at headings and names each section by the path, without the title of the document', () => {
      const text = '# Manual\n\nIntro.\n\n## Ventas\n\nUno.\n\n### Pedidos\n\nDos.\n\n## Bodega\n\nTres.\n';
      const sections = expectWhole(text);
      expect(sections.map((s) => s.heading)).toEqual(['Manual', 'Ventas', 'Ventas > Pedidos', 'Bodega']);
    });

    it('reads underlined headings, and takes no `#` or dashes inside fences or lists as one', () => {
      const text = 'Ventas\n------\n\nUno.\n\n```\n# not a heading\n```\n\n- punto\n---\n\nBodega\n------\n\nDos.\n';
      expect(expectWhole(text).map((s) => s.heading)).toEqual(['Ventas', 'Bodega']);
    });

    it('packs paragraphs of one heading to the section size and cuts inside none', () => {
      const parts = Array.from({ length: 12 }, (_, i) => paragraph(`p${i}`, 1_500));
      const text = `## Uno\n\n${parts.join('\n\n')}\n`;
      const sections = expectWhole(text);
      expect(sections.length).toBeGreaterThan(2);
      expect(sections.every((s) => s.heading === 'Uno' && s.text.length <= MAX_SECTION_CHARS)).toBe(true);
      expect(sections.slice(0, -1).every((s) => s.text.length >= MIN_SECTION_CHARS)).toBe(true);
      for (const part of parts) expect(sections.filter((s) => s.text.includes(part))).toHaveLength(1);
    });

    it('keeps Windows line ends, and reads headings and empty lines with them', () => {
      const text = `# Manual\r\n\r\nVentas\r\n======\r\n\r\n${paragraph('a', 3_000)}\r\n\r\n${paragraph('b', 3_500)}\r\n`;
      const sections = expectWhole(text);
      expect(sections.map((s) => s.heading)).toEqual(['Manual', 'Ventas', 'Ventas']);
      expect(sections.every((s) => !s.heading!.includes('\r'))).toBe(true);
    });

    it('keeps accents, other scripts and character pairs, also in a long heading', () => {
      const title = `Año ñandú ${'😀'.repeat(300)}`;
      const sections = expectWhole(`## ${title}\n\nDevoluciones: ‘crédito’ 中文 مرحبا 😀\n`);
      expect([...sections[0].heading!]).toHaveLength(200);
      expect(sections[0].heading).not.toMatch(/\p{Surrogate}/u);
    });

    it('keeps one giant line whole: a paragraph is never cut inside', () => {
      const text = 'x '.repeat(100_000);
      expect(expectWhole(text).map((s) => s.text.length)).toEqual([text.length]);
    });

    it('cuts text without empty lines at line ends', () => {
      const line = 'una fila de texto sin fin\n';
      const text = line.repeat(10_000);
      const sections = expectWhole(text, 'a.txt');
      expect(sections.length).toBeGreaterThan(10);
      expect(sections.every((s) => s.text.endsWith('\n') && s.text.startsWith('una') && s.text.length <= MAX_PARAGRAPH_CHARS)).toBe(true);
    });

    it('splits a long table at its rows', () => {
      const text = `| a | b |\n|---|---|\n${'| valor | otro |\n'.repeat(1_000)}`;
      const sections = expectWhole(text);
      expect(sections.length).toBeGreaterThan(1);
      expect(sections.every((s) => s.text.startsWith('|') && s.text.length <= MAX_SECTION_CHARS)).toBe(true);
    });
  });

  describe('a PDF', () => {
    const pages = (...texts: string[]) => {
      let text = '';
      const pageStarts = texts.map((page) => {
        const start = text.length;
        text += page;
        return start;
      });
      return { text, pageStarts };
    };

    it('keeps the page range of each section, and a page without text is in no name', () => {
      const { text, pageStarts } = pages(`${paragraph('uno', 2_500)}\n\n`, '', `${paragraph('tres', 3_000)}\n\n`, `${paragraph('cuatro', 800)}\n\n`, paragraph('cinco', 800));
      const sections = expectWhole(text, 'manual.pdf', { pageStarts });
      expect(sections.map((s) => [s.pageFrom, s.pageTo])).toEqual([
        [1, 1],
        [3, 5],
      ]);
    });

    it('reads no Markdown heading in it', () => {
      expect(split('# 1\n\ntexto\n', 'a.pdf', { pageStarts: [0] })).toEqual([expect.objectContaining({ heading: null, pageFrom: 1, pageTo: 1 })]);
    });
  });

  describe('data files', () => {
    it('keeps a CSV row with quoted line ends whole, at most 200 rows a section', () => {
      const row = (i: number) => `${i},"primera\nsegunda, con ""comillas""\ntercera",x\n`;
      const text = `id,note,other\n${Array.from({ length: 450 }, (_, i) => row(i)).join('')}`;
      const sections = expectWhole(text, 'a.csv');
      expect(sections.length).toBeGreaterThanOrEqual(3);
      for (const s of sections) {
        expect((s.text.match(/"/g)?.length ?? 0) % 2).toBe(0);
        expect((s.text.match(/,x\n/g)?.length ?? 0)).toBeLessThanOrEqual(200);
      }
    });

    it('goes on after a quote that nobody closes', () => {
      expect(expectWhole(`a,"b\n${'c,d\n'.repeat(20_000)}`, 'a.csv').length).toBeGreaterThan(5);
    });

    it('splits JSON by its entries and names a long one', () => {
      const rows = Array.from({ length: 300 }, (_, i) => `    {"name": "fila_${i}", "note": "${'v'.repeat(60)}"}`);
      const text = `{\n  "pedidos": [\n${rows.join(',\n')}\n  ],\n  "clientes": [1]\n}\n`;
      const sections = expectWhole(text, 'a.json');
      expect(sections.length).toBeGreaterThan(3);
      expect(sections.filter((s) => s.heading === 'pedidos').length).toBeGreaterThan(2);
    });

    it('reads lines of JSON, and text that is no JSON', () => {
      expectWhole('{"a":1}\n'.repeat(3_000), 'a.json');
      expectWhole('not json at all, {\n'.repeat(500), 'a.json');
      expectWhole('{"a": "never closed', 'a.json');
    });

    it('splits YAML by its top entries and keeps comments with the entry after them', () => {
      const entry = (i: number) => `# sobre ${i}\nt${i}:\n  note: ${'v'.repeat(200)}\n`;
      const sections = expectWhole(Array.from({ length: 60 }, (_, i) => entry(i)).join(''), 'a.yaml');
      expect(sections.length).toBeGreaterThan(1);
      expect(sections.every((s) => s.text.startsWith('# sobre'))).toBe(true);
    });

    it('splits SQL after the end of a statement', () => {
      const text = 'select *\nfrom pedidos\nwhere id = 1;\n'.repeat(500);
      const sections = expectWhole(text, 'a.sql', { kind: 'sql' });
      expect(sections.length).toBeGreaterThan(1);
      expect(sections.every((s) => s.text.startsWith('select') && s.text.trimEnd().endsWith(';'))).toBe(true);
    });
  });

  it('property: sections of any mix of pieces are the whole text', () => {
    const pieces = ['# T\n', '## s\n', '\n', '\r\n', 'word ', '"', ',', '{', '}', '[', ']', ':', '- ', '  ', '|', '```\n', '---\n', ';\n', 'ñ😀', 'a'.repeat(700), 'l\n'.repeat(400), '\\'];
    // The same texts on every run
    let seed = 1338;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 200; run++) {
      const text = Array.from({ length: next(run < 190 ? 150 : 2_000) + 1 }, () => pieces[next(pieces.length)]).join('');
      for (const title of ['a.md', 'a.csv', 'a.json', 'a.yaml', 'a.txt']) {
        const sections = split(text, title);
        expect(sections.map((s) => s.text).join('')).toBe(text.trim() === '' ? '' : text);
      }
    }
  });

  // A shape, not a speed: four times the text is about four times the work, never sixteen
  it('takes time that grows with the length of the text', () => {
    const time = (title: string, unit: string, copies: number) => {
      const text = unit.repeat(copies);
      const started = performance.now();
      expectWhole(text, title);
      return performance.now() - started;
    };
    for (const [title, unit] of [
      ['a.md', '## h\n\ntexto de una fila\n\n'],
      ['a.txt', 'sin lineas vacias\n'],
      ['a.csv', '1,"a\nb"\n'],
      ['a.json', '{"a":1}\n'],
      ['a.yaml', 'k:\n  v: 1\n'],
    ]) {
      const small = time(title, unit, 10_000);
      expect(time(title, unit, 40_000)).toBeLessThan(small * 12 + 1_000);
    }
  }, 60_000);
});
