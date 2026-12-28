import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';

vi.mock('@uiw/react-codemirror', () => ({ default: ({ value }: { value: string }) => <pre>{value}</pre> }));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));
import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { ConceptDrawer, type ConceptDrawerProps } from '../../../components/ontologies/business/ConceptDrawer';
import type { ConceptTab } from '../../../components/ontologies/business/conceptDetailModel';
import type { ConceptDetail } from '../../../services/businessOntology';
import { valueTypeDetails, weatherDetail, wellDetail, wellMapping } from '../../fixtures/conceptDetail';

const concepts: Record<string, Partial<ConceptDetail>> = {
  Well: wellDetail,
  WeatherReading: weatherDetail,
  ...valueTypeDetails,
  // A value type with the full shape the drawer reads
  Uwi: { ...wellDetail, name: 'Uwi', type: 'ValueType', displayName: 'Unique well identifier', domain: 'Wells', attributes: [], flags: [], links: [] },
};
let assigns: { ifMatch: string | null; body: any }[];
let assignAnswer: (() => Response) | null;
let domainReads: number;

beforeEach(() => {
  assigns = [];
  assignAnswer = null;
  domainReads = 0;
  server.use(
    http.get('*/api/ontologies/:id/business/concepts/:name/mapping', () => HttpResponse.json({ data: wellMapping })),
    http.get('*/api/ontologies/:id/business/concepts/:name', ({ params }) => {
      const c = concepts[String(params.name)];
      return c ? HttpResponse.json({ data: c }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
    http.get('*/api/ontologies/:id/business/domains', () => {
      domainReads += 1;
      return HttpResponse.json({ data: { layerVersion: 9, domains: [{ name: 'HSE', concepts: 2 }, { name: 'Wells', concepts: 5 }], unassigned: 1 } });
    }),
    http.post('*/api/ontologies/:id/business/domains/assign', async ({ request }) => {
      assigns.push({ ifMatch: request.headers.get('If-Match'), body: await request.json() });
      if (assignAnswer) return assignAnswer();
      return HttpResponse.json({ data: { layerVersion: 10, changed: 1, domains: [{ name: 'HSE', concepts: 3 }, { name: 'Wells', concepts: 4 }] } });
    }),
  );
});

type Props = Partial<ConceptDrawerProps> & { initialConcept?: string };

function Harness({ initialConcept = 'Well', ...rest }: Props) {
  const [tab, setTab] = useState<ConceptTab>('overview');
  return <ConceptDrawer ontologyId="onto-1" conceptName={initialConcept} tab={tab} onTabChange={setTab} onClose={() => undefined} canWrite {...rest} />;
}

async function open(props: Props = {}) {
  const user = userEvent.setup();
  render(<Harness {...props} />);
  const drawer = await screen.findByTestId('concept-drawer');
  await within(drawer).findByTestId('concept-summary');
  return { user, drawer };
}

describe('ConceptDrawer domain picker (SMQ.21)', () => {
  it('assigns a chosen domain with the layer version as If-Match and tells the screen', async () => {
    const onDomainChanged = vi.fn();
    const { user, drawer } = await open({ onDomainChanged });
    const picker = within(drawer).getByRole('combobox', { name: 'Domain of Well' });
    // The Autocomplete writes its input text in an effect, after the first render.
    await waitFor(() => expect(picker).toHaveValue('Wells'));
    await waitFor(() => expect(domainReads).toBeGreaterThan(0));
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: /^HSE\b/ }));
    await waitFor(() => expect(assigns).toHaveLength(1));
    expect(assigns[0].ifMatch).toBe('"9"');
    expect(assigns[0].body).toEqual({ concepts: ['Well'], domain: 'HSE' });
    await waitFor(() => expect(onDomainChanged).toHaveBeenCalled());
    expect(await screen.findByText('Well is now in HSE')).toBeInTheDocument();
  });

  it('offers to add a typed name and creates it through assign', async () => {
    const { user, drawer } = await open();
    await waitFor(() => expect(domainReads).toBeGreaterThan(0));
    const picker = within(drawer).getByRole('combobox', { name: 'Domain of Well' });
    await user.click(picker);
    await user.clear(picker);
    await user.type(picker, 'Logistics');
    await user.click(await screen.findByRole('option', { name: 'Add “Logistics” as a new domain' }));
    await waitFor(() => expect(assigns).toHaveLength(1));
    expect(assigns[0].body).toEqual({ concepts: ['Well'], domain: 'Logistics' });
  });

  it('"New domain…" writes nothing by itself; the name typed after it is assigned with Enter', async () => {
    const { user, drawer } = await open();
    await waitFor(() => expect(domainReads).toBeGreaterThan(0));
    const picker = within(drawer).getByRole('combobox', { name: 'Domain of Well' });
    await waitFor(() => expect(picker).toHaveValue('Wells'));
    await user.click(picker);
    expect(await screen.findByRole('option', { name: /^HSE\b/ })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'New domain…' }));
    expect(picker).toHaveValue('');
    expect(assigns).toHaveLength(0);
    await user.keyboard('Logistics{Enter}');
    await waitFor(() => expect(assigns).toHaveLength(1));
    expect(assigns[0].body).toEqual({ concepts: ['Well'], domain: 'Logistics' });
  });

  it('clears the domain by choosing Unassigned', async () => {
    const { user, drawer } = await open();
    await waitFor(() => expect(domainReads).toBeGreaterThan(0));
    await user.click(within(drawer).getByRole('combobox', { name: 'Domain of Well' }));
    await user.click(await screen.findByRole('option', { name: 'Unassigned' }));
    await waitFor(() => expect(assigns).toHaveLength(1));
    expect(assigns[0].body).toEqual({ concepts: ['Well'], domain: null });
    expect(await screen.findByText('Well is now Unassigned')).toBeInTheDocument();
  });

  it('shows the problem in an alert when the write fails, and the stale answer reloads the domains', async () => {
    assignAnswer = () => HttpResponse.json({ code: 'CONFLICT', message: 'stale', details: { reason: 'stale' } }, { status: 409 });
    const { user, drawer } = await open();
    await waitFor(() => expect(domainReads).toBeGreaterThan(0));
    const before = domainReads;
    await user.click(within(drawer).getByRole('combobox', { name: 'Domain of Well' }));
    await user.click(await screen.findByRole('option', { name: /^HSE\b/ }));
    expect(await within(drawer).findByText(/Someone else changed this business model/)).toBeInTheDocument();
    expect(within(drawer).getAllByRole('alert').length).toBeGreaterThan(0);
    await waitFor(() => expect(domainReads).toBeGreaterThan(before));
  });

  it('says the domains could not be loaded when the version cannot be read', async () => {
    server.use(http.get('*/api/ontologies/:id/business/domains', () => HttpResponse.json({ message: 'down' }, { status: 500 })));
    const { user, drawer } = await open();
    await user.click(within(drawer).getByRole('combobox', { name: 'Domain of Well' }));
    await user.click(await screen.findByRole('option', { name: 'Unassigned' }));
    expect(await within(drawer).findByText(/The domains could not be loaded/)).toBeInTheDocument();
    expect(assigns).toHaveLength(0);
  });

  it('is read-only text without ontologies:write, and reads no domains', async () => {
    const { drawer } = await open({ canWrite: false });
    expect(within(drawer).queryByRole('combobox', { name: /Domain of/ })).not.toBeInTheDocument();
    expect(within(drawer).getByLabelText('Facts')).toHaveTextContent('Wells');
    expect(domainReads).toBe(0);
  });

  it('has no picker for a value type', async () => {
    const { drawer } = await open({ initialConcept: 'Uwi' });
    expect(within(drawer).queryByRole('combobox', { name: /Domain of/ })).not.toBeInTheDocument();
  });
});
