/** The Domains sheet laid over a layer (OSD.5, #1293). */
import { validateBusinessModel } from '../../business-validator';
import { conceptDomain, listedDomains } from '../../business-domains';
import type { ConceptDocument, OntologyDocument } from '../../business.types';
import { ontologyReport } from '../ontology-report';
import { dataLinkReport } from '../../data-links';
import { renamedDomainsOf } from '../ontology-overlay';
import { body, composed, layerOf, newRow, overlay, sheetsOf, type Sheets } from './fixtures';

const LIST = [{ name: 'Empty', description: 'Nothing yet.' }, { name: 'Sale', description: 'What we sell.' }, { name: 'Stock' }];

/** Sale (listed, described), Stock (listed), Empty (no concept), people (named only), Codes (a value type only), and none. */
function layer() {
  const docs = composed(
    body('Order', { domain: 'Sale' }),
    body('Offer', { domain: 'Sale' }),
    body('Item', { domain: 'Stock' }),
    body('Worker', { domain: 'people' }),
    body('Loose'),
  );
  docs.ontology.concepts.push({ name: 'Code', type: 'ValueType', extends: ['String'], annotations: { 'knecta:domain': 'Codes' } } as ConceptDocument);
  docs.ontology.annotations = { 'knecta:domains': LIST };
  return layerOf(docs);
}

const rowOf = (sheets: Sheets, name: string) => sheets.domains.find((r) => r.cells.domain === name)!;
const without = (sheets: Sheets, name: string) => {
  sheets.domains = sheets.domains.filter((r) => r.cells.domain !== name);
};
const listed = (document: OntologyDocument) => listedDomains(document).map((d) => [d.name, d.description ?? null]);
const domainOf = (document: OntologyDocument, name: string) => conceptDomain(document.concepts.find((c) => c.name === name)!);
const domainChanges = (changes: { kind: string; change: string; key: string; previousKey?: string; fields: string[] }[]) =>
  changes.filter((c) => c.kind === 'domain').map((c) => [c.change, c.key, c.previousKey ?? null, c.fields]);
const codes = (problems: { severity: string; code: string; row: number | null; column: string | null }[]) =>
  problems.map((p) => [p.severity, p.code, p.row, p.column]);

describe('a file that changes nothing', () => {
  it.each(['merge', 'replace'] as const)('in %s: no change, no problem and the stored document itself', async (mode) => {
    const stored = layer();
    const result = await overlay(stored, sheetsOf(stored), mode);

    expect(result.changes).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(result.ontology).toBe(stored.document);
  });
});

describe('a rename', () => {
  it('is named for change history: at most three, all counted, and nothing without one', () => {
    const change = (kind: string, change: string, title: string, previousTitle?: string) => ({ kind, change, title, previousTitle }) as any;
    const renames = ['a', 'b', 'c', 'd'].map((n) => change('domain', 'renamed', n.toUpperCase(), n));
    const others = [change('concept', 'renamed', 'Y', 'x'), change('domain', 'added', 'Z')];

    expect(renamedDomainsOf([...others, ...renames])).toEqual({
      total: 4,
      domains: [{ from: 'a', to: 'A' }, { from: 'b', to: 'B' }, { from: 'c', to: 'C' }],
    });
    expect(renamedDomainsOf(others)).toBeUndefined();
  });

  it.each(['merge', 'replace'] as const)('in %s: the entry and every concept follow, as one rename', async (mode) => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Selling';

    const result = await overlay(stored, sheets, mode);

    expect(result.problems).toEqual([]);
    expect(domainChanges(result.changes)).toEqual([['renamed', 'Selling', 'Sale', ['Domain']]]);
    expect(renamedDomainsOf(result.changes)).toEqual({ total: 1, domains: [{ from: 'Sale', to: 'Selling' }] });
    expect(result.changes).toHaveLength(1);
    expect(listed(result.ontology)).toContainEqual(['Selling', 'What we sell.']);
    expect(listed(result.ontology).map(([n]) => n)).not.toContain('Sale');
    expect([domainOf(result.ontology, 'Order'), domainOf(result.ontology, 'Offer')]).toEqual(['Selling', 'Selling']);
    const { problems } = await validateBusinessModel({ ontology: result.ontology } as any, 'yielding');
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });

  it('reaches a value type, and a domain that was only named', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Codes').cells.domain = 'Numbers';
    rowOf(sheets, 'people').cells.domain = 'People';

    const result = await overlay(stored, sheets);

    expect(domainOf(result.ontology, 'Code')).toBe('Numbers');
    expect(domainOf(result.ontology, 'Worker')).toBe('People');
    expect(domainChanges(result.changes).map((c) => c.slice(0, 3))).toEqual([
      ['renamed', 'Numbers', 'Codes'],
      ['renamed', 'People', 'people'],
    ]);
  });

  it.each(['Sale', 'Selling', 'selling'])('takes a Concepts cell that says %s as no change', async (cell) => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Selling';
    sheets.concepts.find((r) => r.cells.concept === 'Order')!.cells.domain = cell;

    const result = await overlay(stored, sheets);

    expect(result.changes.filter((c) => c.kind === 'concept')).toEqual([]);
    expect(domainOf(result.ontology, 'Order')).toBe('Selling');
  });

  it('moves a concept that a cell puts in the old name of a renamed domain, and a new one', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Selling';
    sheets.concepts.find((r) => r.cells.concept === 'Loose')!.cells.domain = 'Sale';
    sheets.concepts.push(newRow({ concept: 'Basket', domain: 'Sale' }, 40));

    const result = await overlay(stored, sheets);

    expect(domainOf(result.ontology, 'Loose')).toBe('Selling');
    expect(result.changes.find((c) => c.kind === 'concept' && c.change === 'added')).toMatchObject({ domain: 'Selling' });
    expect(listed(result.ontology).map(([n]) => n)).not.toContain('Sale');
  });

  it('leaves the old name to a new row that takes it', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Selling';
    sheets.domains.push(newRow({ domain: 'Sale', description: null }, 30));

    const result = await overlay(stored, sheets);

    expect(result.problems).toEqual([]);
    expect(domainOf(result.ontology, 'Order')).toBe('Selling');
    expect(domainChanges(result.changes).map((c) => c.slice(0, 2))).toEqual([
      ['renamed', 'Selling'],
      ['added', 'Sale'],
    ]);
  });

  it('onto the name of another domain merges the two, with a warning that names both', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'stock';

    const result = await overlay(stored, sheets);

    expect(codes(result.problems)).toEqual([['warning', 'DOMAINS_MERGED', rowOf(sheets, 'stock').row, 'Domain']]);
    expect(result.problems[0].message).toBe('“Stock” and “Sale” become one domain, “Stock”.');
    expect(domainOf(result.ontology, 'Order')).toBe('Stock');
    // The kept domain has no description of its own, so it takes the other one
    expect(listed(result.ontology)).toContainEqual(['Stock', 'What we sell.']);
    expect(domainChanges(result.changes).map((c) => c.slice(0, 3))).toContainEqual(['renamed', 'Stock', 'Sale']);
  });
});

describe('descriptions when domains become one', () => {
  const warnings = (result: { problems: { code: string; message: string }[] }) => result.problems.map((p) => [p.code, p.message]);

  it('keeps the first one there is when two are renamed to a new name', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'people').cells.domain = 'Commerce';
    rowOf(sheets, 'Sale').cells.domain = 'Commerce';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['Commerce', 'What we sell.']);
    expect(warnings(result)).toEqual([['DOMAINS_MERGED', '“Sale” and “people” become one domain, “Commerce”.']]);
  });

  it('keeps it when two are renamed onto a domain without one', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'people').cells.domain = 'Stock';
    rowOf(sheets, 'Sale').cells.domain = 'Stock';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['Stock', 'What we sell.']);
  });

  it('names the domain whose stored description has to be dropped', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Empty';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['Empty', 'Nothing yet.']);
    expect(warnings(result)).toEqual([['DOMAINS_MERGED', '“Empty” and “Sale” become one domain, “Empty”. A description of “Sale” is not kept.']]);
  });

  it.each([
    ['onto a described domain', 'Empty', 'Sale'],
    ['on the second of two renamed rows', 'Commerce', 'people'],
  ])('lets the description typed in the file win, %s', async (_name, target, edited) => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    const rows = { Sale: rowOf(sheets, 'Sale'), people: rowOf(sheets, 'people') };
    rows.Sale.cells.domain = target;
    if (edited === 'people') rows.people.cells.domain = target;
    rows[edited as keyof typeof rows].cells.description = 'Typed now.';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual([target, 'Typed now.']);
    expect(result.problems[0].message).toContain('is not kept.');
    const told = result.changes.filter((c) => c.kind === 'domain' && c.fields.includes('Description'));
    expect(told).toHaveLength(1);
  });

  it('warns when two typed descriptions conflict, and keeps the first', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    Object.assign(rowOf(sheets, 'Stock').cells, { domain: 'Commerce', description: 'First.' });
    Object.assign(rowOf(sheets, 'people').cells, { domain: 'Commerce', description: 'Second.' });

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['Commerce', 'First.']);
    expect(result.problems[0].message).toContain('A description of “people” is not kept.');
  });
});

describe('what a merge or a rename reports', () => {
  it('does not say the description changed for a plain rename onto a described domain', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'people').cells.domain = 'Sale';

    const result = await overlay(stored, sheets);

    expect(domainChanges(result.changes)).toEqual([['renamed', 'Sale', 'people', ['Domain']]]);
  });

  it('tells two sources of one name apart by their old names', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'people').cells.domain = 'Commerce';
    rowOf(sheets, 'Sale').cells.domain = 'Commerce';

    const result = await overlay(stored, sheets);

    expect(domainChanges(result.changes).map((c) => c.slice(0, 4))).toEqual([
      ['renamed', 'Commerce', 'Sale', ['Domain']],
      ['renamed', 'Commerce', 'people', ['Domain']],
    ]);
  });
});

describe('a new row', () => {
  it('with a new name makes a domain', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    sheets.domains.push(newRow({ domain: ' Field   work ', description: 'Outside.' }, 30));

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['Field work', 'Outside.']);
    expect(domainChanges(result.changes)).toEqual([['added', 'Field work', null, []]]);
    expect(result.changes[0]).toMatchObject({ description: 'Outside.', row: 30, sheet: 'Domains' });
  });

  it('with an existing name in other letters is that domain', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    without(sheets, 'Sale');
    sheets.domains.push(newRow({ domain: 'SALE', description: 'Everything sold.' }, 30));

    const result = await overlay(stored, sheets, 'replace');

    expect(domainChanges(result.changes)).toEqual([['changed', 'Sale', null, ['Description']]]);
    expect(domainOf(result.ontology, 'Order')).toBe('Sale');
  });

  it('is told from a concept cell when the Domains sheet does not name the domain', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    const loose = sheets.concepts.find((r) => r.cells.concept === 'Loose')!;
    loose.cells.domain = 'Fresh';

    const result = await overlay(stored, sheets);

    expect(result.changes.find((c) => c.kind === 'domain')).toMatchObject({ change: 'added', key: 'Fresh', sheet: 'Concepts', row: loose.row });
  });
});

describe('a description', () => {
  it.each([
    ['changed', 'Goods.', 'Goods.'],
    ['emptied', null, null],
  ])('%s', async (_name, cell, expected) => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.description = cell;

    const result = await overlay(stored, sheets);

    expect(domainChanges(result.changes)).toEqual([['changed', 'Sale', null, ['Description']]]);
    expect(listed(result.ontology)).toContainEqual(['Sale', expected]);
  });

  it('lists a domain that was only named, so that it has a place for it', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'people').cells.description = 'Who works here.';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology)).toContainEqual(['people', 'Who works here.']);
  });
});

describe('a row that is gone', () => {
  it('in Merge changes nothing', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    without(sheets, 'Empty');
    without(sheets, 'Sale');

    const result = await overlay(stored, sheets);

    expect(result.changes).toEqual([]);
    expect(result.ontology).toBe(stored.document);
  });

  it('in Replace removes the domain', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    without(sheets, 'Empty');

    const result = await overlay(stored, sheets, 'replace');

    expect(domainChanges(result.changes)).toEqual([['removed', 'Empty', null, []]]);
    expect(listed(result.ontology).map(([n]) => n)).toEqual(['Sale', 'Stock']);
  });

  it('in Replace keeps a domain that a Concepts row still names', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    without(sheets, 'Sale');

    const result = await overlay(stored, sheets, 'replace');

    expect(result.changes).toEqual([]);
    expect(listed(result.ontology)).toContainEqual(['Sale', 'What we sell.']);
  });

  it('in Replace removes it once no Concepts row names it', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    without(sheets, 'Sale');
    for (const row of sheets.concepts) if (row.cells.domain === 'Sale') row.cells.domain = 'Stock';

    const result = await overlay(stored, sheets, 'replace');

    expect(domainChanges(result.changes)).toEqual([['removed', 'Sale', null, []]]);
    expect(result.changes.filter((c) => c.kind === 'concept')).toHaveLength(2);
  });

  it('keeps a domain whose last concept leaves through the file', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    sheets.concepts.find((r) => r.cells.concept === 'Worker')!.cells.domain = 'Stock';

    const result = await overlay(stored, sheets);

    expect(listed(result.ontology).map(([n]) => n)).toContain('people');
    expect(domainChanges(result.changes)).toEqual([]);
  });
});

describe('a sheet without rows', () => {
  it('in Replace removes the domains that no concept names, and is not SHEET_EMPTY', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    sheets.domains = [];

    const result = await overlay(stored, sheets, 'replace');

    expect(result.problems).toEqual([]);
    expect(domainChanges(result.changes)).toEqual([['removed', 'Empty', null, []]]);
  });

  it('in Merge changes nothing', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    sheets.domains = [];

    expect((await overlay(stored, sheets)).changes).toEqual([]);
  });
});

describe('a file made before there was a Domains sheet', () => {
  it.each(['merge', 'replace'] as const)('in %s: changes no listed domain', async (mode) => {
    const stored = layer();
    const sheets = sheetsOf(stored) as Partial<Sheets> as Sheets;
    delete (sheets as Partial<Sheets>).domains;

    const result = await overlay(stored, sheets, mode);

    expect(result.changes).toEqual([]);
    expect(result.ontology).toBe(stored.document);
  });

  it('keeps every listed domain when its concepts move or go', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored) as Partial<Sheets> as Sheets;
    delete (sheets as Partial<Sheets>).domains;
    sheets.concepts = sheets.concepts.filter((r) => r.cells.concept !== 'Item');

    const result = await overlay(stored, sheets, 'replace');

    expect(listed(result.ontology).map(([n]) => n)).toEqual(expect.arrayContaining(['Empty', 'Sale', 'Stock']));
    expect(domainChanges(result.changes)).toEqual([]);
  });
});

describe('problems of the sheet', () => {
  it.each([
    ['an empty name', null, 'DOMAIN_NAME_INVALID', 'Domain is missing'],
    ['the reserved name', 'unassigned', 'DOMAIN_NAME_INVALID', 'A domain cannot be called “Unassigned”.'],
    ['a long name', 'x'.repeat(61), 'NAME_TOO_LONG', 'A domain name has at most 60 characters.'],
  ])('refuses %s', async (_name, cell, code, message) => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    const row = rowOf(sheets, 'Sale');
    row.cells.domain = cell;

    const result = await overlay(stored, sheets, 'replace');

    expect(codes(result.problems)).toEqual([['error', code, row.row, 'Domain']]);
    expect(result.problems[0]).toMatchObject({ sheet: 'Domains', message });
    expect(listed(result.ontology).map(([n]) => n)).toContain('Sale');
  });

  it('refuses a description over 1,000 characters', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.description = 'x'.repeat(1001);

    const result = await overlay(stored, sheets);

    expect(codes(result.problems)).toEqual([['error', 'NAME_TOO_LONG', rowOf(sheets, 'Sale').row, 'Description']]);
  });

  it('refuses a name that is there twice', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    sheets.domains.push(newRow({ domain: 'sale', description: null }, 30));

    const result = await overlay(stored, sheets);

    expect(codes(result.problems)).toEqual([['error', 'NAME_DUPLICATE', 30, 'Domain']]);
    expect(result.problems[0].message).toBe('Domain is there twice');
  });
});

describe('the report', () => {
  it('counts the domains and lists their changes', async () => {
    const stored = layer();
    const sheets = sheetsOf(stored);
    rowOf(sheets, 'Sale').cells.domain = 'Selling';
    sheets.domains.push(newRow({ domain: 'Field', description: null }, 30));

    const report = ontologyReport({
      mode: 'merge',
      file: { name: 'a.xlsx', exportedAt: null, version: null, sameSubject: true, rows: 1 },
      foreign: false,
      overlay: await overlay(stored, sheets),
      problems: [],
      since: { outdated: {} as never, touches: (c) => c.kind === 'domain' },
      dataLinks: dataLinkReport({ file: null, here: null, links: [] }),
      losingData: [],
    });

    expect(report.counts.domain).toEqual({ added: 1, changed: 0, renamed: 1, removed: 0, unchanged: 4 });
    expect(report.changes.map((c) => [c.kind, c.changedSince])).toEqual([
      ['domain', true],
      ['domain', true],
    ]);
  });
});
