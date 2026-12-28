import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';

// CodeMirror measures text, which jsdom cannot: render the YAML as text.
vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ConceptDrawer, type ConceptDrawerProps } from '../../../components/ontologies/business/ConceptDrawer';
import type { ConceptTab } from '../../../components/ontologies/business/conceptDetailModel';
import type { ConceptDetail } from '../../../services/businessOntology';
import { LONG_6000, contractDetail, contractMapping, valueTypeDetails, weatherDetail, weatherMapping, wellDetail, wellMapping } from '../../fixtures/conceptDetail';

const concepts: Record<string, Partial<ConceptDetail>> = { Well: wellDetail, WeatherReading: weatherDetail, SupplierContract: contractDetail, ...valueTypeDetails };
const mappings = { Well: wellMapping, WeatherReading: weatherMapping, SupplierContract: contractMapping } as Record<string, unknown>;

beforeEach(() => {
  server.use(
    http.get('*/api/ontologies/:id/business/concepts/:name/mapping', ({ params }) => HttpResponse.json({ data: mappings[String(params.name)] })),
    http.get('*/api/ontologies/:id/business/concepts/:name', ({ params }) => {
      const c = concepts[String(params.name)];
      return c ? HttpResponse.json({ data: c }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
  );
});

type Props = Partial<ConceptDrawerProps> & { initialTab?: ConceptTab; initialConcept?: string | null };

/** The drawer with its tab and concept held in state, as the panel holds them in the URL. */
function Harness({ initialTab = 'overview', initialConcept = 'Well', ...rest }: Props) {
  const [tab, setTab] = useState<ConceptTab>(initialTab);
  const [concept, setConcept] = useState<string | null>(initialConcept);
  return (
    <>
      <button type="button" onClick={() => setConcept('Well')}>
        Open Well card
      </button>
      <ConceptDrawer
        ontologyId="onto-1"
        conceptName={concept}
        tab={tab}
        onTabChange={setTab}
        onClose={() => setConcept(null)}
        canWrite
        {...rest}
      />
    </>
  );
}

async function renderDrawer(props: Props = {}) {
  const user = userEvent.setup();
  render(<Harness {...props} />);
  const drawer = await screen.findByTestId('concept-drawer');
  await within(drawer).findByTestId('concept-summary');
  return { user, drawer };
}

describe('ConceptDrawer header', () => {
  it('shows the Concept chip, name, domain, counts and data status', async () => {
    const { drawer } = await renderDrawer();
    expect(within(drawer).getByText('Concept')).toBeInTheDocument();
    expect(within(drawer).getByRole('heading', { name: 'Well' })).toBeInTheDocument();
    const summary = within(drawer).getByTestId('concept-summary');
    expect(summary).toHaveTextContent('Domain: Wells');
    expect(summary).toHaveTextContent('5 attributes · 3 relationships');
    expect(summary).toHaveTextContent('Partly mapped');
    expect(within(drawer).getByRole('tab', { name: 'Attributes · 5' })).toBeInTheDocument();
    expect(within(drawer).getByRole('tab', { name: 'Relationships · 4' })).toBeInTheDocument();
    expect(within(drawer).getByRole('tab', { name: 'Rules · 4' })).toBeInTheDocument();
  });

  it('shows Edit YAML with ontologies:write and opens the YAML tab', async () => {
    const { user, drawer } = await renderDrawer();
    const edit = within(drawer).getAllByRole('button', { name: 'Edit YAML' })[0];
    await user.click(edit);
    expect(within(drawer).getByRole('tab', { name: 'YAML' })).toHaveAttribute('aria-selected', 'true');
    // BO.11: the tab opens on the checked editor; nothing is edited yet, so Save waits.
    expect(within(drawer).getByText('Editing YAML')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
  });

  it('links to the history of the concept, for a Viewer too (#1176)', async () => {
    const { drawer } = await renderDrawer({ canWrite: false });
    expect(within(drawer).getByRole('link', { name: 'History of this concept' })).toHaveAttribute('href', '/ontologies/onto-1/concepts/Well/history');
  });

  it('keeps the person on the page while YAML is edited', async () => {
    const { user, drawer } = await renderDrawer();
    await user.click(within(drawer).getAllByRole('button', { name: 'Edit YAML' })[0]);
    expect(within(drawer).getByRole('link', { name: 'History of this concept' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('a Viewer sees no Edit button', async () => {
    const { drawer } = await renderDrawer({ canWrite: false });
    expect(within(drawer).queryByRole('button', { name: 'Edit YAML' })).not.toBeInTheDocument();
    expect(within(drawer).getAllByRole('button', { name: /Download/ }).length).toBeGreaterThan(0);
  });

  it('the Download menu says which semantic model file the mapping names (#766)', async () => {
    const { user, drawer } = await renderDrawer({ onDownload: vi.fn() });
    await user.click(within(drawer).getAllByRole('button', { name: /Download/ })[0]);
    const mapping = await screen.findByRole('menuitem', { name: /^Mapping/ });
    expect(mapping).toHaveAccessibleDescription(/names the Ossie 0\.3 export of the semantic model/);
  });

  it('Escape closes the drawer and focus returns to what opened it', async () => {
    const user = userEvent.setup();
    render(<Harness initialConcept={null} />);
    const opener = screen.getByRole('button', { name: 'Open Well card' });
    opener.focus();
    await user.click(opener);
    await screen.findByTestId('concept-summary');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Well' })).toHaveFocus());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('concept-summary')).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
  });

  it('shows a long name whole: it wraps, and the actions may go under it (#1256)', async () => {
    const { drawer } = await renderDrawer({ initialConcept: 'SupplierContract', onEdit: vi.fn() });
    const heading = within(drawer).getByRole('heading', { name: 'Supplier contract' });
    expect(heading).not.toHaveStyle({ whiteSpace: 'nowrap' });
    expect(heading).not.toHaveStyle({ textOverflow: 'ellipsis' });
    const header = within(drawer).getByTestId('concept-header');
    expect(header).toHaveStyle({ flexWrap: 'wrap' });
    // Each action once, in the order of before, which is also the keyboard order.
    expect(within(header).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Edit', 'Edit YAML', 'Download', 'Close concept details']);
  });

  it('the close button calls onClose', async () => {
    const onClose = vi.fn();
    const { user, drawer } = await renderDrawer({ onClose });
    await user.click(within(drawer).getByRole('button', { name: 'Close concept details' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('ConceptDrawer Overview', () => {
  it('shows the facts grid, the first four attributes, the first two rules and KPIs', async () => {
    const onOpenConcept = vi.fn();
    const { user, drawer } = await renderDrawer({ kpis: ['Number of wells', 'Well uptime'], onOpenConcept });
    const facts = within(drawer).getByLabelText('Facts');
    expect(facts).toHaveTextContent('Well');
    expect(facts).toHaveTextContent('borehole, producer');
    expect(facts).toHaveTextContent('osdu:Well');
    // SMQ.21: with ontologies:write (the default here) the Domain fact is a picker holding the domain.
    expect(within(facts).getByRole('combobox', { name: 'Domain of Well' })).toHaveValue('Wells');
    await waitFor(() => expect(facts).toHaveTextContent('Unique well identifier'));

    expect(within(drawer).getByText('Attributes · 4 of 5')).toBeInTheDocument();
    expect(within(drawer).getByText('View all 5 attributes →')).toBeInTheDocument();
    expect(within(drawer).getByText('Rules · 2 of 4')).toBeInTheDocument();
    expect(within(drawer).getAllByText('Must hold')).toHaveLength(2);
    expect(within(drawer).getByText('KPIs · 2 · from the semantic model')).toBeInTheDocument();
    expect(within(drawer).getByText('Number of wells')).toBeInTheDocument();

    // "A kind of" is a link that recentres the graph.
    await user.click(within(facts).getByRole('button', { name: 'Asset' }));
    expect(onOpenConcept).toHaveBeenCalledWith('Asset');
  });

  it('clamps a 6,000-character description, expands it to scroll in place, and collapses it', async () => {
    const { user, drawer } = await renderDrawer({ initialConcept: 'WeatherReading' });
    expect(LONG_6000).toHaveLength(6000);
    const description = within(drawer).getByTestId('concept-description');
    expect(description).toHaveAttribute('data-expanded', 'false');
    expect(description).toHaveStyle({ overflow: 'hidden', WebkitLineClamp: '4' });

    await user.click(within(drawer).getByRole('button', { name: 'Show full description' }));
    expect(description).toHaveAttribute('data-expanded', 'true');
    expect(description).toHaveStyle({ maxHeight: '320px', overflowY: 'auto' });
    expect(description.querySelectorAll('p').length).toBeGreaterThan(1);
    // The controls below it are still there.
    expect(within(drawer).getByLabelText('Facts')).toBeInTheDocument();

    await user.click(within(drawer).getByRole('button', { name: 'Show less' }));
    expect(description).toHaveAttribute('data-expanded', 'false');
    expect(within(drawer).getByRole('button', { name: 'Show full description' })).toBeInTheDocument();
  });

  it('does not offer to expand a short description', async () => {
    const { drawer } = await renderDrawer();
    expect(within(drawer).queryByRole('button', { name: 'Show full description' })).not.toBeInTheDocument();
  });
});

describe('ConceptDrawer Attributes', () => {
  it('lists attributes with kind of value, reads-as sentence and how many; a flag is yes or no', async () => {
    const { drawer } = await renderDrawer({ initialTab: 'attributes' });
    const table = await within(drawer).findByRole('table', { name: 'Attributes' });
    await waitFor(() => expect(table).toHaveTextContent('Unique well identifier'));
    const row = (text: string) => within(table).getByText(text).closest('tr') as HTMLElement;

    const uwi = row('Unique well identifier');
    expect(uwi).toHaveTextContent('uwi');
    expect(uwi).toHaveTextContent('Uwi · text');
    expect(uwi).toHaveTextContent('Well is identified by Unique well identifier');
    expect(uwi).toHaveTextContent('One each way');

    expect(row('Spud date')).toHaveTextContent('SpudDate · date');
    expect(row('Spud date')).toHaveTextContent('One per well');
    // No display name on the value type: the attribute name in words.
    expect(row('Status')).toHaveTextContent('WellStatus · text');
    // A built-in value type, no multiplicity.
    expect(row('Depth')).toHaveTextContent('number');
    expect(row('Depth')).toHaveTextContent('Many');

    const flag = row('Is offshore');
    expect(flag).toHaveTextContent('Yes or no');
    expect(flag).toHaveTextContent('Well is offshore');
    expect(flag).toHaveTextContent('No data yet');
  });
});

describe('ConceptDrawer Relationships', () => {
  it('groups its own and inherited relationships, with links that recentre the graph', async () => {
    const onOpenConcept = vi.fn();
    const { user, drawer } = await renderDrawer({ initialTab: 'relationships', onOpenConcept });
    const own = within(drawer).getByRole('list', { name: 'Its own relationships' });
    const inherited = within(drawer).getByRole('list', { name: 'Inherited relationships' });

    expect(own).toHaveTextContent('Well belongs to Field');
    expect(own).toHaveTextContent('Field has Well');
    expect(own).toHaveTextContent('Each well belongs to at most one field.');
    expect(own).toHaveTextContent('Sources disagree');
    // Calculated tag on the derived relationship, with its role name.
    const near = own.querySelector('[data-relationship="Well.neighbour_of"]') as HTMLElement;
    expect(within(near).getByText('Calculated')).toBeInTheDocument();
    expect(near).toHaveTextContent('(neighbour)');

    // Inherited: only links, with "from <parent>".
    expect(inherited).toHaveTextContent('Asset is owned by Company');
    expect(within(inherited).getByText('from Asset')).toBeInTheDocument();
    expect(inherited).not.toHaveTextContent('asset_code');

    await user.click(within(own).getAllByRole('button', { name: 'Field' })[0]);
    expect(onOpenConcept).toHaveBeenCalledWith('Field');

    // Other concepts that mention it, without its own subtypes.
    expect(within(drawer).getByText('Other concepts that mention it · 2')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'ProductionVolume' })).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'OffshoreWell' })).not.toBeInTheDocument();
  });

  it('explains a concept that is not connected, with its actions', async () => {
    const onFindSimilar = vi.fn();
    const { user, drawer } = await renderDrawer({ initialConcept: 'WeatherReading', initialTab: 'relationships', onFindSimilar });
    const note = within(drawer).getByRole('note', { name: 'Not connected to any other concept' });
    expect(note).toHaveTextContent('the Data Agent cannot combine it with other concepts');
    expect(within(note).getByRole('button', { name: 'Add a relationship in YAML' })).toBeInTheDocument();
    await user.click(within(note).getByRole('button', { name: 'See concepts with a similar attribute' }));
    expect(onFindSimilar).toHaveBeenCalledWith(expect.objectContaining({ name: 'WeatherReading' }));

    await user.click(within(note).getByRole('button', { name: 'Add a relationship in YAML' }));
    expect(within(drawer).getByRole('tab', { name: 'YAML' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows the not-connected notice on the Overview too, without the YAML action for a Viewer', async () => {
    const { drawer } = await renderDrawer({ initialConcept: 'WeatherReading', canWrite: false });
    const note = within(drawer).getByRole('note', { name: 'Not connected to any other concept' });
    expect(within(note).queryByRole('button', { name: 'Add a relationship in YAML' })).not.toBeInTheDocument();
    expect(within(drawer).getByText('Relationships to other concepts · 0')).toBeInTheDocument();
  });
});

describe('ConceptDrawer Rules', () => {
  it('lists every requires of the concept and its relationships, and how it is calculated', async () => {
    const { drawer } = await renderDrawer({ initialTab: 'rules' });
    expect(within(drawer).getByText(/not yet checked against the data/)).toBeInTheDocument();
    const rules = within(drawer).getByRole('list', { name: 'Rules' });
    expect(within(rules).getAllByRole('listitem')).toHaveLength(4);
    expect(within(rules).getAllByText('Must hold')).toHaveLength(4);
    expect(rules).toHaveTextContent('Well.spud_date <= Well.completion_date');
    expect(rules).toHaveTextContent('Rig.active = true');
    expect(rules).toHaveTextContent('On drilled_by');
    const calc = within(drawer).getByRole('list', { name: 'How it is calculated' });
    expect(calc).toHaveTextContent('distance(Well, neighbour) < 1km');
  });
});

describe('ConceptDrawer Data', () => {
  it('shows the summary, the mapping, each status with its reason, and the mapping YAML', async () => {
    const onOpenPhysical = vi.fn();
    const { user, drawer } = await renderDrawer({
      initialTab: 'data',
      mappingName: 'upstream_mapping',
      semanticModelName: 'upstream_warehouse',
      onOpenPhysical,
    });
    expect(within(drawer).getByText('4 of 5 attributes and 2 of 2 relationships have data.')).toBeInTheDocument();
    expect(within(drawer).getByText('upstream_mapping')).toBeInTheDocument();
    expect(within(drawer).getByText('upstream_warehouse')).toBeInTheDocument();

    const table = await within(drawer).findByRole('table', { name: 'Where it comes from' });
    await waitFor(() => expect(table).toHaveTextContent('well_master.spud_dt'));
    const row = (text: string | RegExp) => within(table).getByText(text).closest('tr') as HTMLElement;

    // The concept itself: identified by, and its own status and reason.
    const self = within(table).getAllByRole('row')[1];
    expect(self).toHaveTextContent('Well · identified by Unique well identifier');
    expect(self).toHaveTextContent('well_master.uwi');
    expect(self).toHaveTextContent('Partly mapped');
    expect(self).toHaveTextContent('Some of its attributes or relationships have no data.');

    expect(row('Unique well identifier')).toHaveTextContent('Mapped');
    expect(row('Spud date')).toHaveTextContent('The mapping names a field its dataset does not have.');
    expect(row('Depth')).toHaveTextContent('The mapping names a dataset the semantic model does not have.');
    expect(row('Is offshore')).toHaveTextContent('No data yet');
    expect(row('Is offshore')).toHaveTextContent('No mapping fills this in from the data.');
    expect(row('belongs to Field')).toHaveTextContent('well_master.field_id');
    const drilled = row('is drilled by Operator with Rig');
    expect(drilled).toHaveTextContent('drill_jobs.operator_id');
    expect(drilled).toHaveTextContent('drill_jobs.rig_id');
    expect(drilled).toHaveTextContent('Sources disagree');
    expect(drilled).toHaveTextContent('none is marked as the preferred source');
    expect(row('is near Well')).toHaveTextContent('Calculated');

    expect(await within(drawer).findByTestId('mapping-yaml')).toHaveTextContent('concept: Well');
    expect(within(drawer).getByRole('button', { name: 'Edit mapping' })).toBeEnabled();
    await user.click(within(drawer).getByRole('button', { name: 'Open in Physical view' }));
    expect(onOpenPhysical).toHaveBeenCalled();
  });

  it('says so when the concept has no data and no mapping', async () => {
    const { drawer } = await renderDrawer({ initialConcept: 'WeatherReading', initialTab: 'data', canWrite: false });
    expect(await within(drawer).findByText(/This concept has no mapping yet/)).toBeInTheDocument();
    const table = within(drawer).getByRole('table', { name: 'Where it comes from' });
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('No mapping says which records of the data are this concept.');
    expect(within(drawer).queryByRole('button', { name: 'Edit mapping' })).not.toBeInTheDocument();
  });

  describe('with nothing mapped (#1256)', () => {
    const names = (list: HTMLElement) => within(list).getAllByRole('listitem').map((li) => li.textContent);
    const show = async (over: Partial<ConceptDetail> = {}, mapping: unknown = contractMapping) => {
      server.use(
        http.get('*/api/ontologies/:id/business/concepts/SupplierContract/mapping', () => HttpResponse.json({ data: mapping })),
        http.get('*/api/ontologies/:id/business/concepts/SupplierContract', () => HttpResponse.json({ data: { ...contractDetail, ...over } })),
      );
      const { drawer } = await renderDrawer({ initialConcept: 'SupplierContract', initialTab: 'data', onOpenPhysical: vi.fn() });
      await waitFor(() => expect(within(drawer).queryByText('Loading the mapping...')).not.toBeInTheDocument());
      return within(drawer).getByRole('tabpanel');
    };

    it('says once that there is no data, and names each attribute and relationship once', async () => {
      const panel = await show();
      expect(within(panel).getAllByText('No data yet')).toHaveLength(1);
      expect(within(panel).queryByRole('table')).not.toBeInTheDocument();
      expect(within(panel).getAllByText('No dataset is mapped to this concept, so nothing fills in its attributes and relationships.')).toHaveLength(1);
      expect(names(within(panel).getByRole('list', { name: 'Attributes' }))).toEqual([
        'Contract number · identifier',
        'Contract start date',
        'Contract end date',
        'Payment terms in days',
        'Contract value',
      ]);
      expect(names(within(panel).getByRole('list', { name: 'Relationships' }))).toEqual(['is signed with Supplier', 'covers Product']);
      for (const name of ['Contract number', 'Contract end date', 'covers Product']) expect(panel.textContent?.split(name)).toHaveLength(2);
      // The mapping section stays.
      expect(within(panel).getByRole('button', { name: 'Edit mapping' })).toBeEnabled();
      expect(within(panel).getByRole('button', { name: 'Open in Physical view' })).toBeInTheDocument();
    });

    it('still shows a calculated item as calculated', async () => {
      const [first, ...rest] = contractDetail.attributes;
      const panel = await show({ attributes: [first, ...rest.slice(0, -1), { ...rest[rest.length - 1], calculated: true, status: null, statusReason: null }] });
      expect(names(within(panel).getByRole('list', { name: 'Attributes' }))).toContain('Contract value · Calculated');
      expect(within(panel).getAllByText('No data yet')).toHaveLength(1);
    });

    it('names an identifier that the concept inherits', async () => {
      const panel = await show({
        document: { ...contractDetail.document, identify_by: ['agreement_code'] },
        inherited: [{ ...contractDetail.attributes[4], key: 'Agreement.agreement_code', name: 'agreement_code', concepts: ['String'], owner: 'Agreement' }],
      });
      expect(panel).toHaveTextContent('It is identified by Agreement code, which it inherits.');
    });

    it('shows the table as soon as one item is mapped', async () => {
      const [first, ...rest] = contractDetail.attributes;
      const panel = await show(
        { status: 'partial', statusReason: 'unmapped_members', attributes: [{ ...first, status: 'mapped', statusReason: null }, ...rest] },
        { concept: 'SupplierContract', version: 2, mapping: { concept: 'SupplierContract', object_mappings: [{ referent_mappings: [{ relationship: 'contract_number', expression: 'contracts.contract_no' }] }] } },
      );
      const table = within(panel).getByRole('table', { name: 'Where it comes from' });
      expect(within(table).getAllByRole('row')).toHaveLength(9);
      expect(table).toHaveTextContent('contracts.contract_no');
      expect(within(table).getAllByText('No data yet')).toHaveLength(6);
      expect(within(panel).queryByTestId('nothing-mapped')).not.toBeInTheDocument();
    });
  });
});

describe('ConceptDrawer loading', () => {
  it('shows an error with a retry when the concept cannot be loaded', async () => {
    render(<Harness initialConcept="Missing" />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('renders nothing inside when no concept is selected', () => {
    render(<Harness initialConcept={null} />);
    expect(screen.queryByTestId('concept-summary')).not.toBeInTheDocument();
  });
});
