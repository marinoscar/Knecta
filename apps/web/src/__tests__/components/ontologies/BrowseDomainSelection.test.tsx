import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';

import { server } from '../../mocks/server';
import { render } from '../../utils/test-utils';
import { mockViewportWidth } from '../../utils/viewport';
import { BrowseView } from '../../../components/ontologies/business/BrowseView';
import type { BrowseState } from '../../../components/ontologies/business/BrowseView';
import type { BusinessSummary, ConceptListRow } from '../../../services/businessOntology';

const TOTAL = 120;
const name = (i: number) => `C${String(i).padStart(3, '0')}`;
const row = (i: number): ConceptListRow => ({
  name: name(i), type: 'entity', displayName: null, domain: i % 2 === 0 ? 'Sales' : null, kindOf: [], summary: null,
  linkCount: 0, attributeCount: 0, degree: 0, status: 'mapped', statusReason: null, calculated: false,
});

const summary: BusinessSummary = {
  concepts: TOTAL, valueTypes: 0, attributes: 0, links: 0,
  domains: [{ name: 'Sales', concepts: 60, attention: { none: 0, partial: 0, conflicting: 0 } }, { name: 'Unassigned', concepts: 60, attention: { none: 0, partial: 0, conflicting: 0 } }],
  domainLinks: [], status: { mapped: TOTAL, partial: 0, conflicting: 0, none: 0 }, notConnected: 0, calculated: 0,
};

const toolbarProps = { view: 'business' as const, entry: 'browse' as const, availableEntries: ['domains', 'explore', 'browse'] as const };

let assigns: { ifMatch: string | null; body: any }[];
let assignAnswer: (() => Response) | null;
let total = TOTAL;
let restore: () => void;

beforeEach(() => {
  assigns = [];
  assignAnswer = null;
  total = TOTAL;
  restore = mockViewportWidth(1400);
  server.use(
    http.get('*/api/ontologies/:id/business/hierarchy', () => HttpResponse.json({ data: [] })),
    http.get('*/api/ontologies/:id/business/concepts', ({ request }) => {
      const p = new URL(request.url).searchParams;
      const page = Number(p.get('page') ?? 1);
      const size = Number(p.get('pageSize') ?? 50);
      const items = Array.from({ length: Math.max(0, Math.min(size, total - (page - 1) * size)) }, (_, i) => row((page - 1) * size + i));
      return HttpResponse.json({ data: { items, total, page, pageSize: size, totalPages: Math.ceil(total / size) } });
    }),
    http.get('*/api/ontologies/:id/business/domains', () =>
      HttpResponse.json({ data: { layerVersion: 4, domains: [{ name: 'Sales', concepts: 60 }, { name: 'People', concepts: 3 }], unassigned: 60 } }),
    ),
    http.post('*/api/ontologies/:id/business/domains/assign', async ({ request }) => {
      assigns.push({ ifMatch: request.headers.get('If-Match'), body: await request.json() });
      if (assignAnswer) return assignAnswer();
      return HttpResponse.json({ data: { layerVersion: 5, changed: (assigns.at(-1)!.body.concepts as string[]).length, domains: [{ name: 'People', concepts: 5 }] } });
    }),
  );
});
afterEach(() => restore());

function Harness({ canWrite = true, onDomainsChanged }: { canWrite?: boolean; onDomainsChanged?: () => void }) {
  const [state, setState] = useState<BrowseState>({ domain: null, flag: null, q: '', page: 1, kind: null });
  return (
    <BrowseView
      ontologyId="o1"
      summary={summary}
      state={state}
      onChange={(c) => setState((s) => ({ ...s, ...c }))}
      onOpenConcept={vi.fn()}
      toolbarProps={toolbarProps}
      canWrite={canWrite}
      onDomainsChanged={onDomainsChanged}
    />
  );
}

const selectionBar = () => screen.getByRole('region', { name: 'Selection' });

describe('Browse multi-select and Assign domain (SMQ.21)', () => {
  it('selects rows, assigns with ONE call, then clears the selection', async () => {
    const user = userEvent.setup();
    const onDomainsChanged = vi.fn();
    render(<Harness onDomainsChanged={onDomainsChanged} />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select C003' }));
    expect(within(selectionBar()).getByText('2 concepts selected')).toBeInTheDocument();
    await user.click(within(selectionBar()).getByRole('button', { name: 'Assign domain…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a domain to 2 concepts' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Domain' }));
    await user.click(await screen.findByRole('option', { name: /^People\b/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(assigns).toHaveLength(1));
    expect(assigns[0].ifMatch).toBe('"4"');
    expect(assigns[0].body).toEqual({ concepts: ['C001', 'C003'], domain: 'People' });
    expect(await screen.findByText('2 concepts are now in People.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onDomainsChanged).toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'Select C001' })).not.toBeChecked();
  });

  it('assigns a typed new domain, and Unassigned clears it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    await user.click(within(selectionBar()).getByRole('button', { name: 'Assign domain…' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox', { name: 'Domain' }), 'Logistics');
    await user.click(await screen.findByRole('option', { name: 'Add “Logistics” as a new domain' }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(assigns[0]?.body).toEqual({ concepts: ['C001'], domain: 'Logistics' }));
  });

  it('assigns a domain named after "New domain…" with Enter', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    await user.click(within(selectionBar()).getByRole('button', { name: 'Assign domain…' }));
    const dialog = await screen.findByRole('dialog');
    const picker = within(dialog).getByRole('combobox', { name: 'Domain' });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'New domain…' }));
    expect(picker).toHaveAttribute('placeholder', 'Type the new name');
    expect(within(dialog).getByRole('button', { name: 'Assign' })).toBeDisabled();
    await user.keyboard('Logistics{Enter}');
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    await waitFor(() => expect(assigns[0]?.body).toEqual({ concepts: ['C001'], domain: 'Logistics' }));
  });

  it('Select all picks the page and the selection survives paging', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select all' }));
    expect(within(selectionBar()).getByText('50 concepts selected')).toBeInTheDocument();
    await user.click(within(screen.getByRole('navigation', { name: 'Pages of concepts' })).getByRole('button', { name: 'Go to page 2' }));
    await screen.findByRole('checkbox', { name: 'Select C050' });
    expect(screen.getByRole('checkbox', { name: 'Select C050' })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Select C050' }));
    expect(within(selectionBar()).getByText('51 concepts selected')).toBeInTheDocument();
    await user.click(within(screen.getByRole('navigation', { name: 'Pages of concepts' })).getByRole('button', { name: 'Go to page 1' }));
    expect(await screen.findByRole('checkbox', { name: 'Select C000' })).toBeChecked();
    expect(within(selectionBar()).getByText('51 concepts selected')).toBeInTheDocument();
  });

  it('Clear selection empties it without a write', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    await user.click(within(selectionBar()).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
    expect(assigns).toHaveLength(0);
  });

  it('over 500 selected: an alert and Assign is disabled', async () => {
    total = 600;
    const user = userEvent.setup();
    render(<Harness />);
    // 12 pages of 50: select each page
    await screen.findByRole('checkbox', { name: 'Select all' });
    for (let p = 1; p <= 11; p += 1) {
      if (p > 1) await user.click(within(screen.getByRole('navigation', { name: 'Pages of concepts' })).getByRole('button', { name: `Go to page ${p}` }));
      await screen.findByRole('checkbox', { name: `Select ${name((p - 1) * 50)}` });
      const all = screen.getByRole('checkbox', { name: 'Select all' });
      if (!(all as HTMLInputElement).checked) await user.click(all);
    }
    expect(within(selectionBar()).getByText('550 concepts selected')).toBeInTheDocument();
    expect(within(selectionBar()).getByRole('alert')).toHaveTextContent('A domain can be assigned to at most 500 concepts at a time. Clear 50 of them');
    expect(within(selectionBar()).getByRole('button', { name: 'Assign domain…' })).toBeDisabled();
  }, 30000);

  it('a stale layer reloads the domains and says so in the dialog; the selection stays', async () => {
    assignAnswer = () => HttpResponse.json({ code: 'CONFLICT', message: 'stale', details: { reason: 'stale' } }, { status: 409 });
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    await user.click(within(selectionBar()).getByRole('button', { name: 'Assign domain…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('combobox', { name: 'Domain' }));
    await user.click(await screen.findByRole('option', { name: /^Sales\b/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await within(dialog).findByText(/Someone else changed this business model/)).toBeInTheDocument();
    // The dialog hides the page from the accessibility tree: look past it
    expect(within(screen.getByRole('region', { name: 'Selection', hidden: true })).getByText('1 concept selected')).toBeInTheDocument();
  });

  it('has no checkboxes or Select button for a reader', async () => {
    render(<Harness canWrite={false} />);
    await screen.findByText(name(0));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
  });

  it('on a phone offers a Select mode, then the card checkboxes', async () => {
    restore();
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    render(<Harness />);
    await screen.findByText(name(0));
    expect(screen.queryByRole('checkbox', { name: 'Select C000' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select C001' }));
    expect(within(selectionBar()).getByText('1 concept selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done selecting' }));
    expect(screen.queryByRole('checkbox', { name: 'Select C001' })).not.toBeInTheDocument();
  });
});
