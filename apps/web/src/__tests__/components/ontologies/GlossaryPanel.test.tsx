import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../../services/businessOntology', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/businessOntology')>();
  return { ...actual, listConcepts: vi.fn(), getConcept: vi.fn() };
});

import { render } from '../../utils/test-utils';
import { getConcept, listConcepts } from '../../../services/businessOntology';
import type { ConceptDetail, ConceptListRow } from '../../../services/businessOntology';
import { GlossaryPanel, GLOSSARY_PAGE_SIZE } from '../../../components/ontologies/business/GlossaryPanel';
import { largeList } from '../../fixtures/largeBusinessOntology';

const LONG = `${'A field is an area that holds one or more reservoirs. '.repeat(3)}`.slice(0, 160);

function row(name: string, extra: Partial<ConceptListRow> = {}): ConceptListRow {
  return {
    name,
    type: 'entity',
    displayName: null,
    domain: 'Wells',
    kindOf: [],
    summary: `About ${name}`,
    linkCount: 1,
    attributeCount: 1,
    degree: 1,
    status: 'mapped',
    statusReason: null,
    calculated: false,
    ...extra,
  };
}

const rows = [
  row('Well', { synonyms: ['Borehole'] }),
  row('Field', { summary: LONG, synonyms: [] }),
  row('Asset', { domain: null, synonyms: [] }),
  row('UnitOfMeasure', { type: 'value', displayName: 'Unit of measure', synonyms: [] }),
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listConcepts).mockImplementation(async (_id, query) => {
    const items = rows.filter((r) => !query.q || (r.displayName ?? r.name).toLowerCase().includes(query.q.toLowerCase()));
    return { items, total: items.length, page: 1, pageSize: 100, totalPages: 1 };
  });
});

describe('GlossaryPanel', () => {
  it('lists concepts alphabetically under letters, with other names, domain and type', async () => {
    render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={vi.fn()} />);
    await screen.findByRole('article', { name: 'Well' });
    const titles = screen.getAllByRole('article').map((a) => a.getAttribute('aria-label'));
    expect(titles).toEqual(['Asset', 'Field', 'Unit of measure', 'Well']);
    expect(screen.getByRole('region', { name: 'Letter W' })).toBeInTheDocument();
    expect(screen.getByText('Also called: Borehole')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Asset' })).getByText('Unassigned')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Unit of measure' })).getByText('Value type')).toBeInTheDocument();
    // Letters without entries are disabled in the index.
    expect(screen.getByRole('button', { name: 'Letter B' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Letter F' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
  });

  describe('domain text of an entry (#1133)', () => {
    async function renderEntry(entry: ConceptListRow) {
      vi.mocked(listConcepts).mockResolvedValue({ items: [entry], total: 1, page: 1, pageSize: 100, totalPages: 1 });
      render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={vi.fn()} />);
      return screen.findByRole('article', { name: entry.name });
    }

    it('shows no domain text for a value type with no domain', async () => {
      const entry = await renderEntry(row('Depth', { type: 'value', domain: null }));
      expect(within(entry).getByText('Value type')).toBeInTheDocument();
      expect(within(entry).queryByText('Unassigned')).not.toBeInTheDocument();
    });

    it('shows the domain of a value type that has one', async () => {
      const entry = await renderEntry(row('Depth', { type: 'value', domain: 'Drilling' }));
      expect(within(entry).getByText('Value type')).toBeInTheDocument();
      expect(within(entry).getByText('Drilling')).toBeInTheDocument();
    });

    it.each([
      ['Drilling', 'Drilling'],
      [null, 'Unassigned'],
    ])('shows the domain or "Unassigned" for an entity concept (domain %s)', async (domain, text) => {
      const entry = await renderEntry(row('Rig', { domain }));
      expect(within(entry).getByText(text)).toBeInTheDocument();
    });
  });

  it('expands a long description by loading the concept', async () => {
    const full = `${LONG} It is licensed by the regulator and split into leases.`;
    vi.mocked(getConcept).mockResolvedValue({ name: 'Field', synonyms: ['Oilfield'], document: { description: full } } as unknown as ConceptDetail);
    render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={vi.fn()} />);
    const field = await screen.findByRole('article', { name: 'Field' });
    fireEvent.click(within(field).getByRole('button', { name: 'Read more' }));
    expect(await within(field).findByText(full)).toBeInTheDocument();
    expect(within(field).getByText('Also called: Oilfield')).toBeInTheDocument();
    expect(getConcept).toHaveBeenCalledWith('o1', 'Field');
    expect(within(field).getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('searches through the URL and reads every page of a large ontology', async () => {
    // One domain of the generated ontology: 250 concepts, three pages of 100.
    vi.mocked(listConcepts).mockImplementation(async (_id, query) => largeList({ ...query, domain: 'Wells' }));
    const onSearch = vi.fn();
    render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={onSearch} />);
    await screen.findByText('250 concepts');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(250), { timeout: 10000 });
    expect(listConcepts).toHaveBeenCalledTimes(Math.ceil(250 / GLOSSARY_PAGE_SIZE));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the glossary' }), { target: { value: 'Concept 01' } });
    await waitFor(() => expect(onSearch).toHaveBeenCalledWith('Concept 01'));
  }, 20000);

  it('says of how many concepts the list is when the model is above the safety limit (#699)', async () => {
    // `total` counts the loaded part only; the true size is in `layerTotals`.
    vi.mocked(listConcepts).mockImplementation(async (_id, query) => ({
      items: query.q ? rows.slice(0, 1) : rows,
      total: query.q ? 1 : 100000,
      page: 1,
      pageSize: 100,
      totalPages: 1,
      layerTruncated: true,
      layerTotals: { concepts: 142000, entityConcepts: 2000, relationships: 80000 },
    }));
    const { rerender } = render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={vi.fn()} />);
    expect(await screen.findByText('100,000 of 142,000 concepts')).toBeInTheDocument();
    expect(screen.getAllByTestId('layer-notice')).toHaveLength(1);
    expect(screen.getByTestId('layer-notice')).toHaveTextContent('It has 142,000 concepts');
    // A search counts its matches in the loaded part: no "of".
    rerender(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="well" onSearch={vi.fn()} />);
    expect(await screen.findByText('1 concept')).toBeInTheDocument();
    expect(screen.getByTestId('layer-notice')).toBeInTheDocument();
  });

  it('shows no notice when the whole model is loaded', async () => {
    render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="" onSearch={vi.fn()} />);
    expect(await screen.findByText('4 concepts')).toBeInTheDocument();
    expect(screen.queryByTestId('layer-notice')).not.toBeInTheDocument();
  });

  it('shows an empty state when nothing matches', async () => {
    render(<GlossaryPanel ontologyId="o1" ontologyName="Upstream" q="zzz" onSearch={vi.fn()} />);
    expect(await screen.findByText('No concept matches')).toBeInTheDocument();
  });
});
