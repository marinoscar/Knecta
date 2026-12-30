/**
 * Component check of the sections of context files (#1338, spec sections 3.4
 * and 3.5): fixed documents, and the tables that a person says each section is
 * about. Code only: no database, no warehouse, no model. The figures are
 * precision and recall over the pairs of a section and a table; what the
 * matching gets wrong is part of them, and `baseline.ts` pins them.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { extname, join } from 'path';
import { DocumentProcess } from '../../src/common/documents/document-process';
import { matchSections, type SectionVocabulary } from '../../src/semantic-models/context/sections/match-sections';
import { splitSections, type SectionDraft, type SectionSource } from '../../src/semantic-models/context/sections/split-sections';
import { pdfOf } from '../helpers/pdf.fixture';
import { SECTION_MATCHING_BASELINE } from './baseline';
import { printTable } from './print-table';

interface Expected {
  document: string;
  sections: Array<{ heading: string | null; pages?: [number, number]; tables: string[] }>;
}

const file = (name: string) => readFileSync(join(__dirname, 'section-matching', name), 'utf8');
const vocabulary: SectionVocabulary = JSON.parse(file('tables.json'));
const expected: Expected[] = JSON.parse(file('expected.json'));

/** The manual is a PDF built here from its pages, and read as an upload is. */
async function sourceOf(name: string): Promise<SectionSource> {
  if (extname(name) !== '.pdf') return { kind: extname(name) === '.sql' ? 'sql' : 'file', title: name, text: file(name), pageStarts: null };
  const pages: string[][] = JSON.parse(file(`${name}.json`));
  const folder = mkdtempSync(join(tmpdir(), 'section-matching-'));
  try {
    const path = join(folder, name);
    writeFileSync(path, pdfOf(pages.map((lines) => (lines.length > 0 ? lines : null))));
    const { text, pageStarts } = await new DocumentProcess().read({ path, format: 'pdf', limits: { maxPages: 100 } });
    return { kind: 'file', title: name, text, pageStarts };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// The PDF is read in a process of its own
jest.setTimeout(120_000);

describe('sections of fixed documents', () => {
  const rows: Array<Array<string | number>> = [];
  const count = { sections: 0, rightSections: 0, expected: 0, found: 0, right: 0 };

  it.each(expected.map((e) => [e.document, e] as const))('%s', async (name, { sections: wanted }) => {
    const source = await sourceOf(name);
    const sections: SectionDraft[] = [...splitSections(source)];
    const matches = matchSections(sections, vocabulary);

    expect(sections.map((s) => s.text).join('')).toBe(source.text);
    expect(sections.map(({ heading, pageFrom, pageTo }) => ({ heading, pages: pageFrom && [pageFrom, pageTo] }))).toEqual(
      wanted.map(({ heading, pages }) => ({ heading, pages: pages ?? null })),
    );
    wanted.forEach(({ heading, pages, tables }, i) => {
      const found = [...new Set(matches[i].targets.map((t) => `${t.schema}.${t.table}`))].sort();
      const right = found.filter((t) => tables.includes(t)).length;
      const same = right === found.length && right === tables.length;
      count.sections += 1;
      count.rightSections += same ? 1 : 0;
      count.expected += tables.length;
      count.found += found.length;
      count.right += right;
      const where = heading ?? (pages ? `pages ${pages.join('-')}` : `section ${i + 1}`);
      rows.push([name, where, [...tables].sort().join(', ') || 'general', found.join(', ') || 'general', same ? 'yes' : 'NO']);
    });
  });

  it('sends the sections to the right tables as often as before', () => {
    const percent = (part: number, of: number) => `${((100 * part) / of).toFixed(1)}%`;
    printTable('Sections and their tables: expected against found', ['document', 'section', 'expected', 'found', 'same'], rows);
    printTable(
      'Sections that went to the right tables',
      ['figure', 'value'],
      [
        ['sections right', `${count.rightSections} of ${count.sections}`],
        ['precision', `${count.right} of ${count.found} (${percent(count.right, count.found)})`],
        ['recall', `${count.right} of ${count.expected} (${percent(count.right, count.expected)})`],
      ],
    );
    expect(count).toEqual(SECTION_MATCHING_BASELINE);
  });
});
