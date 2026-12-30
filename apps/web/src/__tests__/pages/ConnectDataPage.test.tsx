/** "Connect concepts to data" (#1237) against a small API with a layer version of its own. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes, useLocation } from 'react-router-dom';

const { permissions } = vi.hoisted(() => ({ permissions: { write: true } }));
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: (p: string) => p !== 'ontologies:write' || permissions.write, isAdmin: false }) }));

import ConnectDataPage from '../../pages/ConnectDataPage';
import type { MappingSuggestion } from '../../services/connectData';
import { contract, joins, riskAssessment, suggestions, supplier, vendorTable } from '../helpers/connectData';
import { server } from '../mocks/server';
import { ConfirmProvider } from '../../ui';
import { failedBuild, ontologyBuild } from '../helpers/ontologyBuild';
import { render } from '../utils/test-utils';

interface Api {
  items: MappingSuggestion[];
  connected: string[];
  version: number;
  ontology: Record<string, unknown>;
  link: Record<string, unknown>;
  /** Answers a request for suggestions in its place; undefined lets it through. */
  suggest: ((query: Api['asked'][number]) => Response | undefined) | null;
  /** The write waits for it. */
  hold: Promise<void> | null;
  /** Bodies of the writes, and the versions they were for. */
  applied: Array<{ body: { items: Array<Record<string, unknown>> }; version: string | null }>;
  asked: Array<{ concepts?: string[]; choices?: Array<{ concept: string; dataset: string }>; page?: number }>;
  refuse: (() => Response) | null;
  pageSize: number;
}
let api: Api;
const error = (status: number, code: string, details: object = {}) => HttpResponse.json({ code, message: 'A sentence of the API', details }, { status });
const data = (body: unknown) => HttpResponse.json({ data: body });

function serve() {
  api = { items: suggestions, connected: [], version: 7, ontology: {}, link: {}, applied: [], asked: [], refuse: null, suggest: null, hold: null, pageSize: 50 };
  server.use(
    http.get('*/api/ontologies/o-1', () => data({ id: 'o-1', name: 'Supplier management', status: 'ready', semanticModelId: 'm-1', semanticModel: { name: 'Procurement', status: 'ready' }, ...api.ontology })),
    http.get('*/api/ontologies/o-1/business', () => data({ ontologyId: 'o-1', version: api.version })),
    http.get('*/api/ontologies/o-1/business/overview', () => data({ names: [...api.items.map((i) => i.concept), ...api.connected], domains: [], domain: [], degree: [], status: [...api.items.map(() => 0), ...api.connected.map(() => 3)], links: [] })),
    http.get('*/api/ontologies/o-1/graph/overview', () => data({
      datasets: ['contract', 'vendor_master', 'supplier_old'].map((name) => ({ name, label: name, fieldCount: 3 })),
      relationships: joins.map((j) => ({ name: j.name, from: 0, to: 1 })), metrics: [], truncated: false,
    })),
    http.get('*/api/ontologies/o-1/data-link', () => data({
      semanticModel: { id: 'm-1', name: 'Procurement', version: 1, canEdit: true }, graph: 'current', notInGraph: 0, truncated: false,
      sources: [{ key: 'procurement', connectionName: 'Purchasing warehouse', dbType: 'postgresql', databaseName: 'erp' }],
      tables: ['contract', 'vendor_master', 'supplier_old'].map((name) => ({ name, kind: 'table', sourceKey: 'procurement', fieldCount: 3, inGraph: true })),
      ...api.link,
    })),
    http.get('*/api/ontologies/o-1/graph/datasets/:name', ({ params }) => data({ dataset: { id: params.name }, fields: ['vendor_no', 'cntry_cd', 'tax_cd', 'risk_cd'].map((name) => ({ id: name, label: 'Field', name, properties: { name } })), relationships: [], related: [], metrics: [], truncated: false })),
    http.post('*/api/ontologies/o-1/business/mapping-suggestions', async ({ request }) => {
      const query = (await request.json()) as Api['asked'][number];
      api.asked.push(query);
      const instead = api.suggest?.(query);
      if (instead) return instead;
      const known = new Set([...api.items.map((i) => i.concept), ...api.connected]);
      const unknown = (query.concepts ?? []).filter((c) => !known.has(c));
      if (unknown.length) return error(422, 'CONCEPTS_NOT_FOUND', { unknown });
      const chosen = new Map((query.choices ?? []).map((c) => [c.concept, c.dataset]));
      const all = api.items.filter((i) => !query.concepts || query.concepts.includes(i.concept)).map((i) => {
        const dataset = chosen.get(i.concept);
        return dataset && dataset !== i.suggestion?.dataset ? { ...i, suggestion: { ...vendorTable, dataset, strength: 'check', reasons: ['few_fields'], attributes: vendorTable.attributes.slice(0, 1) } } : i;
      });
      const page = query.page ?? 1;
      return data({ items: all.slice((page - 1) * api.pageSize, page * api.pageSize), total: all.length, page, pageSize: api.pageSize, totalPages: Math.ceil(all.length / api.pageSize) });
    }),
    http.post('*/api/ontologies/o-1/business/mappings/apply', async ({ request }) => {
      api.applied.push({ body: (await request.json()) as Api['applied'][number]['body'], version: request.headers.get('If-Match') });
      await api.hold;
      if (api.refuse) return api.refuse();
      return data({ layerVersion: api.version + 1, connected: 1, concepts: [] });
    }),
  );
}

/** Below `md` with `phone`: the list and one concept are two screens. */
function screenOf(phone: boolean) {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    const width = phone ? 390 : 1440;
    return { matches: (!min || width >= Number(min[1])) && (!max || width <= Number(max[1])) && !!(min || max), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => false };
  }) as unknown as typeof window.matchMedia;
}

function OntologyPage() {
  return (
    <>
      <pre data-testid="after">{JSON.stringify(useLocation().state)}</pre>
      <Link to="connect">Connect data</Link>
    </>
  );
}
const open = (route = '/ontologies/o-1/connect') =>
  render(
    <Routes>
      <Route path="/ontologies/:id" element={<OntologyPage />} />
      <Route path="/ontologies/:id/connect" element={<ConnectDataPage />} />
    </Routes>,
    { wrapperOptions: { route } },
  );
const list = () => screen.findByRole('navigation', { name: 'Concepts without data' });
const pick = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => user.click(within(await list()).getByRole('button', { name }));
/** Opens the chooser of the concept that is shown, and takes a table from it. */
async function chooseTable(user: ReturnType<typeof userEvent.setup>, name: string, within_: ReturnType<typeof within> = screen as unknown as ReturnType<typeof within>) {
  await user.click(await within_.findByRole('button', { name: /^(Change table|Choose a table)$/ }));
  const dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('option', { name: new RegExp(`^${name}`) }));
  await user.click(within(dialog).getByRole('button', { name: 'Use this table' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}
const tableShown = () => screen.queryByTestId('concept-table')?.textContent ?? null;
const confirm = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await pick(user, new RegExp(`^${name}`));
  await user.click(await screen.findByRole('button', { name: `Confirm ${name}` }));
};

beforeEach(() => {
  window.localStorage.clear();
  permissions.write = true;
  screenOf(false);
  serve();
});

describe('Connect concepts to data', () => {
  it('confirms nothing beforehand, then connects what is confirmed in one write', async () => {
    const user = userEvent.setup();
    open();
    expect(await screen.findByRole('button', { name: 'Connect concepts' })).toBeDisabled();
    expect(within(await list()).getByRole('button', { name: /Risk assessment/ })).toHaveTextContent('No table found');
    await confirm(user, 'Contract');
    expect(screen.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
    await confirm(user, 'Supplier');
    await user.click(screen.getByRole('button', { name: 'Connect 2 concepts' }));

    const state = JSON.parse((await screen.findByTestId('after')).textContent as string);
    expect(state.connectedData).toMatchObject({ version: 8, concepts: 2, attributes: 3, relationships: 1, without: ['Risk assessment'], withoutTotal: 1 });
    expect(api.applied).toHaveLength(1);
    expect(api.applied[0].version).toBe('"7"');
    expect(api.applied[0].body.items.map((i) => i.concept)).toEqual(['Contract', 'Supplier']);
    expect(window.localStorage.getItem('knecta:connect-data:test-user-id:o-1')).toBeNull();
  });

  it('labels a chosen table that is made from a query, and connects it like any other', async () => {
    api.link = { tables: ['contract', 'vendor_master', 'supplier_old'].map((name) => ({ name, kind: name === 'supplier_old' ? 'query' : 'table', sourceKey: 'procurement', fieldCount: 3, inGraph: true })) };
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await screen.findByRole('button', { name: 'Change table' });
    expect(screen.queryByText('From a query')).not.toBeInTheDocument();
    await chooseTable(user, 'supplier_old');
    expect(tableShown()).toBe('supplier_old');
    expect(screen.getByText('From a query')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Confirm Supplier' }));
    await user.click(screen.getByRole('button', { name: 'Connect 1 concept' }));
    await screen.findByTestId('after');
    expect(api.applied[0].body.items[0]).toMatchObject({ concept: 'Supplier', dataset: 'supplier_old' });
  });

  it('changes a field, and leaves one without data', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await user.click(await screen.findByRole('combobox', { name: 'Field for Country' }));
    await user.click(await screen.findByRole('option', { name: 'tax_cd' }));
    expect(screen.getByText('You chose this field')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Field for Supplier number' }));
    await user.click(await screen.findByRole('option', { name: 'Leave as no data yet' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Supplier' }));
    await user.click(screen.getByRole('button', { name: 'Connect 1 concept' }));
    await screen.findByTestId('after');
    expect(api.applied[0].body.items[0]).toMatchObject({ concept: 'Supplier', fields: [{ attribute: 'country', field: 'tax_cd' }], relationships: [] });
  });

  it('asks again for another table, and takes a confirmation back when something changes', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await user.click(await screen.findByRole('button', { name: 'Confirm Supplier' }));
    expect(screen.getByText('Supplier is confirmed')).toBeInTheDocument();
    await chooseTable(user, 'supplier_old');
    expect(await screen.findByText(/Few of its fields fit/)).toBeInTheDocument();
    expect(screen.getByText('Your choice')).toBeInTheDocument();
    expect(api.asked.at(-1)).toMatchObject({ concepts: ['Supplier'], choices: [{ concept: 'Supplier', dataset: 'supplier_old' }] });
    expect(screen.getByRole('button', { name: 'Connect concepts' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Not this table' }));
    expect(tableShown()).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose a table' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm Supplier' })).not.toBeInTheDocument();
  });

  it('keeps the choices over a reload', async () => {
    const user = userEvent.setup();
    const first = open();
    await confirm(user, 'Contract');
    first.unmount();
    open();
    expect(await screen.findByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
    expect(within(await list()).getByRole('button', { name: /^Contract/ })).toHaveTextContent('Confirmed');
  });

  it('drops a choice for a concept that is gone, and says so', async () => {
    const user = userEvent.setup();
    const first = open();
    await confirm(user, 'Contract');
    await confirm(user, 'Supplier');
    first.unmount();
    api.items = [riskAssessment, supplier];
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Contract is no longer in the ontology. Your other choices are kept.');
    expect(within(await list()).getByRole('button', { name: /^Supplier/ })).toBeInTheDocument();
  });

  it('loads the new state after a 409 and keeps the choices that still hold', async () => {
    const user = userEvent.setup();
    open();
    await confirm(user, 'Contract');
    await confirm(user, 'Supplier');
    // Someone else connected Contract meanwhile.
    api.refuse = () => {
      api.items = [riskAssessment, supplier];
      api.connected = ['Contract'];
      api.version = 9;
      api.refuse = null;
      return error(409, 'CONFLICT', { reason: 'stale' });
    };
    await user.click(screen.getByRole('button', { name: 'Connect 2 concepts' }));
    expect(await screen.findByText(/Someone else changed this ontology.*Contract has data already/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Connect 1 concept' }));
    await screen.findByTestId('after');
    expect(api.applied.map((a) => a.version)).toEqual(['"7"', '"9"']);
    // The other concept has data now, so the relationship to it is joined.
    expect(api.applied[1].body.items).toEqual([expect.objectContaining({ concept: 'Supplier', relationships: [{ name: 'holds', semanticRelationship: 'contract_to_vendor' }] })]);
  });

  it('shows a refused match at its concept and keeps every choice', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await user.click(await screen.findByRole('button', { name: 'Confirm Supplier' }));
    api.refuse = () => error(422, 'MAPPINGS_INVALID', { problems: [{ code: 'FIELD_NOT_FOUND', concept: 'Supplier', attribute: 'country', field: 'cntry_cd', message: 'x' }] });
    await user.click(screen.getByRole('button', { name: 'Connect 1 concept' }));
    expect(await screen.findByText('Nothing was connected. Look again at Supplier.')).toBeInTheDocument();
    expect(screen.getByText(/Country:.*The table has no field cntry_cd/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
    // It takes the focus, which reads it: a live region would say it twice
    const notice = screen.getByRole('group', { name: 'Nothing was connected. Look again at Supplier.' });
    expect(notice).toHaveFocus();
    expect(notice.closest('[role="alert"]')).toBeNull();
  });

  it('takes the focus when it is opened from the ontology', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1');
    await user.tab();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Connect concepts to data')).toHaveFocus();
    await list();
    expect(screen.getByText('Connect concepts to data')).toHaveFocus();
  });

  it('leaves the focus alone when it is loaded by its address', async () => {
    open();
    await list();
    expect(document.body).toHaveFocus();
  });

  it('keeps the focus at the concept when its buttons change, so it works with the keyboard alone', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Contract');
    const button = await screen.findByRole('button', { name: 'Confirm Contract' });
    act(() => button.focus());
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Next: Supplier' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Supplier' })).toHaveFocus();
    // The table comes next, and a field is chosen without a mouse
    await user.tab();
    expect(screen.getByRole('button', { name: 'Change table' })).toHaveFocus();
    const country = screen.getByRole('combobox', { name: 'Field for Country' });
    for (let i = 0; i < 5 && document.activeElement !== country; i += 1) await user.tab();
    expect(country).toHaveFocus();
    // A browser selects the text when Tab enters the field
    await user.clear(country);
    await user.keyboard('tax_cd');
    await screen.findByRole('option', { name: 'tax_cd' });
    await user.keyboard('{Enter}');
    expect(country).toHaveFocus();
    expect(country).toHaveValue('tax_cd');

    act(() => screen.getByRole('button', { name: 'Confirm Supplier' }).focus());
    await user.keyboard(' ');
    // No concept is left to look at
    expect(await screen.findByText('Supplier is confirmed')).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'Take back' }).focus());
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('button', { name: 'Confirm Supplier' })).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'Not this table' }).focus());
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: 'Not this table' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a table' })).toHaveFocus();
  });

  describe('in two tabs', () => {
    const KEY = 'knecta:connect-data:test-user-id:o-1';
    const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
    /** A tab of its own; `see` is what the browser tells it when the other one wrote. */
    const tab = (concept: string) => within(open(`/ontologies/o-1/connect?concept=${concept}`).container);
    const see = () => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: KEY })); });

    it('keeps what the other one confirmed, and does not bring back what it took back', async () => {
      const user = userEvent.setup();
      const one = tab('Contract');
      const two = tab('Supplier');
      const confirmSupplier = await two.findByRole('button', { name: 'Confirm Supplier' });
      await user.click(await one.findByRole('button', { name: 'Confirm Contract' }));
      // The other tab was not told yet
      await user.click(confirmSupplier);
      expect(Object.keys(stored()).sort()).toEqual(['Contract', 'Supplier']);
      expect(two.getByRole('button', { name: 'Connect 2 concepts' })).toBeEnabled();

      await user.click(one.getByRole('button', { name: 'Take back' }));
      await user.click(two.getByRole('button', { name: 'Take back' }));
      expect(stored()).toMatchObject({ Contract: { confirmed: false }, Supplier: { confirmed: false } });
    });

    it('does not bring back what the other one connected', async () => {
      const user = userEvent.setup();
      const one = tab('Contract');
      const two = tab('Supplier');
      const other = await two.findByRole('button', { name: 'Confirm Supplier' });
      await user.click(await one.findByRole('button', { name: 'Confirm Contract' }));
      see();
      expect(two.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
      await user.click(one.getByRole('button', { name: 'Connect 1 concept' }));
      await one.findByTestId('after');
      await user.click(other);
      expect(Object.keys(stored())).toEqual(['Supplier']);
    });

    it('shows a change of the other one at once, with a table of its own', async () => {
      const user = userEvent.setup();
      const one = tab('Supplier');
      const two = tab('Contract');
      await two.findByRole('button', { name: 'Confirm Contract' });
      await chooseTable(user, 'supplier_old', one);
      await user.click(await one.findByRole('button', { name: 'Confirm Supplier' }));
      see();
      await waitFor(() => expect(two.getByRole('button', { name: /^Supplier/ })).toHaveTextContent(/Confirmed/));
      expect(two.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
    });

    /** What a tab stores when Supplier is confirmed with the table supplier_old, to be written again later. */
    const confirmedElsewhere = async () => {
      const user = userEvent.setup();
      const other = open('/ontologies/o-1/connect?concept=Supplier');
      await chooseTable(user, 'supplier_old');
      await screen.findByText(/Few of its fields fit/);
      await user.click(screen.getByRole('button', { name: 'Confirm Supplier' }));
      const choices = window.localStorage.getItem(KEY) as string;
      other.unmount();
      window.localStorage.clear();
      return () => window.localStorage.setItem(KEY, choices);
    };
    /** The table supplier_gone is not in the semantic model; `meanwhile` runs while that is found out. */
    const withoutTable = (meanwhile?: () => void) => {
      window.localStorage.setItem(KEY, JSON.stringify({ Supplier: { dataset: 'supplier_gone' } }));
      api.suggest = (query) => {
        if (!query.choices?.some((c) => c.dataset === 'supplier_gone')) return undefined;
        meanwhile?.();
        return error(422, 'CHOICES_NOT_FOUND', { concepts: [], datasets: ['supplier_gone'] }) as unknown as Response;
      };
    };

    it('drops a chosen table that is gone, and says so', async () => {
      withoutTable();
      open();
      expect(await screen.findByRole('alert')).toHaveTextContent('The table chosen for Supplier is no longer in the semantic model.');
      expect(stored()).toEqual({});
    });

    it.each([['told', true], ['not told yet', false]])('keeps the table the other one chose while this one found the old one gone (%s)', async (_, told) => {
      const choose = await confirmedElsewhere();
      withoutTable(() => {
        choose();
        if (told) see();
      });
      open();
      expect(await screen.findByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
      expect(stored()).toMatchObject({ Supplier: { dataset: 'supplier_old', confirmed: true } });
      expect(screen.queryByText(/no longer in the semantic model/)).not.toBeInTheDocument();
    });

    it('reads the table the other one chose for a concept further down the list', async () => {
      const choose = await confirmedElsewhere();
      api.pageSize = 1;
      open();
      await list();
      choose();
      see();
      expect(await screen.findByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
      expect(within(await list()).getByRole('button', { name: /^Supplier/ })).toHaveTextContent('Confirmed');
    });
  });

  it('stays at the concept that was open first when it loses its table', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'Not this table' }));
    expect(screen.getByRole('heading', { name: 'Contract' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Supplier' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a table' })).toHaveFocus();
  });

  it('says why a concept opened by its address could not be read, and tries again', async () => {
    api.pageSize = 1;
    api.suggest = (query) => (query.concepts?.includes('Supplier') ? (error(500, 'INTERNAL_ERROR') as unknown as Response) : undefined);
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    expect(await screen.findByText('A sentence of the API')).toBeInTheDocument();
    expect(screen.queryByText(/has data already/)).not.toBeInTheDocument();
    api.suggest = null;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Supplier' })).toBeInTheDocument();
    expect(screen.queryByText('A sentence of the API')).not.toBeInTheDocument();
  });

  it('keeps a chosen field with its table when another table is suggested later', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await user.click(await screen.findByRole('combobox', { name: 'Field for Country' }));
    await user.click(await screen.findByRole('option', { name: 'tax_cd' }));
    cleanup();

    const other = { ...supplier, suggestion: { ...vendorTable, dataset: 'supplier_old', attributes: vendorTable.attributes.map((a) => ({ ...a, field: a.field && `old_${a.field}` })) } };
    api.items = [contract, riskAssessment, other];
    api.suggest = (query) =>
      query.choices?.some((c) => c.dataset === 'vendor_master') ? (data({ items: [supplier], total: 1, page: 1, pageSize: 50, totalPages: 1 }) as unknown as Response) : undefined;
    open('/ontologies/o-1/connect?concept=Supplier');
    expect(await screen.findByRole('combobox', { name: 'Field for Country' })).toHaveValue('tax_cd');
    expect(tableShown()).toBe('vendor_master');
    // The other table has fields of its own
    await user.click(screen.getByRole('button', { name: 'Not this table' }));
    await chooseTable(user, 'supplier_old');
    expect(await screen.findByRole('combobox', { name: 'Field for Country' })).toHaveValue('old_cntry_cd');
  });

  it('asks once for the suggestion of a chosen table', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Supplier');
    await screen.findByRole('button', { name: 'Change table' });
    api.asked = [];
    await chooseTable(user, 'supplier_old');
    expect(await screen.findByText(/Few of its fields fit/)).toBeInTheDocument();
    expect(api.asked).toHaveLength(1);
  });

  it('does not take a person who left the page to the ontology when the write ends', async () => {
    let go = () => undefined as void;
    api.hold = new Promise((resolve) => { go = resolve; });
    const user = userEvent.setup();
    render(
      <Routes>
        <Route path="/ontologies/:id" element={<OntologyPage />} />
        <Route path="/ontologies/:id/connect" element={<><ConnectDataPage /><Link to="/elsewhere">Leave</Link></>} />
        <Route path="/elsewhere" element={<p>Elsewhere</p>} />
      </Routes>,
      { wrapperOptions: { route: '/ontologies/o-1/connect?concept=Contract' } },
    );
    await user.click(await screen.findByRole('button', { name: 'Confirm Contract' }));
    await user.click(screen.getByRole('button', { name: 'Connect 1 concept' }));
    await waitFor(() => expect(api.applied).toHaveLength(1));
    await user.click(screen.getByRole('link', { name: 'Leave' }));
    go();
    // The write went through: its choice is not offered again
    await waitFor(() => expect(window.localStorage.getItem('knecta:connect-data:test-user-id:o-1')).toBeNull());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(screen.getByText('Elsewhere')).toBeInTheDocument();
    expect(screen.queryByTestId('after')).not.toBeInTheDocument();
  });

  it('says before the last button where what is left out is connected later', async () => {
    const user = userEvent.setup();
    open('/ontologies/o-1/connect?concept=Contract');
    await user.click(await screen.findByRole('button', { name: 'Confirm Contract' }));
    expect(screen.queryByText(/Data tab/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: Supplier' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm Supplier' }));
    expect(screen.getByText('Left out: 1 attribute and 1 relationship. A connected concept does not come back here, so add them later in its Data tab.')).toBeInTheDocument();
  });

  it('reads more concepts on request', async () => {
    api.pageSize = 2;
    const user = userEvent.setup();
    open();
    expect(await screen.findByText('2 of 3 concepts')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more concepts' }));
    expect(await within(await list()).findByRole('button', { name: /^Supplier/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show more concepts' })).not.toBeInTheDocument();
  });

  it('opens a concept by its address that is not on the first page', async () => {
    api.pageSize = 1;
    open('/ontologies/o-1/connect?concept=Supplier');
    expect(await screen.findByRole('heading', { name: 'Supplier' })).toBeInTheDocument();
  });

  it('says that a concept opened by its address has data already', async () => {
    api.items = [contract];
    api.connected = ['Supplier'];
    open('/ontologies/o-1/connect?concept=Supplier');
    expect(await screen.findByText(/This concept has data already/)).toBeInTheDocument();
  });

  it('says so when every concept has data', async () => {
    api.items = [];
    open();
    expect(await screen.findByText('Every concept has data')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Connect/ })).not.toBeInTheDocument();
  });

  it.each([
    [{ semanticModelId: null, semanticModel: null }, 'No data is connected yet'],
    [{ status: 'creating' }, 'The ontology is being built'],
    [{ status: 'failed' }, 'The build did not finish'],
  ])('asks for no suggestion while there is nothing to match (%o)', async (over, title) => {
    api.ontology = over;
    open();
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(api.asked).toEqual([]);
  });

  it('asks for nothing without the permission to edit', async () => {
    permissions.write = false;
    open();
    expect(await screen.findByText(/You need permission to edit this ontology/)).toBeInTheDocument();
    expect(api.asked).toEqual([]);
  });

  it('on a phone shows the list, then one concept', async () => {
    screenOf(true);
    const user = userEvent.setup();
    open();
    await list();
    expect(screen.queryByRole('heading', { name: 'Contract' })).not.toBeInTheDocument();
    await pick(user, /^Contract/);
    expect(await screen.findByRole('heading', { name: 'Contract' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Concepts without data' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm Contract' }));
    await user.click(screen.getByRole('button', { name: 'Next: Supplier' }));
    expect(await screen.findByRole('heading', { name: 'Supplier' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /3 concepts/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled());
  });
});

describe('a semantic model the reader has no access to (#1380)', () => {
  it('suggests and connects without naming the model, and never asks for one', async () => {
    const user = userEvent.setup();
    // As the API answers: no `semanticModelId`, and no name or id of the model.
    api.ontology = { semanticModelId: undefined, semanticModel: { hidden: true } };
    api.link = { semanticModel: { hidden: true }, sources: [], tables: ['contract', 'vendor_master'].map((name) => ({ name, kind: 'table', sourceKey: null, fieldCount: 3, inGraph: true })) };
    open();
    await confirm(user, 'Contract');
    expect(screen.queryByText(/From the semantic model/)).not.toBeInTheDocument();
    expect(screen.queryByText('No data is connected yet')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('undefined');
    expect(document.querySelector('a[href*="semantic-models"]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Connect 1 concept' }));
    await screen.findByTestId('after');
    expect(api.applied[0].body.items.map((i) => i.concept)).toEqual(['Contract']);
  });
});

describe('when no table fits (OSL.3)', () => {
  const HREF = '/semantic-models/m-1?addDataset=1&forOntology=o-1&forConcept=RiskAssessment';
  const atRisk = () => open('/ontologies/o-1/connect?concept=RiskAssessment');

  it('offers to choose a table, to add it to the semantic model, or to leave it', async () => {
    atRisk();
    expect(await screen.findByText('No table in the semantic model looks like this concept. What do you want to do?')).toBeInTheDocument();
    expect(screen.getByText('Look through the 3 tables of the model.')).toBeInTheDocument();
    expect(screen.getByText(/Add it to the semantic model Procurement, rebuild this ontology, then come back/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open semantic model' })).toHaveAttribute('href', HREF);
    expect(screen.getByText(/That is fine, do nothing/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument();
  });

  it('has the same way out at the bottom of the chooser', async () => {
    const user = userEvent.setup();
    atRisk();
    await user.click(await screen.findByRole('button', { name: 'Choose a table' }));
    expect(within(await screen.findByRole('dialog')).getByRole('link', { name: 'Add it to the semantic model.' })).toHaveAttribute('href', HREF);
  });

  it.each([
    [{ id: 'm-1', name: 'Procurement', version: 1, canEdit: false }, 'Ask a person who can edit the semantic model Procurement.'],
    [{ hidden: true }, 'Ask a person who can edit the semantic model of this ontology.'],
  ])('says whom to ask, with no link, to someone who may not edit the model (%o)', async (semanticModel, sentence) => {
    const user = userEvent.setup();
    api.link = { semanticModel };
    atRisk();
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /semantic model/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Choose a table' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(`Table not here? ${sentence}`);
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('when the semantic model changed (OSL.3)', () => {
  const TITLE = 'The semantic model changed after this ontology was built.';
  const rebuild = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Rebuild ontology' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Rebuild' }));
  };
  const openWithConfirm = () =>
    render(
      <ConfirmProvider>
        <Routes>
          <Route path="/ontologies/:id/connect" element={<ConnectDataPage />} />
        </Routes>
      </ConfirmProvider>,
      { wrapperOptions: { route: '/ontologies/o-1/connect' } },
    );

  it.each([
    [0, 'New tables are in this list after a rebuild. Your choices are kept.'],
    [2, '2 new tables are in this list after a rebuild. Your choices are kept.'],
  ])('says so, with %i new tables', async (notInGraph, body) => {
    api.link = { graph: 'out_of_date', notInGraph };
    open();
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
  });

  it('says nothing when that is not known', async () => {
    api.link = { graph: 'unknown', notInGraph: 2 };
    open();
    await list();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  it('rebuilds, shows the progress, reads again and keeps the choices', async () => {
    const user = userEvent.setup();
    api.link = { graph: 'out_of_date' };
    server.use(
      http.post('*/api/ontologies/o-1/rebuild', () => {
        api.ontology = { status: 'creating', build: ontologyBuild({ kind: 'rebuild' }) };
        return data({ id: 'o-1', name: 'Supplier management', semanticModelId: 'm-1', ...api.ontology });
      }),
    );
    openWithConfirm();
    await confirm(user, 'Contract');
    await confirm(user, 'Supplier');
    await rebuild(user);
    expect(await screen.findByText('Rebuilding from the semantic model')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Concepts without data' })).not.toBeInTheDocument();

    // The new graph has no supplier table any more, so the table that was confirmed is gone
    api.ontology = {};
    api.link = {};
    api.items = [contract, riskAssessment, { ...supplier, suggestion: null }];
    api.suggest = (query) => (query.choices?.some((c) => c.dataset === 'vendor_master') ? error(422, 'CHOICES_NOT_FOUND', { datasets: ['vendor_master'] }) : undefined);
    expect(await screen.findByText(/The table chosen for Supplier is no longer in the semantic model. Your other choices are kept./, undefined, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect 1 concept' })).toBeEnabled();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  }, 20000);

  it('says that a rebuild failed, and tries again', async () => {
    const user = userEvent.setup();
    api.ontology = { status: 'failed', build: { ...failedBuild(), kind: 'rebuild' } };
    let retried = 0;
    server.use(
      http.post('*/api/ontologies/o-1/build/retry', () => {
        retried += 1;
        api.ontology = { status: 'creating', build: ontologyBuild({ kind: 'retry' }) };
        return data({ id: 'o-1', name: 'Supplier management', semanticModelId: 'm-1', ...api.ontology });
      }),
    );
    openWithConfirm();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(retried).toBe(1);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
    expect(api.asked).toEqual([]);
  });
});
